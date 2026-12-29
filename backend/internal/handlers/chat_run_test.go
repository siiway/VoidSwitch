package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

const runInputJSON = `{"version":1,"content":"hello","client_key":"abc","model":"open-model"}`

func runFixture(t *testing.T) (*dashboardChatFixture, int, string) {
	t.Helper()
	f := newDashboardChatFixture(t)
	db := f.app.GDB
	if err := db.AutoMigrate(&database.ChatConversation{}, &database.ChatMessage{}, &database.ChatRun{}, &database.ChatPolicy{}, &database.ChatUsage{}, &database.ChatPersonaRevision{}, &database.ChatSkill{}, &database.ChatMCPCredential{}, &database.ChatGrant{}, &database.ChatApproval{}, &database.AuditLog{}); err != nil {
		t.Fatal(err)
	}
	conv := database.ChatConversation{UserID: f.member.ID, Title: "mine", Version: 1, Model: "open-model"}
	if err := db.Create(&conv).Error; err != nil {
		t.Fatal(err)
	}
	return f, conv.ID, fmt.Sprintf("/api/me/chat/conversations/%d/runs", conv.ID)
}

func stubRunRounds(t *testing.T, frames ...string) *[]*services.DispatchRequest {
	t.Helper()
	var requests []*services.DispatchRequest
	old := newGatewayDispatcher
	newGatewayDispatcher = func(req *services.DispatchRequest) gatewayDispatcher {
		i := len(requests)
		requests = append(requests, req)
		if i >= len(frames) {
			t.Fatal("unexpected dispatch")
		}
		return stubDispatcher{res: &services.DispatchResult{StatusCode: 200, Stream: io.NopCloser(strings.NewReader(frames[i])), Usage: services.Usage{PromptTokens: 2, CompletionTokens: 1, TotalTokens: 3}}}
	}
	t.Cleanup(func() { newGatewayDispatcher = old })
	return &requests
}

const runPartial = `data: {"choices":[{"delta":{"content":"你好"}}]}` + "\n\n"
const runFinished = runPartial + `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}` + "\n\ndata: [DONE]\n\n"

type stalledChatWriter struct {
	gin.ResponseWriter
	started chan struct{}
	release chan struct{}
}

func (w *stalledChatWriter) WriteString(string) (int, error) {
	close(w.started)
	<-w.release
	return 0, io.ErrClosedPipe
}

type deadlineChatWriter struct{ *stalledChatWriter }

func (deadlineChatWriter) SetWriteDeadline(time.Time) error { return nil }

func TestChatRunUnsupportedDeadline(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	w := &stalledChatWriter{ResponseWriter: c.Writer, started: make(chan struct{}), release: make(chan struct{})}
	defer close(w.release)
	c.Writer = w
	done := make(chan struct{})
	go func() {
		defer close(done)
		chatRunEnd(c, 1, "completed", "")
		s := newChatStream(context.Background(), w)
		s.frames <- "initial"
		s.finish()
	}()
	select {
	case <-w.started:
		t.Fatal("write attempted without a deadline")
	case <-time.After(time.Second):
		t.Fatal("stream cleanup blocked")
	case <-done:
	}
}

func TestChatRunHTTPDeadline(t *testing.T) {
	f, _, path := runFixture(t)
	stubRunRounds(t, runFinished)
	server := httptest.NewServer(f.router)
	defer server.Close()
	req, err := http.NewRequest(http.MethodPost, server.URL+path, strings.NewReader(runInputJSON))
	if err != nil {
		t.Fatal(err)
	}
	req.Header = f.browserRequest(t, "POST", path, runInputJSON, f.member).Header
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || !strings.Contains(string(body), "你好") || !strings.Contains(string(body), "[DONE]") {
		t.Fatal(string(body), err)
	}
}

