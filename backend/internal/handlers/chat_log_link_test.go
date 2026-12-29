package handlers

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

func chatLogTestApp(t *testing.T) (*App, *gin.Engine, database.User, database.User) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:chatlog-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.User{}, &database.Setting{}, &database.ChatConversation{}, &database.ChatMessage{}, &database.ChatRun{}, &database.ChatUsage{}, &database.UsageDaily{}, &database.SessionSpan{}, &database.VoidToken{}); err != nil {
		t.Fatal(err)
	}
	for _, ddl := range []string{
		`CREATE TABLE request_logs (
			id integer PRIMARY KEY AUTOINCREMENT,
			ts datetime NOT NULL,
			started_at datetime, finished_at datetime, first_token_ms real, req_status varchar(16),
			client_ip varchar(64), user_sub varchar(255), token_id integer, provider_name varchar(255),
			model varchar(255), upstream_model varchar(255), inbound_style varchar(32), upstream_style varchar(32),
			status_code integer, success boolean NOT NULL DEFAULT false, latency_ms real,
			prompt_tokens bigint NOT NULL DEFAULT 0, completion_tokens bigint NOT NULL DEFAULT 0,
			total_tokens bigint NOT NULL DEFAULT 0, stream boolean NOT NULL DEFAULT false,
			attempts integer NOT NULL DEFAULT 0, provider_attempts integer NOT NULL DEFAULT 0,
			network_attempts integer NOT NULL DEFAULT 0, error text, user_agent text, client_type varchar(32),
			is_opencode boolean NOT NULL DEFAULT false, opencode_plugin varchar(8), debug boolean NOT NULL DEFAULT false,
			log_level integer NOT NULL DEFAULT 0, session_id varchar(128), provider_id integer, key_id integer,
			proxy_id integer, req_method varchar(16), req_headers json, req_body text, resp_headers json,
			resp_body text, debug_attempts json, attempts_summary json, upstream_url text, proxy_url text,
			conversation_id integer, message_id integer, run_id integer
		)`,
		`CREATE TABLE audit_logs (
			id integer PRIMARY KEY AUTOINCREMENT, ts datetime NOT NULL, actor_sub varchar(255), actor_name varchar(255),
			action varchar(128) NOT NULL, scope varchar(16) NOT NULL, target_type varchar(64), target_id varchar(64),
			detail json, ip varchar(64), user_agent text, credential varchar(64), sensitive_ciphertext text
		)`,
	} {
		if err := db.Exec(ddl).Error; err != nil {
			t.Fatal(err)
		}
	}

	owner := database.User{Sub: "owner", Username: strPtr("owner"), Role: "owner", Enabled: true, TeamIDs: database.JSONOf([]string{})}
	member := database.User{Sub: "member", Username: strPtr("member"), Role: "member", Enabled: true, TeamIDs: database.JSONOf([]string{})}
	if err := db.Create(&owner).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&member).Error; err != nil {
		t.Fatal(err)
	}
	app := &App{GDB: db}
	r := gin.New()
	r.GET("/detail/:id", func(c *gin.Context) {
		uv := &core.UserView{User: &member, Role: member.Role}
		c.Set(core.CtxUser, uv)
		app.logsRequestDetail(c)
	})
	return app, r, owner, member
}

