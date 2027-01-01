package handlers

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

var (
	errChatStorage     = errors.New("chat storage failed")
	errChatOutputLimit = errors.New("chat generation limit reached")
	errChatStream      = errors.New("invalid chat response")
)

type runOutput struct {
	app   *App
	run   database.ChatRun
	text  strings.Builder
	saved int
	last  time.Time
}

func (o *runOutput) save(tool string) error {
	if o.text.Len() == o.saved && tool == "" {
		return nil
	}
	remaining := max(0, o.run.ReservedBytes-int64(o.text.Len()-o.saved+len(tool)))
	err := o.app.chatWrite(o.run.UserID, o.run.ConversationID, func(tx *gorm.DB) error {
		q := tx.Model(&database.ChatRun{}).Where("id = ? AND state = 'running' AND lease_until > ?", o.run.ID, time.Now().UTC()).Update("reserved_bytes", remaining)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return errRunStopped
		}
		if o.text.Len() != o.saved {
			if err := tx.Model(&database.ChatMessage{}).Where("id = ? AND run_id = ?", o.run.MessageID, o.run.ID).Updates(map[string]any{"content": o.text.String(), "bytes": o.text.Len()}).Error; err != nil {
				return err
			}
		}
		if tool == "" {
			return nil
		}
		var seq int
		if err := tx.Model(&database.ChatMessage{}).Where("conversation_id = ?", o.run.ConversationID).Select("MAX(seq)").Scan(&seq).Error; err != nil {
			return err
		}
		return tx.Create(&database.ChatMessage{ConversationID: o.run.ConversationID, RunID: o.run.ID, Seq: seq + 1, Role: "tool", State: "completed", Content: tool, Bytes: int64(len(tool))}).Error
	})
	if err != nil {
		return errors.Join(errChatStorage, err)
	}
	o.saved = o.text.Len()
	o.last = time.Now()
	o.run.ReservedBytes = remaining
	return nil
}

func (a *App) generateChat(c *gin.Context, conv database.ChatConversation, run database.ChatRun, in chatRunInput) error {
	ctx := c.Request.Context()
	system, tools, err := a.chatResources(ctx, conv)
	if err != nil {
		return err
	}
	tools = append(tools, a.chatPlatformTools(run.UserID)...)
	var history []database.ChatMessage
	if err := a.GDB.WithContext(ctx).Model(&database.ChatMessage{}).Select("chat_messages.role, chat_messages.content").
		Joins("JOIN chat_runs ON chat_runs.id = chat_messages.run_id").
		Where("chat_messages.conversation_id = ? AND role IN ('user','assistant') AND chat_messages.state = 'completed'", conv.ID).
		Where("chat_runs.state = 'completed' OR chat_runs.id = ?", run.ID).
		Order("seq DESC").Limit(64).Find(&history).Error; err != nil {
		return err
	}
	msgs := make([]any, 0, len(history)+1)
	if system != "" {
		msgs = append(msgs, map[string]any{"role": "system", "content": system})
	}
	size := 0
	for i, m := range history {
		size += len(m.Content)
		if size > 128<<10 {
			history = history[:i]
			break
		}
	}
	for i := len(history) - 1; i >= 0; i-- {
		m := history[i]
		if i == len(history)-1 && m.Role != "user" {
			continue
		}
		msgs = append(msgs, map[string]any{"role": m.Role, "content": m.Content})
	}
	out := runOutput{app: a, run: run}
	seen := map[string]bool{}
	remaining := in.MaxTokens
	for round := 0; round < 5; round++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		if round > 0 {
			var user database.User
			if err := a.GDB.Where("id = ? AND enabled = ?", run.UserID, true).Take(&user).Error; err != nil {
				return err
			}
			if denied, _ := a.checkGatewayAccess(c, a.gatewayUserView(&user), nil, run.Model); denied != nil {
				a.recordChatDenial(c, conv.ID, run.ID, denied.Status)
				return errors.New(denied.Msg)
			}
		}
		body := map[string]any{"model": run.Model, "messages": msgs, "stream": true, "stream_options": map[string]any{"include_usage": true}, "max_tokens": remaining}
		if len(tools) > 0 {
			body["tools"] = tools
		}
		if in.Temperature != nil {
			body["temperature"] = *in.Temperature
		}
		raw, err := json.Marshal(body)
		if err != nil || len(raw) > 1<<20 {
			return errChatOutputLimit
		}
		if err = json.Unmarshal(raw, &body); err != nil {
			return err
		}
		var active int64
		if err := a.GDB.WithContext(ctx).Model(&database.ChatRun{}).
			Where("id = ? AND state = 'running' AND lease_until > ?", run.ID, time.Now().UTC()).Count(&active).Error; err != nil {
			return err
		}
		if active == 0 {
			return errRunStopped
		}
		offset := out.text.Len()
		response, usage, err := a.chatRound(c, body, &out)
		if saveErr := out.save(""); saveErr != nil {
			return saveErr
		}
		if err != nil {
			return err
		}
		if len(response.calls) == 0 {
			return nil
		}
		if usage.CompletionTokens <= 0 || usage.CompletionTokens >= int64(remaining) || round == 4 || len(seen)+len(response.calls) > 8 {
			return errChatOutputLimit
		}
		remaining -= int(usage.CompletionTokens)
		for _, call := range response.calls {
			if call.ID == "" || seen[call.ID] || !listedRunTool(body, call.Function.Name) || !json.Valid([]byte(call.Function.Arguments)) {
				return errChatStream
			}
			seen[call.ID] = true
		}
		msgs = append(msgs, map[string]any{"role": "assistant", "content": out.text.String()[offset:], "tool_calls": response.calls})
		for _, call := range response.calls {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := chatRunEvent(c, gin.H{"run_id": run.ID, "tool": call.Function.Name}); err != nil {
				return err
			}
			result, err := a.executeChatTool(ctx, run, call.ID, call.Function.Name, call.Function.Arguments)
			if err != nil {
				return err
			}
			if len(result) > 64<<10 {
				return errChatOutputLimit
			}
			if err := out.save(call.Function.Name + "\n" + result); err != nil {
				return err
			}
			msgs = append(msgs, map[string]any{"role": "tool", "tool_call_id": call.ID, "content": result})
		}
	}
	return errChatOutputLimit
}