func TestChatRunStalledWriter(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	w := &stalledChatWriter{ResponseWriter: c.Writer, started: make(chan struct{}), release: make(chan struct{})}
	s := newChatStream(context.Background(), deadlineChatWriter{w})
	c.Set("chatRunWriter", s)
	defer s.finish()
	defer close(w.release)
	if err := chatRunWrite(c, "initial"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-w.started:
	case <-time.After(time.Second):
		t.Fatal("writer did not start")
	}
	result := make(chan error, 1)
	go func() {
		for range cap(s.frames) + 2 {
			if err := chatRunWrite(c, "delta"); err != nil {
				result <- err
				return
			}
		}
		result <- nil
	}()
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("stalled client blocked generation")
	}
}

func TestChatRunDisconnect(t *testing.T) {
	for _, state := range []string{"completed", "cancelled"} {
		t.Run(state, func(t *testing.T) {
			f, id, path := runFixture(t)
			active := strings.TrimSuffix(path, "runs") + "active-run"
			reader, writer := io.Pipe()
			old := newGatewayDispatcher
			started := make(chan context.Context, 1)
			newGatewayDispatcher = func(req *services.DispatchRequest) gatewayDispatcher {
				started <- req.Ctx
				return stubDispatcher{res: &services.DispatchResult{StatusCode: 200, Stream: reader, Usage: services.Usage{TotalTokens: 3}}}
			}
			client, disconnect := context.WithCancel(context.Background())
			req := f.browserRequest(t, "POST", path, runInputJSON, f.member).WithContext(client)
			done := make(chan struct{})
			go func() { defer close(done); f.serve(req) }()
			defer func() {
				disconnect()
				if err := writer.Close(); err != nil {
					t.Error(err)
				}
				<-done
				newGatewayDispatcher = old
			}()
			var ctx context.Context
			select {
			case ctx = <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("dispatch not started")
			}
			disconnect()
			if ctx.Err() != nil {
				t.Fatal(ctx.Err())
			}
			for _, part := range []string{runPartial, "\n"} {
				if _, err := io.WriteString(writer, part); err != nil {
					t.Fatal(err)
				}
			}
			if got := f.serve(f.browserRequest(t, "GET", active, "", f.owner)); got.Code != 404 {
				t.Fatal(got.Body)
			}
			link := services.ChatLinkFromContext(ctx)
			got := f.serve(f.browserRequest(t, "GET", active, "", f.member))
			var snapshot map[string]any
			if err := json.Unmarshal(got.Body.Bytes(), &snapshot); err != nil || snapshot["run_id"] != float64(link.RunID) || snapshot["message_id"] != float64(link.MessageID) || snapshot["content"] != "你好" || snapshot["state"] != "running" || snapshot["pending"] != false {
				t.Fatal(got.Body, err)
			}
			want := "你好"
			if state == "cancelled" {
				approval := database.ChatApproval{RunID: link.RunID, ConversationID: id, UserID: f.member.ID, State: "pending", ExpiresAt: time.Now().UTC().Add(time.Minute)}
				if err := f.app.GDB.Create(&approval).Error; err != nil {
					t.Fatal(err)
				}
				if got := f.serve(f.browserRequest(t, "GET", active, "", f.member)); !strings.Contains(got.Body.String(), `"pending":true`) {
					t.Fatal(got.Body)
				}
				stop := fmt.Sprintf("/api/me/chat/runs/%d/cancel", link.RunID)
				if got := f.serve(f.browserRequest(t, "POST", stop, "", f.member)); got.Code != 200 {
					t.Fatal(got.Body)
				}
			} else {
				want += "你好"
				if _, err := io.WriteString(writer, runFinished); err != nil {
					t.Fatal(err)
				}
				if err := writer.Close(); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case <-done:
			case <-time.After(6 * time.Second):
				t.Fatal("generation did not stop")
			}
			var msg database.ChatMessage
			if err := f.app.GDB.First(&msg, link.MessageID).Error; err != nil || msg.State != state || msg.Content != want {
				t.Fatal(msg, err)
			}
			if got := f.serve(f.browserRequest(t, "GET", active, "", f.member)); !strings.Contains(got.Body.String(), `"run_id":null`) {
				t.Fatal(got.Body)
			}
		})
	}
}

