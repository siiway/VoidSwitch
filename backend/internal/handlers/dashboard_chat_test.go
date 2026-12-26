package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

const (
	dashboardChatFrontendOrigin = "https://app.example.test"
	dashboardChatCorsOrigin     = "https://cors.example.test"
	dashboardChatBaseOrigin     = "https://api.example.test"
	dashboardChatSecret         = "dashboard-chat-test-secret"
)

type dashboardChatFixture struct {
	app      *App
	router   *gin.Engine
	owner    database.User
	member   database.User
	outsider database.User
	tokenID  int
}

func newDashboardChatFixture(t *testing.T) *dashboardChatFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := logTestDB(t)
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(
		&database.User{}, &database.Provider{}, &database.ExposedModel{},
		&database.Route{}, &database.RouteUpstream{}, &database.ApiKey{},
		&database.ModelsDevCache{}, &database.ModelCategory{}, &database.RoleGroup{},
		&database.RoleGroupMembership{}, &database.RoleGroupAdminship{}, &database.Setting{},
	); err != nil {
		t.Fatalf("migrate dashboard chat tables: %v", err)
	}
	app := &App{
		GDB: db,
		Cfg: &config.Settings{
			Environment: "production",
			Server: config.ServerSettings{
				SecretKey:         dashboardChatSecret,
				BaseURL:           dashboardChatBaseOrigin,
				FrontendURL:       dashboardChatFrontendOrigin,
				CorsOrigins:       []string{dashboardChatCorsOrigin},
				SessionTTLMinutes: 60,
			},
		},
	}
	group := database.RoleGroup{Name: "dashboard-chat-group", Slug: strPtr("dashboard-chat-group")}
	if err := db.Create(&group).Error; err != nil {
		t.Fatalf("seed role group: %v", err)
	}
	owner := database.User{Sub: "dashboard-owner", Role: string(constants.RoleOwner), Enabled: true, TeamIDs: database.JSONOf([]string{})}
	member := database.User{Sub: "dashboard-member", Role: string(constants.RoleMember), Enabled: true, TeamIDs: database.JSONOf([]string{})}
	outsider := database.User{Sub: "dashboard-outsider", Role: string(constants.RoleMember), Enabled: true, TeamIDs: database.JSONOf([]string{})}
	for _, user := range []*database.User{&owner, &member, &outsider} {
		if err := db.Create(user).Error; err != nil {
			t.Fatalf("seed user %s: %v", user.Sub, err)
		}
	}
	if err := db.Create(&database.RoleGroupMembership{UserID: member.ID, RoleGroupID: group.ID, Source: "manual"}).Error; err != nil {
		t.Fatalf("seed membership: %v", err)
	}
	provider := createTestProvider(t, app, "dash-chat")
	seedRouteWithUpstreams(t, db, "open-model", provider.ID)
	seedRouteWithUpstreams(t, db, "closed-model", provider.ID)
	if err := db.Model(&database.ExposedModel{}).Where("model_id = ?", "open-model").
		Update("allowed_role_group_ids", database.JSONOf([]int{group.ID})).Error; err != nil {
		t.Fatalf("restrict open model: %v", err)
	}
	token := database.VoidToken{
		UserID: member.ID, Name: "dashboard-chat-member-key", TokenHash: core.HashToken("test-dashboard-chat-token"),
		TokenPrefix: "vs-test", Enabled: true, AllowedModels: database.JSONOf([]string{}),
	}
	if err := db.Create(&token).Error; err != nil {
		t.Fatalf("seed void token: %v", err)
	}
	r := gin.New()
	api := r.Group("/api")
	api.Use(core.SessionAuth(app.GDB, app.Cfg))
	RegisterMeRoutes(api, app)
	return &dashboardChatFixture{app: app, router: r, owner: owner, member: member, outsider: outsider, tokenID: token.ID}
}

func (f *dashboardChatFixture) session(t *testing.T, user database.User) string {
	t.Helper()
	token, _, err := core.MintSession(f.app.Cfg, &user, 60)
	if err != nil {
		t.Fatalf("mint session: %v", err)
	}
	return token
}

func (f *dashboardChatFixture) browserRequest(t *testing.T, method, path, body string, user database.User) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+f.session(t, user))
	req.Header.Set("Origin", dashboardChatFrontendOrigin)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	req.Header.Set("Sec-Fetch-Mode", "cors")
	req.Header.Set("Sec-Fetch-Dest", "empty")
	return req
}

func (f *dashboardChatFixture) serve(req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	return w
}

