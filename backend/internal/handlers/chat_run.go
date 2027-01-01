package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
	"github.com/siiway/voidswitch/internal/tasks"
)

const chatLease = 45 * time.Second

var (
	errRunConflict = errors.New("Conversation changed, archived or busy. Reload it before sending.")
	errRunReplay   = errors.New("existing chat run")
	errRunStopped  = errors.New("chat run stopped")
)

type chatRunInput struct {
	Content     string   `json:"content"`
	Version     int      `json:"version"`
	ClientKey   string   `json:"client_key"`
	Model       string   `json:"model"`
	Temperature *float64 `json:"temperature"`
	MaxTokens   int      `json:"max_tokens"`
}

func (in chatRunInput) valid() bool {
	return in.Version > 0 && strings.TrimSpace(in.Content) != "" && len(in.Content) <= 64<<10 &&
		len(in.Model) <= 255 && strings.TrimSpace(in.Model) != "" && len(in.ClientKey) <= 255 && strings.TrimSpace(in.ClientKey) != "" &&
		!strings.ContainsRune(in.Content+in.ClientKey+in.Model, 0) && in.MaxTokens >= 0 && in.MaxTokens <= 32768 &&
		(in.Temperature == nil || *in.Temperature >= 0 && *in.Temperature <= 2)
}

func (a *App) registerChatRuns(chat *gin.RouterGroup) {
	chat.POST("/conversations/:id/runs", a.startChatRun)
	chat.GET("/conversations/:id/active-run", a.activeChatRun)
	chat.POST("/runs/:id/cancel", a.cancelChatRun)
	if a.Tasks != nil {
		a.Tasks.Register(&tasks.Task{Name: "chat_run_recovery", MinInterval: 30, Tick: a.recoverChatRuns})
	}
}

func (a *App) activeChatRun(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		a.fail(c, 400, "Invalid conversation ID.")
		return
	}
	var snapshot struct {
		RunID     *int   `json:"run_id"`
		State     string `json:"state"`
		Content   string `json:"content"`
		MessageID *int   `json:"message_id"`
		Pending   bool   `json:"pending"`
	}
	now := time.Now().UTC()
	err = a.GDB.WithContext(c.Request.Context()).Table("chat_conversations AS conv").
		Select(`r.id AS run_id, COALESCE(r.state, 'idle') AS state, COALESCE(m.content, '') AS content, r.message_id,
			EXISTS (SELECT 1 FROM chat_approvals p WHERE p.run_id = r.id AND p.user_id = conv.user_id
			AND p.conversation_id = conv.id AND p.state = 'pending' AND p.expires_at > ?) AS pending`, now).
		Joins(`LEFT JOIN chat_runs r ON r.conversation_id = conv.id AND r.user_id = conv.user_id
			AND r.state IN ('running','waiting') AND r.lease_until > ?`, now).
		Joins("LEFT JOIN chat_messages m ON m.id = r.message_id AND m.run_id = r.id AND m.conversation_id = conv.id").
		Where("conv.id = ? AND conv.user_id = ?", id, core.GetUser(c).User.ID).Take(&snapshot).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		a.fail(c, 404, "Conversation not found.")
		return
	}
	if err != nil {
		a.internal(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, snapshot)
}

func (a *App) beginChatRun(userID, id int, in chatRunInput) (database.ChatConversation, database.ChatRun, error) {
	var conv database.ChatConversation
	var run database.ChatRun
	err := a.chatWrite(userID, id, func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ? AND id = ?", userID, id).Take(&conv).Error; err != nil {
			return err
		}
		q := tx.Where("conversation_id = ? AND client_key = ?", id, in.ClientKey).Limit(1).Find(&run)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected > 0 {
			return errRunReplay
		}
		if conv.Version != in.Version || conv.ArchivedAt != nil {
			return errRunConflict
		}
		var active int64
		if err := tx.Model(&database.ChatRun{}).Where("conversation_id = ? AND state IN ('running','waiting')", id).Count(&active).Error; err != nil {
			return err
		}
		if active > 0 {
			return errRunConflict
		}
		var seq int
		if err := tx.Model(&database.ChatMessage{}).Where("conversation_id = ?", id).Select("COALESCE(MAX(seq),0)").Scan(&seq).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		run = database.ChatRun{UserID: userID, ConversationID: id, Model: in.Model, ClientKey: in.ClientKey, State: "running", LeaseUntil: now.Add(chatLease), ReservedBytes: int64(min(4096, in.MaxTokens*4))}
		if err := tx.Create(&run).Error; err != nil {
			return err
		}
		msgs := []database.ChatMessage{
			{ConversationID: id, RunID: run.ID, Seq: seq + 1, Role: "user", Content: in.Content, State: "completed", Bytes: int64(len(in.Content))},
			{ConversationID: id, RunID: run.ID, Seq: seq + 2, Role: "assistant", State: "running"},
		}
		if err := tx.Create(&msgs).Error; err != nil {
			return err
		}
		run.MessageID = msgs[1].ID
		if err := tx.Model(&run).Update("message_id", run.MessageID).Error; err != nil {
			return err
		}
		conv.Version++
		conv.Model = in.Model
		conv.LastActivityAt = now
		return tx.Model(&conv).Updates(map[string]any{"version": conv.Version, "model": conv.Model, "last_activity_at": now}).Error
	})
	return conv, run, err
}

