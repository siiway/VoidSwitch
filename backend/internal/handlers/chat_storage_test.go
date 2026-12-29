package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func TestChatStoragePolicy(t *testing.T) {
	a, b := 2000, 1000
	x, y := int64(100<<20), int64(500<<20)
	on, off := true, false
	p := database.ChatPolicy{MaxConversations: &a, MaxBytes: &x, AutoCleanup: &on}
	q := database.ChatPolicy{MaxConversations: &b, MaxBytes: &y, AutoCleanup: &off}
	for _, policies := range [][]database.ChatPolicy{{p, q}, {q, p}} {
		l := resolveChatLimits(policies)
		if l.MaxBytes != y || l.MaxConversations != a || l.AutoCleanup {
			t.Fatalf("group limits: %+v", l)
		}
		l = resolveChatLimits(append(policies, database.ChatPolicy{UserID: &a, MaxBytes: &x, AutoCleanup: &on}))
		if l.MaxBytes != x || l.MaxConversations != a || !l.AutoCleanup || l.Sources["max_bytes"] != "user" {
			t.Fatalf("user limits: %+v", l)
		}
	}
	for _, v := range []any{nil, true, "2", float64(0), -1.0, 1.5, float64(chatBytesLimit + 1)} {
		if validChatSettings(map[string]any{"chat_max_bytes": v}) {
			t.Fatalf("accepted %v", v)
		}
	}
	if validChatSettings(map[string]any{"chat_auto_cleanup": 1.0}) || !validChatSettings(map[string]any{"chat_max_conversations": 1.0, "chat_max_bytes": float64(chatBytesLimit), "chat_auto_cleanup": true}) {
		t.Fatal("settings validation")
	}
	for n := 199; n <= 201; n++ {
		title := strings.Repeat("汉", n)
		if validConversationText(&title, 200) != (n <= 200) {
			t.Fatalf("title length %d", n)
		}
	}
}