func TestChatRunAccess(t *testing.T) {
	f, _, path := runFixture(t)
	stubRunRounds(t)
	req := f.browserRequest(t, "POST", path, runInputJSON, f.member)
	req.Header.Del("Sec-Fetch-Mode")
	if got := f.serve(req); got.Code != 403 {
		t.Fatalf("no browser: %d", got.Code)
	}
	for _, tc := range []struct {
		user   database.User
		body   string
		status int
	}{
		{f.owner, runInputJSON, 404},
		{f.member, strings.Replace(runInputJSON, "open-model", "closed-model", 1), 403},
		{f.member, strings.Replace(runInputJSON, "hello", `hello","role":"system`, 1), 400},
		{f.member, strings.Replace(runInputJSON, "1", "2", 1), 409},
	} {
		if got := f.serve(f.browserRequest(t, "POST", path, tc.body, tc.user)); got.Code != tc.status {
			t.Fatalf("want %d: %d %s", tc.status, got.Code, got.Body.String())
		}
	}
	var count int64
	if err := f.app.GDB.Model(&database.AuditLog{}).Where("action = ?", "chat.run.denied").Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("denied audit events: %d, %v", count, err)
	}
}

func TestChatRunStreamReplayAndTruncation(t *testing.T) {
	f, _, path := runFixture(t)
	requests := stubRunRounds(t, runFinished, runPartial+"data: [DONE]\n\n")
	for _, tc := range []struct{ body, state string }{{runInputJSON, "completed"}, {runInputJSON, "completed"}, {strings.NewReplacer("abc", "def", "1", "2").Replace(runInputJSON), "failed"}} {
		got := f.serve(f.browserRequest(t, "POST", path, tc.body, f.member))
		if got.Code != 200 || !strings.Contains(got.Body.String(), `"state":"`+tc.state+`"`) {
			t.Fatalf("response %d %s", got.Code, got.Body.String())
		}
	}
	if len(*requests) != 2 {
		t.Fatal(len(*requests))
	}
	history := (*requests)[1].Body["messages"].([]any)
	if len(history) != 3 || history[1].(map[string]any)["content"] != "你好" {
		t.Fatal(history)
	}
	var messages []database.ChatMessage
	if err := f.app.GDB.Order("seq").Find(&messages).Error; err != nil || len(messages) != 4 || messages[3].Content != "你好" || messages[3].State != "failed" || messages[3].Bytes != 6 {
		t.Fatal(messages, err)
	}
	var logs []database.RequestLog
	if err := f.app.GDB.Select("success").Order("id").Find(&logs).Error; err != nil || len(logs) != 2 || !logs[0].Success || logs[1].Success {
		t.Fatal(logs, err)
	}
	var usage database.ChatUsage
	if err := f.app.GDB.First(&usage).Error; err != nil || usage.ReservedBytes != 0 {
		t.Fatal(usage, err)
	}
}

func TestChatRunToolLoop(t *testing.T) {
	f, _, path := runFixture(t)
	calls := stubRunRounds(t, `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"unique-call","function":{"name":"platform_self_usage","arguments":"{"}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}

data: [DONE]

`, runFinished)
	got := f.serve(f.browserRequest(t, "POST", path, runInputJSON, f.member))
	if len(*calls) != 2 || strings.Contains(got.Body.String(), "unique-call") || !strings.Contains(got.Body.String(), `"state":"completed"`) {
		t.Fatal(got.Body.String())
	}
	link := services.ChatLinkFromContext((*calls)[0].Ctx)
	if link.RunID == 0 || link.MessageID == 0 || link.ConversationID == 0 || services.ChatLinkFromContext((*calls)[1].Ctx) != link {
		t.Fatal(link)
	}
	msgs := (*calls)[1].Body["messages"].([]any)
	if len(msgs) != 3 || msgs[2].(map[string]any)["tool_call_id"] != "unique-call" {
		t.Fatal(msgs)
	}
	var tool database.ChatMessage
	if err := f.app.GDB.Where("role = 'tool'").Take(&tool).Error; err != nil || !strings.HasPrefix(tool.Content, "platform_self_usage\n") {
		t.Fatal(tool, err)
	}
}