func (a *App) startChatRun(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	var in chatRunInput
	dec := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10))
	dec.DisallowUnknownFields()
	if err != nil || id <= 0 || dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF || !in.valid() {
		a.fail(c, 400, "Invalid chat request.")
		return
	}
	if in.MaxTokens == 0 {
		// No explicit max_tokens: follow the selected model's configured output
		// limit when it has one, otherwise the gateway's 4096 default.
		in.MaxTokens = 4096
		var model database.ExposedModel
		if err := a.GDB.Select("limit_output").Where("model_id = ? AND enabled = ?", in.Model, true).Take(&model).Error; err == nil &&
			model.LimitOutput != nil && *model.LimitOutput > 0 && *model.LimitOutput <= 32768 {
			in.MaxTokens = *model.LimitOutput
		}
	}
	uv := core.GetUser(c)
	if err := a.recoverRunQuery(a.GDB.WithContext(c.Request.Context()).Where("user_id = ? AND conversation_id = ?", uv.User.ID, id)); err != nil {
		a.internal(c, err)
		return
	}
	var existing database.ChatRun
	lookup := a.GDB.WithContext(c.Request.Context()).Select("id, state").
		Where("user_id = ? AND conversation_id = ? AND client_key = ?", uv.User.ID, id, in.ClientKey).
		Limit(1).Find(&existing)
	if lookup.Error != nil {
		a.internal(c, lookup.Error)
		return
	}
	if lookup.RowsAffected > 0 {
		chatRunHeaders(c)
		chatRunEnd(c, existing.ID, existing.State, "")
		return
	}
	if denied, _ := a.checkGatewayAccess(c, uv, nil, in.Model); denied != nil {
		a.recordChatDenial(c, id, 0, denied.Status)
		a.fail(c, denied.Status, denied.Msg)
		return
	}
	conv, run, err := a.beginChatRun(uv.User.ID, id, in)
	replay := errors.Is(err, errRunReplay)
	if err != nil && !replay {
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			a.fail(c, 404, "Conversation not found.")
		case errors.Is(err, errRunConflict):
			a.fail(c, 409, err.Error())
		default:
			a.storageResponse(c, nil, err)
		}
		return
	}
	chatRunHeaders(c)
	if replay {
		chatRunEnd(c, run.ID, run.State, "")
		return
	}
	client := c.Request.Context()
	ctx, cancel := context.WithTimeout(services.WithChatLink(context.WithoutCancel(client), id, run.MessageID, run.ID), 10*time.Minute)
	original := c.Request
	c.Request = original.WithContext(ctx)
	defer func() { c.Request = original }()
	stream := newChatStream(client, c.Writer)
	defer stream.finish()
	c.Set("chatRunWriter", stream)
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.watchChatRun(ctx, cancel, run.ID)
	}()
	state, detail := "failed", "Generation failed."
	defer func() {
		cancel()
		<-done
		actual, err := a.settleChatRun(run, state, false)
		if err != nil {
			slog.Error("chat run settlement failed", "run_id", run.ID, "error", err)
			actual = "failed"
			detail = "Could not save chat response."
		}
		if actual == "cancelled" {
			detail = ""
		}
		chatRunEnd(c, run.ID, actual, detail)
	}()
	if err := chatRunEvent(c, gin.H{"run_id": run.ID, "state": "running"}); err != nil {
		return
	}
	err = a.generateChat(c, conv, run, in)
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		state = "cancelled"
	case ctx.Err() != nil:
		detail = "Generation timed out."
	case err == nil:
		state, detail = "completed", ""
	case errors.Is(err, errChatOutputLimit):
		detail = "Chat output limit reached."
	case errors.Is(err, errChatStorage):
		detail = "Chat storage limit reached or response could not be saved."
	}
}

