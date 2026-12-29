package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/siiway/voidswitch/internal/database"
)

func chatResourceFixture(t *testing.T) *dashboardChatFixture {
	t.Helper()
	f := newDashboardChatFixture(t)
	if err := f.app.GDB.AutoMigrate(&database.AuditLog{}); err != nil {
		t.Fatal(err)
	}
	if err := f.app.GDB.AutoMigrate(&database.ChatConversation{}, &database.ChatUsage{}, &database.ChatPolicy{}, &database.ChatRun{}, &database.ChatPersonaRevision{}, &database.ChatSkill{}, &database.ChatMCPService{}, &database.ChatMCPCredential{}); err != nil {
		t.Fatal(err)
	}
	return f
}

func resourceRequest(t *testing.T, f *dashboardChatFixture, u database.User, method, path, body string, status int) string {
	t.Helper()
	w := f.serve(f.browserRequest(t, method, "/api/me/chat/"+path, body, u))
	if w.Code != status {
		t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
	}
	return w.Body.String()
}

func TestChatResourcePersona(t *testing.T) {
	f := chatResourceFixture(t)
	db := f.app.GDB
	skill := `{"name":"参考","files":{"SKILL.md":"hello","references/test.txt":"memo"}}`
	resourceRequest(t, f, f.member, "POST", "skills", skill, 200)
	resourceRequest(t, f, f.member, "POST", "skills", skill, 409)
	persona := `{"name":"one","prompt":"旧","skill_ids":[1]}`
	resourceRequest(t, f, f.outsider, "POST", "personas", persona, 400)
	var p database.ChatPersonaRevision
	if err := json.Unmarshal([]byte(resourceRequest(t, f, f.member, "POST", "personas", persona, 200)), &p); err != nil {
		t.Fatal(err)
	}
	if p.ID == 0 || p.PersonaID == 0 || validateChatPersona(db, f.member.ID, p.ID) != nil || validateChatPersona(db, f.outsider.ID, p.ID) == nil {
		t.Fatal("wrong persona ownership")
	}
	conv := database.ChatConversation{UserID: f.member.ID, PersonaRevisionID: &p.ID}
	if err := db.Create(&conv).Error; err != nil {
		t.Fatal(err)
	}
	resourceRequest(t, f, f.outsider, "PATCH", "personas/1", `{"name":"two"}`, 404)
	resourceRequest(t, f, f.member, "PATCH", "personas/1", `{"prompt":"新"}`, 200)
	resourceRequest(t, f, f.member, "POST", "personas", `{"name":"two"}`, 200)
	if validateChatPersona(db, f.member.ID, p.ID) == nil {
		t.Fatal("obsolete revision selectable")
	}
	resourceRequest(t, f, f.member, "DELETE", "personas/1", "", 200)
	system, tools, err := f.app.chatResources(t.Context(), conv)
	if err != nil || !strings.HasPrefix(system, "旧") || !strings.Contains(system, "memo") || len(tools) != 0 {
		t.Fatalf("resources %q %v %v", system, tools, err)
	}
	resourceRequest(t, f, f.member, "PATCH", "skills/1", `{"enabled":false}`, 200)
	system, _, err = f.app.chatResources(t.Context(), conv)
	if err != nil || system != "旧" {
		t.Fatalf("disabled skill: %s %v", system, err)
	}
	if n, err := chatResourceBytes(db, f.member.ID); err != nil || n <= int64(len("参考旧hello")) {
		t.Fatalf("bytes %d %v", n, err)
	}
}