func TestChatRunLimitDrainsUsageAndSkipsFailedHistory(t *testing.T) {
	f, _, path := runFixture(t)
	requests := stubRunRounds(t, runPartial+`data: {"choices":[{"delta":{},"finish_reason":"length"}]}

data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}

data: [DONE]

`, runFinished)
	got := f.serve(f.browserRequest(t, "POST", path, runInputJSON, f.member))
	if !strings.Contains(got.Body.String(), `"total_tokens":3`) || !strings.Contains(got.Body.String(), `"state":"failed"`) {
		t.Fatal(got.Body.String())
	}
	next := strings.NewReplacer("abc", "def", "1", "2", "hello", "next").Replace(runInputJSON)
	got = f.serve(f.browserRequest(t, "POST", path, next, f.member))
	if len(*requests) != 2 || !strings.Contains(got.Body.String(), `"state":"completed"`) {
		t.Fatal(got.Body.String())
	}
	history := (*requests)[1].Body["messages"].([]any)
	if len(history) != 1 || history[0].(map[string]any)["content"] != "next" {
		t.Fatal(history)
	}
}

func TestChatRunRejectsIncompleteToolResponse(t *testing.T) {
	for _, reason := range []string{"", "stop"} {
		var response runResponse
		frame := fmt.Sprintf(`{"choices":[{"message":{"tool_calls":[{"id":"call","function":{"name":"platform_self_usage","arguments":"{}"}}]},"finish_reason":%q}]}`, reason)
		if err := response.frame(nil, []byte(frame), &runOutput{}, true); err != errChatStream {
			t.Fatalf("reason %q: %v", reason, err)
		}
	}
}

func TestChatRunRecoveryAndCancel(t *testing.T) {
	f, id, _ := runFixture(t)
	db := f.app.GDB
	input := chatRunInput{Content: "hello", Version: 1, Model: "open-model", ClientKey: "one", MaxTokens: 1024}
	_, run, err := f.app.beginChatRun(f.member.ID, id, input)
	if err != nil {
		t.Fatal(err)
	}
	output := runOutput{app: f.app, run: run}
	output.text.WriteString("partial")
	if err := output.save(""); err != nil {
		t.Fatal(err)
	}
	if err := f.app.recoverChatRuns(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&run).Error; err != nil || run.State != "running" || run.ReservedBytes != 4089 {
		t.Fatal(run, err)
	}
	if err := db.Model(&run).Update("lease_until", time.Now().UTC().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	approval := database.ChatApproval{RunID: run.ID, ConversationID: id, UserID: run.UserID, State: "pending", Ciphertext: "pending"}
	if err := db.Create(&approval).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.app.recoverChatRuns(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&approval).Error; err != nil || approval.State != "revoked" || approval.Ciphertext != "" {
		t.Fatal(approval, err)
	}
	var msg database.ChatMessage
	if err := db.First(&msg, run.MessageID).Error; err != nil || msg.State != "interrupted" || msg.Content != "partial" {
		t.Fatal(msg, err)
	}
	input.Version++
	input.ClientKey = "two"
	_, run, err = f.app.beginChatRun(f.member.ID, id, input)
	if err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/me/chat/runs/%d/cancel", run.ID)
	if got := f.serve(f.browserRequest(t, "POST", path, "", f.owner)); got.Code != 404 {
		t.Fatal(got.Code)
	}
	results := make(chan string, 2)
	for range 2 {
		req := f.browserRequest(t, "POST", path, "", f.member)
		go func() { results <- f.serve(req).Body.String() }()
	}
	for range 2 {
		if body := <-results; !strings.Contains(body, `"state":"cancelled"`) {
			t.Fatal(body)
		}
	}
	if state, err := f.app.settleChatRun(run, "completed", false); err != nil || state != "cancelled" {
		t.Fatal(state, err)
	}
	var usage database.ChatUsage
	if err := db.First(&usage).Error; err != nil || usage.ReservedBytes != 0 {
		t.Fatal(usage, err)
	}
}