func listedRunTool(body map[string]any, name string) bool {
	tools, _ := body["tools"].([]any)
	for _, item := range tools {
		tool, _ := item.(map[string]any)
		fn, _ := tool["function"].(map[string]any)
		if fn["name"] == name && name != "" {
			return true
		}
	}
	return false
}

func (a *App) chatRound(c *gin.Context, body map[string]any, out *runOutput) (response runResponse, usage services.Usage, err error) {
	user := core.GetUser(c).User
	ctx := c.Request.Context()
	info := requestLogInfo{UserSub: user.Sub, Model: out.run.Model, Inbound: string(constants.ApiStyleOpenAI), Stream: true, Start: time.Now(), StatusCode: 502, ClientType: dashboardChat, SessionKey: services.SessionKey(-user.ID, fmt.Sprint(out.run.ConversationID), body)}
	disp := gatewayDispatch(&services.DispatchRequest{Ctx: ctx, DB: a.GDB, Cfg: a.Cfg, Pool: services.GetPool(), ExposedModel: out.run.Model, InboundStyle: constants.ApiStyleOpenAI, Stream: true, Body: body, Kind: services.KindChat, UserSub: &user.Sub, Capture: services.CapturePolicy{Success: services.LogLevelNone, Error: services.LogLevelNone, Debug: services.LogLevelNone}, NoRequest: true})
	defer func() {
		info.Success = err == nil
		info.Attempts = disp.Attempts()
		if err != nil {
			info.Err = strPtr("Chat dispatch failed or interrupted.")
		}
		a.logRequest(c, info)
	}()
	res, err := disp.Do()
	if err != nil {
		return response, usage, err
	}
	info.StatusCode = res.StatusCode
	info.Provider = providerName(res)
	info.KeyID = keyID(res)
	info.Upstream = upstream(res)
	info.UpstreamStyle = res.UpstreamStyle
	if res.Stream != nil {
		closeStream := sync.OnceValue(res.Stream.Close)
		stop := context.AfterFunc(ctx, func() { closeStream() })
		err = response.read(c, res.Stream, out)
		stop()
		if closeErr := closeStream(); err == nil {
			err = closeErr
		}
		if res.UsageReady != nil {
			select {
			case <-res.UsageReady:
			case <-time.After(2 * time.Second):
				return response, usage, errChatStream
			}
		}
	} else {
		err = response.frame(c, res.Body, out, true)
	}
	usage = res.Usage
	info.Usage = usage
	info.FirstToken = usage.FirstTokenMs
	if err == nil {
		err = ctx.Err()
	}
	return response, usage, err
}