func TestChatResourceSkillContext(t *testing.T) {
	f := chatResourceFixture(t)
	large := strings.Repeat("a", 65520)
	for i := 1; i <= 2; i++ {
		body := fmt.Sprintf(`{"name":"skill%d","files":{"SKILL.md":"%s"}}`, i, large)
		resourceRequest(t, f, f.member, "POST", "skills", body, 200)
	}
	persona := `{"name":"combo","skill_ids":[1,2]}`
	resourceRequest(t, f, f.member, "POST", "personas", persona, 400)
	resourceRequest(t, f, f.member, "PATCH", "skills/2", `{"files":{"SKILL.md":"short"}}`, 200)
	resourceRequest(t, f, f.member, "POST", "personas", persona, 200)
	resourceRequest(t, f, f.member, "PATCH", "skills/2", `{"files":{"SKILL.md":"`+large+`"}}`, 400)
	if out := resourceRequest(t, f, f.member, "GET", "skills", "", 200); !strings.Contains(out, `"SKILL.md":"short"`) {
		t.Fatal("oversized update was not rolled back")
	}
}

func TestChatResourceSkillLimits(t *testing.T) {
	for _, file := range []string{"../outside.txt", "references/../x.md", "references/script.js", "references/a\\b.md", "/root.md"} {
		if _, err := skillSize(map[string]string{"SKILL.md": "body", file: "data"}); err == nil {
			t.Errorf("accepted %s", file)
		}
	}
	for _, body := range []string{"", "\x00", "#!/bin/sh", strings.Repeat("a", 65536)} {
		if _, err := skillSize(map[string]string{"SKILL.md": body}); err == nil {
			t.Errorf("accepted invalid data, length %d", len(body))
		}
	}
}

func TestChatCatalogAudit(t *testing.T) {
	f := chatResourceFixture(t)
	service := `{"name":"private-name","url":"https://tools.example.com/private-path","enabled":true,"transport":"http"}`
	resourceRequest(t, f, f.member, "POST", "mcp/catalog", service, 403)
	resourceRequest(t, f, f.owner, "POST", "mcp/catalog", service, 200)
	resourceRequest(t, f, f.member, "PUT", "mcp/1", `{"credential":"private-token"}`, 200)
	resourceRequest(t, f, f.owner, "PATCH", "mcp/catalog/1", `{"enabled":false}`, 200)
	resourceRequest(t, f, f.owner, "DELETE", "mcp/catalog/1", "", 200)
	var logs []database.AuditLog
	if err := f.app.GDB.Select("action, scope, actor_sub, target_type, target_id, detail, sensitive_ciphertext").Order("id").Find(&logs).Error; err != nil {
		t.Fatal(err)
	}
	if len(logs) != 3 {
		t.Fatalf("catalog events: %d", len(logs))
	}
	for i, action := range []string{"create", "update", "delete"} {
		entry := logs[i]
		if entry.Action != "chat.mcp.catalog."+action || entry.Scope != "admin" || entry.ActorSub == nil || *entry.ActorSub != f.owner.Sub ||
			entry.TargetType == nil || *entry.TargetType != "chat_mcp_service" || entry.TargetID == nil || *entry.TargetID != "1" ||
			string(entry.Detail) != `{"via":"chat"}` || entry.SensitiveCiphertext != nil {
			t.Fatalf("unexpected audit metadata for %s", action)
		}
	}
}

