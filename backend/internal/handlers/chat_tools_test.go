package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

type chatToolFixture struct {
	*dashboardChatFixture
	run database.ChatRun
}

func newChatToolFixture(t *testing.T) *chatToolFixture {
	t.Helper()
	f := newDashboardChatFixture(t)
	db := f.app.GDB
	if err := db.AutoMigrate(&database.ChatConversation{}, &database.ChatMessage{}, &database.ChatRun{}, &database.ChatGrant{}, &database.ChatApproval{}, &database.AuditLog{}); err != nil {
		t.Fatal(err)
	}
	conversation := database.ChatConversation{UserID: f.member.ID, Title: "mine"}
	if err := db.Create(&conversation).Error; err != nil {
		t.Fatal(err)
	}
	run := database.ChatRun{ConversationID: conversation.ID, UserID: f.member.ID, State: "running", Model: "open-model", LeaseUntil: time.Now().UTC().Add(time.Minute)}
	if err := db.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	return &chatToolFixture{f, run}
}

func (f *chatToolFixture) request(t *testing.T, user database.User, method, body string, approvalID, status int) string {
	t.Helper()
	path := fmt.Sprintf("/api/me/chat/conversations/%d/grants", f.run.ConversationID)
	if approvalID > 0 {
		path = fmt.Sprintf("/api/me/chat/approvals/%d/decision", approvalID)
	}
	response := f.serve(f.browserRequest(t, method, path, body, user))
	if response.Code != status {
		t.Fatalf("%s %s: %d want %d %s", method, path, response.Code, status, response.Body.String())
	}
	return response.Body.String()
}

func (f *chatToolFixture) start(t *testing.T, id, name, args string) (database.ChatApproval, chatInvocation) {
	t.Helper()
	call, err := parseChatInvocation(name, args)
	if err != nil {
		t.Fatal(err)
	}
	approval, err := f.app.startChatTool(t.Context(), f.run, id, call)
	if err != nil {
		t.Fatal(err)
	}
	return approval, call
}

func TestChatToolSummaries(t *testing.T) {
	f := newChatToolFixture(t)
	tools := f.app.chatPlatformTools(f.member.ID)
	if len(tools) != 7 {
		t.Fatalf("member tools: %v", tools)
	}
	for _, name := range []string{"platform_self_models", "platform_self_tokens", "platform_self_requests", "platform_self_usage"} {
		result, err := f.app.executeChatTool(t.Context(), f.run, name, name, "{}")
		if err != nil || !json.Valid([]byte(result)) || strings.Contains(result, "closed-model") || strings.Contains(result, "vs-test") || strings.Contains(result, "dashboard-chat-member-key") {
			t.Fatalf("%s: %s %v", name, result, err)
		}
		if name == "platform_self_models" && !strings.Contains(result, "open-model") {
			t.Fatal(result)
		}
		if _, err := f.app.executeChatTool(t.Context(), f.run, name+"bad", name, `{"user_id":1}`); err == nil {
			t.Fatal("accepted caller-supplied user")
		}
	}
	var count int64
	if err := f.app.GDB.Model(&database.AuditLog{}).Where("action = ? AND actor_sub = ?", "chat.tool.success", f.member.Sub).Count(&count).Error; err != nil || count != 4 {
		t.Fatalf("summary audits %d: %v", count, err)
	}
}