type runCall struct {
	Index    int    `json:"index,omitempty"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}
type runDelta struct {
	Content string    `json:"content"`
	Calls   []runCall `json:"tool_calls"`
}
type runResponse struct {
	calls      []runCall
	finish     string
	hasContent bool
}

func (r *runResponse) read(c *gin.Context, reader io.Reader, out *runOutput) error {
	limited := &io.LimitedReader{R: reader, N: 8 << 20}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 4096), 512<<10)
	done := false
	for scanner.Scan() {
		line := scanner.Bytes()
		if !bytes.HasPrefix(line, []byte("data:")) {
			continue
		}
		data := bytes.TrimSpace(line[5:])
		if bytes.Equal(data, []byte("[DONE]")) {
			done = true
			continue
		}
		if done {
			return errChatStream
		}
		if err := r.frame(c, data, out, false); err != nil {
			return err
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	if limited.N == 0 || r.finish == "length" {
		return errChatOutputLimit
	}
	return r.validate()
}

func (r *runResponse) validate() error {
	if r.finish == "" || (!r.hasContent && len(r.calls) == 0) || (len(r.calls) > 0) != (r.finish == "tool_calls") {
		return errChatStream
	}
	return nil
}

func (r *runResponse) frame(c *gin.Context, data []byte, out *runOutput, single bool) error {
	var frame struct {
		Error any `json:"error"`
		Usage *struct {
			Prompt     int `json:"prompt_tokens"`
			Completion int `json:"completion_tokens"`
			Total      int `json:"total_tokens"`
		} `json:"usage"`
		Choices []struct {
			Delta   runDelta `json:"delta"`
			Message runDelta `json:"message"`
			Finish  string   `json:"finish_reason"`
		} `json:"choices"`
	}
	if len(data) > 512<<10 || json.Unmarshal(data, &frame) != nil || frame.Error != nil || len(frame.Choices) > 1 {
		return errChatStream
	}
	if frame.Usage != nil {
		if err := chatRunEvent(c, gin.H{"choices": []any{}, "usage": frame.Usage}); err != nil {
			return err
		}
	}
	if len(frame.Choices) == 0 {
		if single {
			return errChatStream
		}
		return nil
	}
	if r.finish != "" {
		return errChatStream
	}
	ch := frame.Choices[0]
	delta := ch.Delta
	if single {
		delta = ch.Message
	}
	if ch.Finish != "" {
		r.finish = ch.Finish
	}
	if delta.Content != "" {
		if out.text.Len()+len(delta.Content) > 256<<10 {
			return errChatOutputLimit
		}
		r.hasContent = true
		out.text.WriteString(delta.Content)
		if out.text.Len()-out.saved >= 4096 || time.Since(out.last) > time.Second {
			if err := out.save(""); err != nil {
				return err
			}
		}
		if err := chatRunEvent(c, gin.H{"choices": []gin.H{{"index": 0, "delta": gin.H{"content": delta.Content}}}}); err != nil {
			return err
		}
	}
	for i, call := range delta.Calls {
		idx := call.Index
		if single {
			idx = i
		}
		if idx < 0 || idx >= 8 {
			return errChatOutputLimit
		}
		for len(r.calls) <= idx {
			r.calls = append(r.calls, runCall{Type: "function"})
		}
		target := &r.calls[idx]
		if call.ID != "" {
			if target.ID != "" && target.ID != call.ID {
				return errChatStream
			}
			target.ID = call.ID
		}
		target.Function.Name += call.Function.Name
		target.Function.Arguments += call.Function.Arguments
		if len(target.Function.Name) > 256 || len(target.Function.Arguments) > 16384 {
			return errChatOutputLimit
		}
	}
	if ch.Finish == "length" && !single {
		return nil
	}
	if ch.Finish == "length" {
		return errChatOutputLimit
	}
	if ch.Finish != "" && ch.Finish != "stop" && ch.Finish != "tool_calls" {
		return errChatStream
	}
	if single {
		return r.validate()
	}
	return nil
}