func dashboardChatModelIDs(t *testing.T, w *httptest.ResponseRecorder) map[string]bool {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("models answered %d: %s", w.Code, w.Body.String())
	}
	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode models: %v", err)
	}
	ids := make(map[string]bool, len(payload.Data))
	for _, item := range payload.Data {
		ids[item.ID] = true
	}
	return ids
}

func stubDashboardChatDispatcher(t *testing.T, observe func(*services.DispatchRequest)) *int {
	t.Helper()
	calls := 0
	original := newGatewayDispatcher
	newGatewayDispatcher = func(req *services.DispatchRequest) gatewayDispatcher {
		calls++
		if observe != nil {
			observe(req)
		}
		return stubDispatcher{res: &services.DispatchResult{
			StatusCode: http.StatusOK,
			Body:       []byte(`{"id":"chatcmpl-dashboard-test"}`),
			Usage:      services.Usage{PromptTokens: 12, CompletionTokens: 8, TotalTokens: 20},
		}}
	}
	t.Cleanup(func() { newGatewayDispatcher = original })
	return &calls
}

func TestDashboardChatRequiresBrowserSession(t *testing.T) {
	f := newDashboardChatFixture(t)
	memberSession := f.session(t, f.member)
	setBrowser := func(req *http.Request) {
		req.Header.Set("Authorization", "Bearer "+memberSession)
		req.Header.Set("Origin", dashboardChatFrontendOrigin)
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		req.Header.Set("Sec-Fetch-Mode", "cors")
		req.Header.Set("Sec-Fetch-Dest", "empty")
	}
	chatBody := `{"model":"open-model","messages":[{"role":"user","content":"hi"}]}`
	cases := []struct {
		name   string
		method string
		path   string
		body   string
		setup  func(*http.Request)
		want   int
	}{
		{
			name: "models without browser headers", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) { req.Header.Set("Authorization", "Bearer "+memberSession) },
			want:  http.StatusForbidden,
		},
		{
			name: "completions without browser headers", method: http.MethodPost, path: "/api/me/chat/completions",
			body:  chatBody,
			setup: func(req *http.Request) { req.Header.Set("Authorization", "Bearer "+memberSession) },
			want:  http.StatusForbidden,
		},
		{
			name: "untrusted origin", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) { setBrowser(req); req.Header.Set("Origin", "https://evil.example") },
			want:  http.StatusForbidden,
		},
		{
			name: "null origin", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) {
				setBrowser(req)
				req.Header.Set("Origin", "null")
				req.Header.Set("Sec-Fetch-Site", "same-origin")
			},
			want: http.StatusForbidden,
		},
		{
			name: "navigation destination", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) { setBrowser(req); req.Header.Set("Sec-Fetch-Dest", "document") },
			want:  http.StatusForbidden,
		},
		{
			name: "navigation mode", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) { setBrowser(req); req.Header.Set("Sec-Fetch-Mode", "navigate") },
			want:  http.StatusForbidden,
		},
		{
			name: "cookie session without bearer", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) {
				setBrowser(req)
				req.Header.Del("Authorization")
				req.AddCookie(&http.Cookie{Name: "vs_session", Value: memberSession})
			},
			want: http.StatusForbidden,
		},
		{
			name: "invalid session", method: http.MethodGet, path: "/api/me/chat/models",
			setup: func(req *http.Request) { setBrowser(req); req.Header.Set("Authorization", "Bearer invalid-session") },
			want:  http.StatusUnauthorized,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			tc.setup(req)
			w := f.serve(req)
			if w.Code != tc.want {
				t.Fatalf("status = %d, want %d: %s", w.Code, tc.want, w.Body.String())
			}
			if tc.want == http.StatusForbidden && !strings.Contains(w.Body.String(), "Dashboard browser session required.") {
				t.Fatalf("missing browser-session error: %s", w.Body.String())
			}
		})
	}
}