func TestChatToolHighImpactAndReplay(t *testing.T) {
	f := newChatToolFixture(t)
	f.request(t, f.owner, "GET", "", 0, 404)
	f.request(t, f.member, "PUT", `{"scopes":["provider.list"]}`, 0, 409)
	f.request(t, f.member, "PUT", `{"scopes":["self.token-disable"]}`, 0, 200)
	args := fmt.Sprintf(`{"token_id":%d,"reason":"private reason"}`, f.tokenID)
	approval, call := f.start(t, "unique", "platform_self_token_disable", args)
	if approval.State != "pending" || strings.Contains(approval.Ciphertext, "private reason") {
		t.Fatal("approval not encrypted or bypassed")
	}
	pending := f.request(t, f.member, "GET", "", 0, 200)
	if !strings.Contains(pending, "private reason") || !strings.Contains(pending, `"high_impact":true`) {
		t.Fatal(pending)
	}
	f.request(t, f.outsider, "POST", `{"decision":"once"}`, approval.ID, 404)
	f.request(t, f.member, "POST", `{"decision":"grant"}`, approval.ID, 409)
	f.request(t, f.member, "POST", `{"decision":"once"}`, approval.ID, 200)
	f.request(t, f.member, "POST", `{"decision":"once"}`, approval.ID, 409)
	changed := call
	changed.args = "{}"
	if _, err := f.app.consumeChatTool(t.Context(), approval, changed); err == nil {
		t.Fatal("changed parameters accepted")
	}
	if _, err := f.app.consumeChatTool(t.Context(), approval, call); err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.consumeChatTool(t.Context(), approval, call); err == nil {
		t.Fatal("approval reused")
	}
	var token database.VoidToken
	if err := f.app.GDB.Take(&token, f.tokenID).Error; err != nil || token.Enabled {
		t.Fatalf("token status: %v", err)
	}
	var details []string
	if err := f.app.GDB.Model(&database.AuditLog{}).Pluck("detail", &details).Error; err != nil {
		t.Fatal(err)
	}
	audit := strings.Join(details, "")
	if strings.Contains(audit, "private reason") || !strings.Contains(audit, `"via":"chat"`) || !strings.Contains(audit, `"basis":"once"`) {
		t.Fatal(audit)
	}
}

func TestChatToolGrantExpiryAndRevocation(t *testing.T) {
	f := newChatToolFixture(t)
	approval, call := f.start(t, "first", "self.conversations", "{}")
	f.request(t, f.member, "POST", `{"decision":"grant"}`, approval.ID, 200)
	if _, err := f.app.consumeChatTool(t.Context(), approval, call); err != nil {
		t.Fatal(err)
	}
	next, call := f.start(t, "next", "self.conversations", "{}")
	if next.Basis != "pregrant" {
		t.Fatal(next)
	}
	f.request(t, f.member, "PUT", `{"scopes":[]}`, 0, 200)
	if _, err := f.app.consumeChatTool(t.Context(), next, call); err == nil {
		t.Fatal("revoked grant accepted")
	}
	expired, _ := f.start(t, "expired", "self.conversations", "{}")
	if err := f.app.GDB.Model(&expired).Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	f.request(t, f.member, "POST", `{"decision":"once"}`, expired.ID, 409)
	if err := f.app.GDB.AutoMigrate(&database.ChatMCPService{}, &database.ChatPersonaRevision{}); err != nil {
		t.Fatal(err)
	}
	service := database.ChatMCPService{Name: "test", URL: "https://example.test", Enabled: true}
	if err := f.app.GDB.Create(&service).Error; err != nil {
		t.Fatal(err)
	}
	persona := database.ChatPersonaRevision{UserID: f.member.ID, MCPIDs: []int{service.ID}}
	if err := f.app.GDB.Create(&persona).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.app.GDB.Model(&database.ChatConversation{}).Where("id = ?", f.run.ConversationID).Update("persona_revision_id", persona.ID).Error; err != nil {
		t.Fatal(err)
	}
	remote, _ := f.start(t, "remote", chatMCPPrefix(service)+"test", `{"text":"hello"}`)
	f.request(t, f.member, "POST", `{"decision":"grant"}`, remote.ID, 409)
	f.request(t, f.member, "POST", `{"decision":"deny"}`, remote.ID, 200)
	if err := f.app.waitChatDecision(t.Context(), remote); err == nil {
		t.Fatal("denied call accepted")
	}
	cancelled, _ := f.start(t, "cancel", "self.conversations", "{}")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := f.app.waitChatDecision(ctx, cancelled); err == nil {
		t.Fatal("cancelled call accepted")
	}
	if err := invalidateChatApprovals(f.app.GDB, f.run.ConversationID); err != nil {
		t.Fatal(err)
	}
	f.request(t, f.member, "POST", `{"decision":"once"}`, cancelled.ID, 409)
}

