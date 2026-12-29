package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

func TestChatPostgresLifecycle(t *testing.T) {
	dsn := os.Getenv("VOIDSWITCH_TEST_CHAT_URL")
	if dsn == "" {
		t.Skip("requires an isolated empty PostgreSQL database")
	}
	db, err := database.Open(dsn, false)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var empty bool
	if err := db.SQL.QueryRow(`SELECT NOT EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public')`).Scan(&empty); err != nil || !empty {
		t.Fatal("expected empty database", err)
	}
	for i := range 2 {
		res, err := db.Migrate(context.Background())
		if err != nil || res.Version < 15 || (i == 1 && res.Applied != 0) {
			t.Fatalf("migration %d: %+v %v", i, res, err)
		}
	}
	f := newDashboardChatFixture(t)
	f.app.GDB = db.Gorm
	f.router = gin.New()
	api := f.router.Group("/api", core.SessionAuth(db.Gorm, f.app.Cfg))
	RegisterMeRoutes(api, f.app)
	user := func(sub string, role constants.Role) database.User {
		u := database.User{Sub: sub, Role: string(role), Enabled: true, TeamIDs: database.JSONOf([]string{})}
		if err := db.Gorm.Create(&u).Error; err != nil {
			t.Fatal(err)
		}
		return u
	}
	member, other := user("first", constants.RoleMember), user("second", constants.RoleMember)
	admin := user("admin", constants.RoleAdmin)
	owner, co := user("owner", constants.RoleOwner), user("co", constants.RoleCoOwner)
	group := database.RoleGroup{Name: "chat"}
	if err := db.Gorm.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Gorm.Create(&database.RoleGroupMembership{UserID: member.ID, Source: "manual", RoleGroupID: group.ID}).Error; err != nil {
		t.Fatal(err)
	}
	provider := createTestProvider(t, f.app, "chat")
	seedRouteWithUpstreams(t, db.Gorm, "chat-model", provider.ID)
	if err := db.Gorm.Model(&database.ExposedModel{}).Where("model_id = ?", "chat-model").Update("allowed_role_group_ids", database.JSONOf([]int{group.ID})).Error; err != nil {
		t.Fatal(err)
	}
	orig := newGatewayDispatcher
	defer func() { newGatewayDispatcher = orig }()
	calls := 0
	newGatewayDispatcher = func(*services.DispatchRequest) gatewayDispatcher {
		calls++
		stream := "data: {\"choices\":[{\"delta\":{\"content\":\"已收到\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
		return stubDispatcher{res: &services.DispatchResult{StatusCode: http.StatusOK, Stream: io.NopCloser(strings.NewReader(stream))}}
	}
	request := func(actor database.User, method, path, body string, allow bool) string {
		t.Helper()
		w := f.serve(f.browserRequest(t, method, "/api/me/chat/"+path, body, actor))
		if (allow && w.Code/100 != 2) || (!allow && w.Code/100 != 4) {
			t.Fatalf("%s %s %s: %d %s", actor.Sub, method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	var conv struct{ ID, Version int }
	parse := func(raw string) {
		t.Helper()
		if err := json.Unmarshal([]byte(raw), &conv); err != nil || conv.ID == 0 {
			t.Fatalf("conversation %s: %v", raw, err)
		}
	}
	create := `{"title":"测试","model":"chat-model"}`
	parse(request(member, "POST", "conversations", create, true))
	firstID := conv.ID
	path := fmt.Sprintf("conversations/%d", firstID)
	body := fmt.Sprintf(`{"version":%d,"model":"chat-model","client_key":"11111111-2222-4333-8444-555555555555","content":"你好"}`, conv.Version)
	if out := request(member, "POST", path+"/runs", body, true); !strings.Contains(out, "已收到") {
		t.Fatalf("missing stream: %s", out)
	}
	request(member, "POST", path+"/runs", body, true)
	if calls != 1 {
		t.Fatalf("dispatches = %d", calls)
	}
	var logs int64
	if err := db.Gorm.Model(&database.RequestLog{}).Where("user_sub = ? AND client_type = ? AND token_id IS NULL", member.Sub, dashboardChat).Count(&logs).Error; err != nil || logs != 1 {
		t.Fatalf("request logs = %d: %v", logs, err)
	}
	var run database.ChatRun
	if err := db.Gorm.Where("conversation_id = ?", firstID).Take(&run).Error; err != nil || run.MessageID == 0 {
		t.Fatalf("chat run: %+v %v", run, err)
	}
	var reply database.ChatMessage
	if err := db.Gorm.Where("id = ? AND conversation_id = ? AND role = ?", run.MessageID, firstID, "assistant").Take(&reply).Error; err != nil || reply.State != "completed" || reply.Content != "已收到" {
		t.Fatalf("assistant message: %+v %v", reply, err)
	}
	var log database.RequestLog
	if err := db.Gorm.Where("user_sub = ? AND client_type = ? AND token_id IS NULL", member.Sub, dashboardChat).Take(&log).Error; err != nil ||
		log.ConversationID == nil || *log.ConversationID != firstID ||
		log.MessageID == nil || *log.MessageID != run.MessageID ||
		log.RunID == nil || *log.RunID != run.ID {
		t.Fatalf("request log link: %+v %v", log, err)
	}
	parse(request(member, "GET", path, "", true))
	archive := func(value bool) {
		parse(request(member, "PATCH", path, fmt.Sprintf(`{"version":%d,"archived":%t}`, conv.Version, value), true))
	}
	archive(true)
	reviewPath := fmt.Sprintf("%s/messages?user_id=%d&message_id=%d", path, member.ID, run.MessageID)
	lastReviewID := 0
	checkReview := func(actor database.User, query, result string, logID, runID int) {
		t.Helper()
		out := request(actor, "GET", reviewPath+query, "", result == "success")
		if strings.Contains(out, "已收到") != (result == "success") {
			t.Fatalf("review %s: %s", actor.Sub, out)
		}
		var events []database.AuditLog
		if err := db.Gorm.Where("action = ? AND id > ?", "chat.review", lastReviewID).Find(&events).Error; err != nil || len(events) != 1 {
			t.Fatalf("review events for %s = %d: %v", actor.Sub, len(events), err)
		}
		event := events[0]
		lastReviewID = event.ID
		var detail struct {
			Via, Source, Result string
			UserID              int `json:"user_id"`
			ConversationID      int `json:"conversation_id"`
			MessageID           int `json:"message_id"`
			RunID               int `json:"run_id"`
			RequestLogID        int `json:"request_log_id"`
		}
		source := "conversation"
		if logID != 0 {
			source = "linked_message"
		}
		if err := json.Unmarshal(event.Detail, &detail); err != nil || event.ActorSub == nil || *event.ActorSub != actor.Sub ||
			detail.Via != "chat" || detail.Result != result || detail.Source != source || detail.UserID != member.ID ||
			detail.ConversationID != firstID || detail.MessageID != reply.ID || detail.RunID != runID || detail.RequestLogID != logID {
			t.Fatalf("review audit for %s %s: %s: %v", actor.Sub, query, event.Detail, err)
		}
	}
	for _, actor := range []database.User{other, admin, co, owner} {
		if actor.ID == co.ID || actor.ID == owner.ID {
			checkReview(actor, "", "success", log.ID, run.ID)
		} else {
			checkReview(actor, fmt.Sprintf("&request_log_id=%d", log.ID), "denied", 0, 0)
		}
		query := fmt.Sprintf("?user_id=%d", member.ID)
		request(actor, "PATCH", path+query, fmt.Sprintf(`{"version":%d,"archived":false}`, conv.Version), false)
	}
	duplicate := log
	duplicate.ID = 0
	if err := db.Gorm.Create(&duplicate).Error; err != nil {
		t.Fatal(err)
	}
	checkReview(owner, "", "success", 0, run.ID)
	checkReview(owner, fmt.Sprintf("&request_log_id=%d", log.ID), "success", log.ID, run.ID)
	checkReview(co, fmt.Sprintf("&request_log_id=%d", duplicate.ID), "success", duplicate.ID, run.ID)
	checkReview(owner, "&request_log_id=invalid", "failed", 0, 0)
	checkReview(owner, "&request_log_id=1&request_log_id=2", "failed", 0, 0)
	unrelated := log
	unrelated.ID, unrelated.UserSub = 0, &other.Sub
	if err := db.Gorm.Create(&unrelated).Error; err != nil {
		t.Fatal(err)
	}
	checkReview(owner, fmt.Sprintf("&request_log_id=%d", unrelated.ID), "failed", 0, run.ID)
	archive(false)
	request(member, "PUT", path+"/grants", `{"scopes":["self.conversations"]}`, true)
	request(other, "GET", path+"/grants", "", false)
	request(member, "PUT", path+"/grants", `{"scopes":[]}`, true)
	if out := request(member, "GET", path+"/grants", "", true); !strings.Contains(out, `"granted":[]`) {
		t.Fatalf("revoked grants: %s", out)
	}
	archive(true)
	policy := fmt.Sprintf("policies/users/%d", member.ID)
	request(owner, "PUT", policy, `{"max_conversations":1,"auto_cleanup":true}`, true)
	request(member, "GET", path, "", true)
	parse(request(member, "POST", "conversations", create, true))
	secondID := conv.ID
	request(member, "GET", path, "", false)
	for _, check := range []struct{ table, column string }{{"chat_conversations", "id"}, {"chat_messages", "conversation_id"}, {"chat_runs", "conversation_id"}} {
		var remaining int64
		if err := db.Gorm.Table(check.table).Where(check.column+" = ?", firstID).Count(&remaining).Error; err != nil || remaining != 0 {
			t.Fatalf("%s after cleanup = %d: %v", check.table, remaining, err)
		}
	}
	var kept database.RequestLog
	if err := db.Gorm.Take(&kept, log.ID).Error; err != nil ||
		kept.ConversationID == nil || *kept.ConversationID != firstID ||
		kept.MessageID == nil || *kept.MessageID != reply.ID ||
		kept.RunID == nil || *kept.RunID != run.ID {
		t.Fatalf("request log after cleanup: %+v %v", kept, err)
	}
	var billed database.UsageDaily
	if err := db.Gorm.Where("user_sub = ?", member.Sub).Take(&billed).Error; err != nil || billed.Requests < 1 {
		t.Fatalf("usage rollup after cleanup: %+v %v", billed, err)
	}
	request(member, "GET", fmt.Sprintf("conversations/%d/messages?message_id=%d", firstID, reply.ID), "", false)
	request(member, "GET", fmt.Sprintf("conversations/%d/messages?message_id=%d", secondID, reply.ID), "", false)
}