func TestDashboardChatAcceptsTrustedBrowserOrigins(t *testing.T) {
	f := newDashboardChatFixture(t)
	memberSession := f.session(t, f.member)
	cases := []struct {
		name  string
		setup func(*http.Request)
	}{
		{
			name: "frontend URL",
			setup: func(req *http.Request) {
				req.Header.Set("Authorization", "Bearer "+memberSession)
				req.Header.Set("Origin", dashboardChatFrontendOrigin)
				req.Header.Set("Sec-Fetch-Site", "cross-site")
				req.Header.Set("Sec-Fetch-Mode", "cors")
				req.Header.Set("Sec-Fetch-Dest", "empty")
			},
		},
		{
			name: "CORS origin",
			setup: func(req *http.Request) {
				req.Header.Set("Authorization", "Bearer "+memberSession)
				req.Header.Set("Origin", dashboardChatCorsOrigin)
				req.Header.Set("Sec-Fetch-Site", "cross-site")
				req.Header.Set("Sec-Fetch-Mode", "cors")
				req.Header.Set("Sec-Fetch-Dest", "empty")
			},
		},
		{
			name: "base URL origin",
			setup: func(req *http.Request) {
				req.Header.Set("Authorization", "Bearer "+memberSession)
				req.Header.Set("Origin", dashboardChatBaseOrigin)
				req.Header.Set("Sec-Fetch-Site", "cross-site")
				req.Header.Set("Sec-Fetch-Mode", "cors")
				req.Header.Set("Sec-Fetch-Dest", "empty")
			},
		},
		{
			name: "same-origin without Origin",
			setup: func(req *http.Request) {
				req.Header.Set("Authorization", "Bearer "+memberSession)
				req.Header.Set("Sec-Fetch-Site", "same-origin")
				req.Header.Set("Sec-Fetch-Mode", "cors")
				req.Header.Set("Sec-Fetch-Dest", "empty")
			},
		},
		{
			name: "same-origin request host",
			setup: func(req *http.Request) {
				req.Host = "dash.example.test"
				req.Header.Set("Authorization", "Bearer "+memberSession)
				req.Header.Set("Origin", "https://dash.example.test")
				req.Header.Set("Sec-Fetch-Site", "same-origin")
				req.Header.Set("Sec-Fetch-Mode", "cors")
				req.Header.Set("Sec-Fetch-Dest", "empty")
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/me/chat/models", nil)
			tc.setup(req)
			ids := dashboardChatModelIDs(t, f.serve(req))
			if !ids["open-model"] || ids["closed-model"] {
				t.Fatalf("member models = %v, want only open-model", ids)
			}
		})
	}
}

func TestDashboardChatRespectsRoleGroups(t *testing.T) {
	f := newDashboardChatFixture(t)
	calls := stubDashboardChatDispatcher(t, nil)

	memberModels := dashboardChatModelIDs(t, f.serve(f.browserRequest(t, http.MethodGet, "/api/me/chat/models", "", f.member)))
	if !memberModels["open-model"] || memberModels["closed-model"] {
		t.Fatalf("member models = %v, want only open-model", memberModels)
	}
	outsiderModels := dashboardChatModelIDs(t, f.serve(f.browserRequest(t, http.MethodGet, "/api/me/chat/models", "", f.outsider)))
	if len(outsiderModels) != 0 {
		t.Fatalf("outsider models = %v, want none", outsiderModels)
	}
	ownerModels := dashboardChatModelIDs(t, f.serve(f.browserRequest(t, http.MethodGet, "/api/me/chat/models", "", f.owner)))
	if !ownerModels["open-model"] || !ownerModels["closed-model"] {
		t.Fatalf("owner models = %v, want both models", ownerModels)
	}

	deniedBody := `{"model":"closed-model","messages":[{"role":"user","content":"hi"}]}`
	w := f.serve(f.browserRequest(t, http.MethodPost, "/api/me/chat/completions", deniedBody, f.member))
	if w.Code != http.StatusForbidden {
		t.Fatalf("member calling closed-model answered %d: %s", w.Code, w.Body.String())
	}
	w = f.serve(f.browserRequest(t, http.MethodPost, "/api/me/chat/completions",
		`{"model":"open-model","messages":[{"role":"user","content":"hi"}]}`, f.outsider))
	if w.Code != http.StatusForbidden {
		t.Fatalf("outsider calling open-model answered %d: %s", w.Code, w.Body.String())
	}
	if *calls != 0 {
		t.Fatalf("dispatcher called %d times for denied requests, want 0", *calls)
	}

	w = f.serve(f.browserRequest(t, http.MethodPost, "/api/me/chat/completions", deniedBody, f.owner))
	if w.Code != http.StatusOK {
		t.Fatalf("owner calling closed-model answered %d: %s", w.Code, w.Body.String())
	}
	if *calls != 1 {
		t.Fatalf("dispatcher calls = %d, want 1", *calls)
	}
}