func (a *App) recordChatDenial(c *gin.Context, conversationID, runID, status int) {
	actor := core.GetUser(c)
	err := a.audit(c, core.AuditInput{
		ActorSub: &actor.User.Sub, ActorName: servicesName(actor), Scope: core.AuditScopeSelf,
		Action: "chat.run.denied", Via: "chat", IP: strPtr(clientIP(c)),
		TargetType: strPtr("chat_conversation"), TargetID: strPtr(strconv.Itoa(conversationID)),
		Detail: gin.H{"status": status, "run_id": runID, "conversation_id": conversationID},
	})
	if err != nil {
		slog.Error("chat denial audit failed", "error", err)
	}
}

func chatRunHeaders(c *gin.Context) {
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-store")
	c.Header("X-Accel-Buffering", "no")
}

func chatRunEvent(c *gin.Context, event any) error {
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	return chatRunWrite(c, fmt.Sprintf("data: %s\n\n", data))
}

func chatRunEnd(c *gin.Context, id int, state, detail string) {
	event := gin.H{"run_id": id, "state": state}
	if detail != "" {
		event["error"] = detail
	}
	if chatRunEvent(c, event) == nil {
		if err := chatRunWrite(c, "data: [DONE]\n\n"); err != nil {
			return
		}
	}
}

func (a *App) watchChatRun(ctx context.Context, cancel context.CancelFunc, id int) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			q := a.GDB.WithContext(ctx).Model(&database.ChatRun{}).Where("id = ? AND state IN ('running','waiting') AND lease_until > ?", id, now).Update("lease_until", now.Add(chatLease))
			if q.Error != nil || q.RowsAffected != 1 {
				cancel()
				return
			}
		}
	}
}

func (a *App) cancelChatRun(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	var run database.ChatRun
	if err != nil || id <= 0 {
		a.fail(c, 400, "Invalid run ID.")
		return
	}
	if err := a.GDB.Where("id = ? AND user_id = ?", id, core.GetUser(c).User.ID).Take(&run).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			a.fail(c, 404, "Chat run not found.")
		} else {
			a.internal(c, err)
		}
		return
	}
	state, err := a.settleChatRun(run, "cancelled", false)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(200, gin.H{"run_id": id, "state": state})
}

func (a *App) settleChatRun(run database.ChatRun, state string, expiredOnly bool) (string, error) {
	err := a.chatWrite(run.UserID, run.ConversationID, func(tx *gorm.DB) error {
		q := tx.Model(&database.ChatRun{}).Where("id = ? AND user_id = ? AND state IN ('running','waiting')", run.ID, run.UserID)
		if expiredOnly {
			q = q.Where("lease_until <= ?", time.Now().UTC())
		}
		q = q.Updates(map[string]any{"state": state, "reserved_bytes": 0})
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return errRunStopped
		}
		if err := invalidateChatApprovals(tx.Where("run_id = ?", run.ID), run.ConversationID); err != nil {
			return err
		}
		return tx.Model(&database.ChatMessage{}).Where("run_id = ? AND state = 'running'", run.ID).Update("state", state).Error
	})
	if errors.Is(err, errRunStopped) {
		err = a.GDB.Select("state").Take(&run).Error
		state = run.State
	}
	return state, err
}

func (a *App) recoverChatRuns(ctx context.Context) error {
	return a.recoverRunQuery(a.GDB.WithContext(ctx))
}

func (a *App) recoverRunQuery(db *gorm.DB) error {
	ctx := db.Statement.Context
	var runs []database.ChatRun
	if err := db.Where("state IN ('running','waiting') AND lease_until <= ?", time.Now().UTC()).Order("lease_until").Limit(100).Find(&runs).Error; err != nil {
		return err
	}
	var result error
	for _, run := range runs {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, err := a.settleChatRun(run, "interrupted", true); err != nil {
			result = errors.Join(result, err)
		}
	}
	return result
}