func TestChatResourceCatalog(t *testing.T) {
	f := chatResourceFixture(t)
	db := f.app.GDB
	var group database.RoleGroupMembership
	if err := db.Where("user_id = ?", f.member.ID).First(&group).Error; err != nil {
		t.Fatal(err)
	}
	service := fmt.Sprintf(`{"name":"demo","url":"https://tools.example.com/mcp","enabled":true,"transport":"http","group_ids":[%d]}`, group.RoleGroupID)
	resourceRequest(t, f, f.member, "POST", "mcp/catalog", service, 403)
	resourceRequest(t, f, f.owner, "POST", "mcp/catalog", service, 200)
	resourceRequest(t, f, f.outsider, "PUT", "mcp/1", `{"credential":"sample"}`, 404)
	resourceRequest(t, f, f.member, "PUT", "mcp/1", `{"credential":"sample"}`, 200)
	out := resourceRequest(t, f, f.member, "GET", "mcp", "", 200)
	if strings.Contains(out, "sample") || !strings.Contains(out, `"configured":true`) {
		t.Fatal(out)
	}
	var cred database.ChatMCPCredential
	if err := db.First(&cred).Error; err != nil || cred.Ciphertext == "sample" {
		t.Fatal("credential storage", err)
	}
	row, err := allowedChatMCP(db, f.member.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	if token, err := f.app.mcpCredential(t.Context(), f.member.ID, row); err != nil || token != "sample" {
		t.Fatal("credential lookup", err)
	}
	if err := db.Where("user_id = ?", f.member.ID).Delete(&database.RoleGroupMembership{}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := f.app.mcpCredential(t.Context(), f.member.ID, row); err == nil {
		t.Fatal("removed member still allowed")
	}
	for _, tc := range []struct {
		patch   string
		allowed bool
	}{{`{"group_ids":null}`, true}, {`{"group_ids":[]}`, false}, {`{"group_ids":null,"enabled":false}`, false}} {
		resourceRequest(t, f, f.owner, "PATCH", "mcp/catalog/1", tc.patch, 200)
		_, err := allowedChatMCP(db, f.member.ID, 1)
		if (err == nil) != tc.allowed {
			t.Fatal(tc.patch, err)
		}
	}
	resourceRequest(t, f, f.owner, "PATCH", "mcp/catalog/1", `{"enabled":true,"url":"https://other.example.com/mcp"}`, 200)
	if token, err := f.app.mcpCredential(t.Context(), f.member.ID, row); err == nil || token != "" {
		t.Fatal("old endpoint still usable")
	}
}

func TestChatResourceMCP(t *testing.T) {
	for _, transport := range []string{"http", "sse"} {
		t.Run(transport, func(t *testing.T) {
			server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1"}, nil)
			server.AddTool(&mcp.Tool{Name: "echo", InputSchema: map[string]any{"type": "object"}}, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
				text := string(req.Params.Arguments)
				if strings.Contains(text, "large") {
					text = strings.Repeat("x", 33000)
				}
				return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}}, nil
			})
			get := func(*http.Request) *mcp.Server { return server }
			var handler http.Handler = mcp.NewStreamableHTTPHandler(get, nil)
			if transport == "sse" {
				handler = mcp.NewSSEHandler(get, nil)
			}
			ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer sample" {
					t.Error("missing credential")
				}
				handler.ServeHTTP(w, r)
			}))
			defer ts.Close()
			service := database.ChatMCPService{ID: 1, URL: ts.URL, Transport: transport}
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			err := visitChatMCP(ctx, service, ts.Client().Transport, func(context.Context) (string, error) { return "sample", nil }, func(session *mcp.ClientSession) error {
				name := chatMCPPrefix(service) + "echo"
				output, err := runRemoteChatTool(ctx, session, service, name, `{"value":"hello"}`)
				if err != nil || !strings.Contains(output, "hello") {
					return fmt.Errorf("bad output %q %v", output, err)
				}
				if _, err := runRemoteChatTool(ctx, session, service, name, `{"large":true}`); err == nil {
					return fmt.Errorf("oversized result accepted")
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestChatResourceMCPBoundaries(t *testing.T) {
	for _, endpoint := range []string{"http://example.com", "https://127.0.0.1", "https://[::1]", "https://10.0.0.1", "https://user@example.com", "https://example.com/?token=demo"} {
		if validChatEndpoint(endpoint) {
			t.Errorf("accepted %s", endpoint)
		}
	}
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "https://example.invalid", 307) }))
	defer ts.Close()
	service := database.ChatMCPService{URL: ts.URL, Transport: "http"}
	for _, duration := range []time.Duration{time.Second, 0, -1} {
		ctx, cancel := context.WithTimeout(t.Context(), duration)
		if duration < 0 {
			cancel()
		}
		err := visitChatMCP(ctx, service, ts.Client().Transport, func(context.Context) (string, error) { return "", nil }, func(*mcp.ClientSession) error { return nil })
		cancel()
		if err == nil {
			t.Fatal("unexpected connection")
		}
	}
}