func TestDashboardChatLogsNullTokenAndUsage(t *testing.T) {
	f := newDashboardChatFixture(t)
	var captured *services.DispatchRequest
	calls := stubDashboardChatDispatcher(t, func(req *services.DispatchRequest) {
		captured = req
	})
	body := `{"model":"open-model","messages":[{"role":"user","content":"hello"}]}`
	w := f.serve(f.browserRequest(t, http.MethodPost, "/api/me/chat/completions", body, f.member))
	if w.Code != http.StatusOK {
		t.Fatalf("dashboard completion answered %d: %s", w.Code, w.Body.String())
	}
	if *calls != 1 || captured == nil {
		t.Fatalf("dispatcher calls = %d, captured = %v", *calls, captured != nil)
	}
	if captured.TokenID != nil {
		t.Fatalf("dispatcher token id = %v, want nil", *captured.TokenID)
	}
	if captured.UserSub == nil || *captured.UserSub != f.member.Sub {
		t.Fatalf("dispatcher user sub = %v, want %q", captured.UserSub, f.member.Sub)
	}

	var row database.RequestLog
	if err := f.app.GDB.Model(&database.RequestLog{}).
		Select("id", "token_id", "client_type", "user_sub", "model", "total_tokens",
			"prompt_tokens", "completion_tokens", "success", "session_id", "log_level").
		Order("id desc").Take(&row).Error; err != nil {
		t.Fatalf("read request log: %v", err)
	}
	if row.TokenID != nil {
		t.Fatalf("request log token_id = %d, want NULL", *row.TokenID)
	}
	if row.ClientType == nil || *row.ClientType != dashboardChat {
		t.Fatalf("request log client_type = %v, want %q", row.ClientType, dashboardChat)
	}
	if row.UserSub == nil || *row.UserSub != f.member.Sub {
		t.Fatalf("request log user_sub = %v, want %q", row.UserSub, f.member.Sub)
	}
	if row.Model == nil || *row.Model != "open-model" {
		t.Fatalf("request log model = %v, want open-model", row.Model)
	}
	if !row.Success || row.TotalTokens != 20 || row.PromptTokens != 12 || row.CompletionTokens != 8 {
		t.Fatalf("request log usage = success:%v total:%d prompt:%d completion:%d",
			row.Success, row.TotalTokens, row.PromptTokens, row.CompletionTokens)
	}
	if row.SessionID == nil || !strings.HasPrefix(*row.SessionID, fmt.Sprintf("t%d:", -f.member.ID)) {
		t.Fatalf("request log session_id = %v, want user-scoped session", row.SessionID)
	}

	labels := f.app.enrichRequestLogs([]database.RequestLog{row})
	view := toRequestLogView(&row)
	applyLogLabels(&view, &row, labels)
	if view.TokenName == nil || *view.TokenName != dashboardChat {
		t.Fatalf("request log token_name = %v, want %q", view.TokenName, dashboardChat)
	}

	var daily struct {
		Tokens   int64
		Requests int64
	}
	if err := f.app.GDB.Model(&database.UsageDaily{}).
		Select("tokens", "requests").Where("user_sub = ?", f.member.Sub).Scan(&daily).Error; err != nil {
		t.Fatalf("read usage_daily: %v", err)
	}
	if daily.Tokens != 20 || daily.Requests != 1 {
		t.Fatalf("usage_daily = tokens:%d requests:%d, want 20/1", daily.Tokens, daily.Requests)
	}
	var spans int64
	if err := f.app.GDB.Model(&database.SessionSpan{}).Where("user_sub = ?", f.member.Sub).Count(&spans).Error; err != nil {
		t.Fatalf("count session spans: %v", err)
	}
	if spans != 1 {
		t.Fatalf("session spans = %d, want 1", spans)
	}
	var token database.VoidToken
	if err := f.app.GDB.Select("id", "total_requests", "total_tokens").First(&token, f.tokenID).Error; err != nil {
		t.Fatalf("read void token: %v", err)
	}
	if token.TotalRequests != 0 || token.TotalTokens != 0 {
		t.Fatalf("void token counters = requests:%d tokens:%d, want 0/0", token.TotalRequests, token.TotalTokens)
	}

	usageReq := httptest.NewRequest(http.MethodGet, "/api/me/usage", nil)
	usageReq.Header.Set("Authorization", "Bearer "+f.session(t, f.member))
	usageRes := f.serve(usageReq)
	if usageRes.Code != http.StatusOK {
		t.Fatalf("me/usage answered %d: %s", usageRes.Code, usageRes.Body.String())
	}
	var usage struct {
		Requests   int64 `json:"requests"`
		Tokens     int64 `json:"tokens"`
		TokenCount int64 `json:"token_count"`
	}
	if err := json.Unmarshal(usageRes.Body.Bytes(), &usage); err != nil {
		t.Fatalf("decode me/usage: %v", err)
	}
	if usage.Requests != 1 || usage.Tokens != 20 || usage.TokenCount != 1 {
		t.Fatalf("me/usage = %+v, want requests:1 tokens:20 token_count:1", usage)
	}
}