func TestChatToolDowngrade(t *testing.T) {
	f := newChatToolFixture(t)
	if err := f.app.GDB.Model(&f.member).Update("role", f.owner.Role).Error; err != nil {
		t.Fatal(err)
	}
	approval, call := f.start(t, "role", "provider.list", "{}")
	f.request(t, f.member, "POST", `{"decision":"once"}`, approval.ID, 200)
	if err := f.app.GDB.Model(&f.member).Update("role", f.outsider.Role).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.consumeChatTool(t.Context(), approval, call); err == nil {
		t.Fatal("demotion ignored")
	}
	if _, err := f.app.startChatTool(t.Context(), f.run, "denied", call); err == nil {
		t.Fatal("disallowed request created")
	}
}

func TestChatToolApprovalResume(t *testing.T) {
	f := newChatToolFixture(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	type outcome struct {
		result string
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		result, err := f.app.executeChatTool(ctx, f.run, "resume", "platform_self_conversations", "{}")
		done <- outcome{result, err}
	}()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case response := <-done:
			if response.err != nil || !strings.Contains(response.result, "mine") {
				t.Fatalf("unexpected result: %+v", response)
			}
			if _, err := f.app.executeChatTool(ctx, f.run, "resume", "platform_self_conversations", "{}"); err == nil {
				t.Fatal("duplicate call accepted")
			}
			return
		case <-ticker.C:
			var pending []database.ChatApproval
			if err := f.app.GDB.Where("state = ?", "pending").Find(&pending).Error; err != nil {
				t.Fatal(err)
			}
			if len(pending) > 0 {
				f.request(t, f.member, "POST", `{"decision":"once"}`, pending[0].ID, 200)
				ticker.Stop()
			}
		}
	}
}

// A co-owner's built-in chat gets the platform action surface (not only the
// seven self helpers), and a platform action runs through the Platform API
// bridge under the normal approval flow.
func TestChatToolCoOwnerPlatformActions(t *testing.T) {
	f := newChatToolFixture(t)
	if err := f.app.GDB.Model(&f.member).Update("role", string(constants.RoleCoOwner)).Error; err != nil {
		t.Fatal(err)
	}
	tools := f.app.chatPlatformTools(f.member.ID)
	names := map[string]bool{}
	for _, raw := range tools {
		fn, _ := raw["function"].(gin.H)
		if name, ok := fn["name"].(string); ok {
			names[name] = true
		}
	}
	for _, want := range []string{"platform_self_usage", "platform_provider_list", "platform_model_list", "platform_node_list", "platform_request_log_list"} {
		if !names[want] {
			t.Fatalf("co-owner tools missing %s (got %d tools)", want, len(names))
		}
	}
	if names["platform_provider_key_list"] {
		t.Fatal("provider-key action should stay on the Platform API")
	}

	// The grants list offers the platform actions for the role.
	grants := f.request(t, f.member, "GET", "", 0, 200)
	if !strings.Contains(grants, `"provider.list"`) || !strings.Contains(grants, `"model.list"`) {
		t.Fatalf("grants list missing platform actions: %s", grants)
	}

	approval, call := f.start(t, "list-providers", "platform_provider_list", `{"reason":"check providers"}`)
	if approval.State != "pending" {
		t.Fatalf("platform action should need approval, state=%s", approval.State)
	}
	f.request(t, f.member, "POST", `{"decision":"once"}`, approval.ID, 200)
	result, err := f.app.consumeChatTool(t.Context(), approval, call)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result, "dash-chat") {
		t.Fatalf("provider list result: %s", result)
	}
}