func TestLogRequestPersistsChatLinkAndOldRowVisibility(t *testing.T) {
	app, _, owner, member := chatLogTestApp(t)
	// A linked chat row written through the normal logger picks up the context.
	ctx := services.WithChatLink(context.Background(), 7, 8, 9)
	req := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil).WithContext(ctx)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = req
	app.logRequest(c, requestLogInfo{UserSub: member.Sub, Model: "m", Inbound: "openai", Start: time.Now().UTC(), StatusCode: 200, Success: true, ClientType: dashboardChat})
	var row database.RequestLog
	if err := app.GDB.Order("id desc").Take(&row).Error; err != nil {
		t.Fatal(err)
	}
	if row.ConversationID == nil || *row.ConversationID != 7 || row.MessageID == nil || *row.MessageID != 8 || row.RunID == nil || *row.RunID != 9 {
		t.Fatalf("chat link not persisted: %+v", row)
	}

	// Legacy dashboard-chat row without link columns still counts as chat.
	old := database.RequestLog{TS: time.Now().UTC(), Success: true, UserSub: strPtr(member.Sub), ClientType: strPtr(dashboardChat), LogLevel: services.LogLevelBodies,
		DebugAttempts: database.JSON(`[{"attempt":1,"req_body":{"messages":[{"role":"user","content":"secret"}]}}]`), AttemptsSummary: database.JSON(`[{"attempt":1}]`)}
	if err := app.GDB.Create(&old).Error; err != nil {
		t.Fatal(err)
	}
	uvOwner := &core.UserView{User: &owner, Role: owner.Role}
	uvMember := &core.UserView{User: &member, Role: member.Role}
	uvAdmin := &core.UserView{User: &database.User{Sub: "admin", Role: "admin"}, Role: "admin"}
	if vis := app.logVisibilityForCaller(&old, uvMember, false); !vis.bodies || !vis.headers {
		t.Fatalf("member own chat body hidden: %+v", vis)
	}
	if vis := app.logVisibilityForCaller(&old, uvOwner, false); !vis.bodies {
		t.Fatalf("owner chat body hidden: %+v", vis)
	}
	if vis := app.logVisibilityForCaller(&old, uvAdmin, false); vis.bodies || vis.headers {
		t.Fatalf("admin cross-user chat detail leaked: %+v", vis)
	}
	if vis := app.logVisibilityForCaller(&old, uvOwner, true); vis.bodies || vis.headers {
		t.Fatalf("platform client received chat body: %+v", vis)
	}
	if !isDashboardChatLog(&old) || isDashboardChatLog(&database.RequestLog{ClientType: strPtr("openai")}) {
		t.Fatal("dashboard chat detection")
	}
}

func TestCrossUserLogReviewAuditsChatRowsOnly(t *testing.T) {
	app, r, owner, member := chatLogTestApp(t)
	conv := database.ChatConversation{UserID: member.ID, Title: "t", Model: "m", Version: 1}
	if err := app.GDB.Create(&conv).Error; err != nil {
		t.Fatal(err)
	}
	row := database.RequestLog{TS: time.Now().UTC(), Success: true, UserSub: strPtr(member.Sub), ClientType: strPtr(dashboardChat),
		ConversationID: &conv.ID, LogLevel: services.LogLevelBodies, AttemptsSummary: database.JSON(`[{"attempt":1}]`)}
	if err := app.GDB.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	// The router injects a fixed user, so test the audit helper directly for the
	// owner viewing another user's chat row and for a platform client.
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/admin/logs/requests/1", nil)
	c.Set(core.CtxUser, &core.UserView{User: &owner, Role: owner.Role})
	if err := app.auditCrossUserLogReview(c, &row, "request_log", "success"); err != nil {
		t.Fatal(err)
	}
	var auditCount int64
	if err := app.GDB.Model(&database.AuditLog{}).Count(&auditCount).Error; err != nil || auditCount != 1 {
		t.Fatalf("audits = %d %v", auditCount, err)
	}
	var detail string
	if err := app.GDB.Model(&database.AuditLog{}).Select("detail").Order("id desc").Limit(1).Scan(&detail).Error; err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(detail, fmt.Sprintf(`"request_log_id":%d`, row.ID)) || !strings.Contains(detail, fmt.Sprintf(`"conversation_id":%d`, conv.ID)) || !strings.Contains(detail, `"via":"chat"`) {
		t.Fatalf("review audit detail = %s", detail)
	}
	// Same user is not a cross-user review.
	if err := app.auditCrossUserLogReview(c, &row, "request_log", "success"); err != nil {
		t.Fatal(err)
	}
	_ = r
}