func TestChatStoragePostgres(t *testing.T) {
	dsn := os.Getenv("VOIDSWITCH_TEST_STORAGE_URL")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	db, err := database.Open(dsn, false)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err = db.Migrate(context.Background())
	must(err)
	res, err := db.Migrate(context.Background())
	must(err)
	if res.Applied != 0 {
		t.Fatal(res)
	}
	g := db.Gorm
	u := database.User{Sub: fmt.Sprintf("storage-test-%d", time.Now().UnixNano()), Role: "member", Enabled: true, TeamIDs: database.JSONOf([]string{})}
	must(g.Create(&u).Error)
	app := &App{GDB: g}
	router := gin.New()
	uv := &core.UserView{User: &u, Role: u.Role}
	app.registerChatStorage(router.Group("/chat", func(c *gin.Context) { c.Set(core.CtxUser, uv) }))
	req := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/chat/"+path, strings.NewReader(body))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	path := fmt.Sprintf("policies/users/%d", u.ID)
	req("PUT", path, "{}", 403)
	uv.Role = "admin"
	owner := database.User{Sub: u.Sub + "-owner", Role: "owner", Enabled: true, TeamIDs: database.JSONOf([]string{})}
	must(g.Create(&owner).Error)
	req("PUT", fmt.Sprintf("policies/users/%d", owner.ID), `{"max_bytes":1,"auto_cleanup":true}`, 403)
	builtin := database.RoleGroup{Name: u.Sub + "-builtin", Builtin: true}
	must(g.Create(&builtin).Error)
	req("PUT", fmt.Sprintf("policies/groups/%d", builtin.ID), `{"max_bytes":1}`, 403)
	req("PUT", path, `{"max_bytes":0}`, 422)
	req("PUT", path, `{"max_bytes":8,"max_conversations":2}`, 200)
	uv.Role = u.Role
	insert := func(title string) (int, error) {
		conv := database.ChatConversation{Version: 1, UserID: u.ID, Title: title, Model: "m", LastActivityAt: time.Now()}
		err := app.writeChatStorage(u.ID, &conv.ID, func(tx *gorm.DB) error { return tx.Create(&conv).Error })
		return conv.ID, err
	}
	first, err := insert("一")
	must(err)
	results := make(chan error, 2)
	for range 2 {
		go func() { _, err := insert("二"); results <- err }()
	}
	a, b := <-results, <-results
	if !(a == nil && errors.Is(b, errChatQuota) || b == nil && errors.Is(a, errChatQuota)) {
		t.Fatalf("concurrent insert: %v %v", a, b)
	}
	report, err := chatReport(g, u.ID)
	must(err)
	if report.UsedBytes != 8 || report.Conversations != 2 {
		t.Fatal(report)
	}
	firstPath := fmt.Sprintf("conversations/%d", first)
	req("PATCH", firstPath, `{"version":1,"archived":true}`, 200)
	req("PATCH", firstPath, `{"version":1,"archived":false}`, 409)
	if body := req("GET", "conversations?archived=true", "", 200); !strings.Contains(body, `"total":1`) {
		t.Fatal(body)
	}
	req("PATCH", firstPath, `{"version":2,"archived":false}`, 200)
	uv.Role = "admin"
	req("PUT", path, `{"max_bytes":8,"max_conversations":2,"auto_cleanup":true}`, 200)
	uv.Role = u.Role
	run := database.ChatRun{ConversationID: first, UserID: u.ID, State: "waiting", ClientKey: "k", Model: "m", LeaseUntil: time.Now(), ReservedBytes: 1}
	if err := app.chatWrite(u.ID, first, func(tx *gorm.DB) error { return tx.Create(&run).Error }); !errors.Is(err, errChatQuota) {
		t.Fatalf("reservation: %v", err)
	}
	if _, err := insert("too-large"); !errors.Is(err, errChatQuota) {
		t.Fatalf("oversize: %v", err)
	}
	report, err = chatReport(g, u.ID)
	must(err)
	if report.Conversations != 2 || report.ReservedBytes != 0 {
		t.Fatal(report)
	}
	run.ID = 0
	run.ReservedBytes = 0
	must(app.chatWrite(u.ID, first, func(tx *gorm.DB) error { return tx.Create(&run).Error }))
	req("DELETE", firstPath+"?version=3", "", 409)
	_, err = insert("三")
	must(err)
	req("GET", firstPath, "", 200)
	other := run
	other.ID = 0
	other.ClientKey = "other"
	if g.Create(&other).Error == nil {
		t.Fatal("duplicate active run")
	}
	must(g.Model(&run).Update("state", "completed").Error)
	msgs := make([]database.ChatMessage, 6)
	for i := range msgs {
		msgs[i] = database.ChatMessage{ConversationID: first, RunID: run.ID, Seq: i + 1, Role: "assistant", State: "completed"}
	}
	must(g.Create(&msgs).Error)
	anchor := fmt.Sprintf("/messages?limit=1&message_id=%d", msgs[4].ID)
	if out := req("GET", firstPath+anchor, "", 200); !strings.Contains(out, `"seq":5`) || !strings.Contains(out, `"total":6`) {
		t.Fatal(out)
	}
	uv.Role = "owner"
	uv.User = &database.User{ID: u.ID + 1, Sub: "reviewer"}
	req("GET", firstPath+anchor+fmt.Sprintf("&user_id=%d", u.ID), "", 200)
	var audit database.AuditLog
	must(g.Where("action = ? AND actor_sub = ?", "chat.review", "reviewer").Last(&audit).Error)
	uv.User = &u
	uv.Role = u.Role
	req("DELETE", firstPath+"?version=3", "", 200)
	req("GET", firstPath, "", 404)
	uv.Role = "admin"
	if out := req("PUT", path, `{"max_bytes":null}`, 200); !strings.Contains(out, `"max_bytes":"site"`) {
		t.Fatal(out)
	}
	group := database.RoleGroup{Name: u.Sub}
	must(g.Create(&group).Error)
	link := database.RoleGroupMembership{UserID: u.ID, RoleGroupID: group.ID, Source: "manual"}
	must(g.Create(&link).Error)
	req("PUT", fmt.Sprintf("policies/groups/%d", group.ID), `{"max_bytes":1,"auto_cleanup":true}`, 200)
	var policy struct{ Inherited, Usage chatLimits }
	must(json.Unmarshal([]byte(req("PUT", path, `{"max_bytes":104857600,"auto_cleanup":false}`, 200)), &policy))
	if policy.Inherited.MaxBytes != 1 || !policy.Inherited.AutoCleanup || policy.Usage.MaxBytes != 104857600 || policy.Usage.AutoCleanup {
		t.Fatal(policy)
	}
	req("PUT", path, `{}`, 200)
	report, err = chatReport(g, u.ID)
	must(err)
	if report.MaxBytes != 1 || report.CleanupCandidates != 1 || report.Conversations != 1 || !report.AutoCleanup {
		t.Fatal(report)
	}
	must(g.Delete(&link).Error)
	report, err = chatReport(g, u.ID)
	must(err)
	if report.Sources["max_bytes"] != "site" || report.Conversations != 1 {
		t.Fatal(report)
	}
	second, err := insert("四")
	must(err)
	keep, err := insert("五")
	must(err)
	revision := database.ChatPersonaRevision{UserID: u.ID, PersonaID: 1, Name: "old", Prompt: "test", Bytes: 11, SkillIDs: []int{}, MCPIDs: []int{}}
	must(g.Create(&revision).Error)
	must(g.Model(&database.ChatConversation{}).Where("user_id = ? AND id <= ?", u.ID, second).Update("persona_revision_id", revision.ID).Error)
	req("PUT", path, `{"max_bytes":8,"auto_cleanup":true}`, 200)
	report, err = chatReport(g, u.ID)
	must(err)
	if report.CleanupCandidates != 2 || report.UsedBytes != 23 {
		t.Fatal(report)
	}
	_, projected, err := planChatCleanup(g, report.ChatUsage, report.chatLimits, second)
	must(err)
	if projected.UsedBytes != 15 {
		t.Fatal(projected)
	}
	_, err = insert("六")
	must(err)
	req("GET", fmt.Sprintf("conversations/%d", keep), "", 200)
	var saved database.ChatUsage
	must(g.Take(&saved, u.ID).Error)
	if saved.UsedBytes != 8 || saved.Conversations != 2 {
		t.Fatal(saved)
	}
	for _, size := range []int64{2, 4} {
		bad := database.ChatMessage{ConversationID: keep, Seq: 1, Role: "user", Content: "汉", State: "completed", Bytes: size}
		if err := g.Create(&bad).Error; err == nil {
			t.Fatalf("mismatched message bytes accepted: %d", size)
		}
	}
	var count int64
	must(g.Model(&database.ChatMessage{}).Where("conversation_id = ?", keep).Count(&count).Error)
	if count != 0 {
		t.Fatal(count)
	}
}
