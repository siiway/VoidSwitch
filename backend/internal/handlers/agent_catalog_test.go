package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func TestPlatformCatalogToolsRegistered(t *testing.T) {
	app, _ := platformTestApp(t, "owner", []string{"*"})
	tools := map[string]toolSpec{}
	for _, tool := range app.platformTools() {
		if _, dup := tools[tool.Action]; dup {
			t.Fatalf("duplicate tool action %s", tool.Action)
		}
		tools[tool.Action] = tool
	}
	expected := map[string]struct {
		method string
		path   string
	}{
		"provider-catalog.types":           {http.MethodGet, "/providers/catalog/types"},
		"provider-catalog.get":             {http.MethodGet, "/providers/:id/catalog"},
		"provider-catalog.update":          {http.MethodPatch, "/providers/:id/catalog/settings"},
		"provider-catalog.sync":            {http.MethodPost, "/providers/:id/catalog/sync"},
		"provider-catalog.preview":         {http.MethodGet, "/providers/:id/catalog/preview"},
		"provider-catalog.changes":         {http.MethodGet, "/providers/:id/catalog/changes"},
		"provider-catalog.extra.create":    {http.MethodPost, "/providers/:id/catalog/extra"},
		"provider-catalog.extra.update":    {http.MethodPatch, "/providers/:id/catalog/extra/*model_id"},
		"provider-catalog.extra.delete":    {http.MethodDelete, "/providers/:id/catalog/extra/*model_id"},
		"provider-catalog.convert":         {http.MethodPost, "/providers/:id/catalog/convert"},
		"provider-catalog.accept-empty":    {http.MethodPost, "/providers/:id/catalog/accept-empty"},
		"provider-catalog.follow-upstream": {http.MethodPost, "/providers/:id/catalog/follow-upstream"},
		"provider-catalog.batch-enable":    {http.MethodPost, "/providers/catalog/batch-enable"},
		"model.create":                     {http.MethodPost, "/models"},
		"model.batch-delete":               {http.MethodPost, "/models/batch-delete"},
		"model.clean":                      {http.MethodPost, "/models/clean"},
		"model.passthrough.delete":         {http.MethodDelete, "/models/passthrough/:slug/*exposed"},
		"model.provider-group.delete":      {http.MethodDelete, "/model-provider-groups/:slug"},
		"model.models-dev.search":          {http.MethodGet, "/models-dev/search"},
		"model.models-dev.sync":            {http.MethodPost, "/models-dev/sync"},
		"category.update":                  {http.MethodPatch, "/model-categories/:id"},
		"category.delete":                  {http.MethodDelete, "/model-categories/:id"},
		"node-group.list":                  {http.MethodGet, "/node-groups"},
		"node-group.members.update":        {http.MethodPut, "/node-groups/:id/members"},
		"role-group.update":                {http.MethodPatch, "/role-groups/:id"},
		"role-group.stats":                 {http.MethodGet, "/role-groups/stats"},
		"announcement.update":              {http.MethodPatch, "/announcements/:id"},
	}
	for action, want := range expected {
		tool, ok := tools[action]
		if !ok {
			t.Fatalf("missing platform tool for %s", action)
		}
		if tool.Method != want.method || tool.Path != want.path {
			t.Fatalf("%s: %s %s, want %s %s", action, tool.Method, tool.Path, want.method, want.path)
		}
		act, ok := core.ActionByName(action)
		if !ok {
			t.Fatalf("%s not declared in action table", action)
		}
		if !act.ExplicitOnly {
			t.Fatalf("%s should require an exact scope", action)
		}
	}
	for _, action := range []string{
		"provider-catalog.types", "provider-catalog.get", "provider-catalog.changes",
		"provider-catalog.preview", "provider-catalog.update", "provider-catalog.sync",
		"provider-catalog.extra.create", "provider-catalog.extra.update",
		"provider-catalog.extra.delete", "provider-catalog.convert",
		"provider-catalog.accept-empty", "provider-catalog.follow-upstream",
		"provider-catalog.batch-enable",
	} {
		if !core.ScopeGrantableBy("admin", action) {
			t.Fatalf("admin should be able to grant %s", action)
		}
		if !core.AllowsAction([]string{action}, "admin", action) {
			t.Fatalf("explicit scope should allow admin %s", action)
		}
	}
	if core.ScopeGrantableBy("admin", "role-group.update") {
		t.Fatal("role-group.update must stay owner-only")
	}
	if !core.ScopeGrantableBy("owner", "role-group.update") {
		t.Fatal("owner should be able to grant role-group.update")
	}
}

func TestPlatformToolsExcludeSensitiveSurfaces(t *testing.T) {
	app, _ := platformTestApp(t, "owner", []string{"*"})
	forbiddenPaths := []string{
		"/reveal", "/oauth", "/refresh-token", "/login-token", "/chat",
		"/admin/api-keys", "/admin/tokens", "/tokens", "/keys/import",
	}
	for _, tool := range app.platformTools() {
		for _, bad := range forbiddenPaths {
			if strings.Contains(tool.Path, bad) || strings.Contains(tool.Action, strings.TrimPrefix(bad, "/")) {
				t.Fatalf("%s (%s) exposes excluded surface %q", tool.Action, tool.Path, bad)
			}
		}
		if strings.HasPrefix(tool.Path, "/admin/") {
			t.Fatalf("%s (%s) exposes an admin-only dashboard path", tool.Action, tool.Path)
		}
	}
	for _, action := range []string{
		"key.reveal", "provider-key.reveal", "provider-key.refresh-token",
		"provider-key.oauth.start", "admin.api-key.list", "admin.token.list",
		"me.token.list", "me.login-token.rotate", "chat.completions",
	} {
		if _, ok := core.ActionByName(action); ok {
			t.Fatalf("%s must not be addressable by a platform key", action)
		}
	}
}

func TestPlatformProviderCatalogRequiresExplicitScope(t *testing.T) {
	for _, scopes := range [][]string{{"*"}, {"provider.*"}, {"read"}, {"provider-catalog.*"}} {
		app, raw := platformTestApp(t, "admin", scopes)
		p := createTestProvider(t, app, "acme")
		r := platformRouter(app)
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/providers/%d/catalog", p.ID), nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		r.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("scopes %v GET catalog answered %d, want 403: %s", scopes, w.Code, w.Body.String())
		}
	}
	app, raw := platformTestApp(t, "admin", []string{"provider-catalog.get"})
	p := createTestProvider(t, app, "acme")
	r := platformRouter(app)

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/providers/%d/catalog", p.ID), nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("explicit catalog read answered %d: %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	req, _ = http.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/providers/%d/catalog/sync", p.ID), strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer "+raw)
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("catalog sync with read-only scope answered %d, want 403: %s", w.Code, w.Body.String())
	}
}

func TestPlatformProviderCatalogMCPAndExtraWildcard(t *testing.T) {
	app, raw := platformTestApp(t, "admin", []string{
		"provider-catalog.get", "provider-catalog.extra.create",
		"provider-catalog.extra.update", "provider-catalog.extra.delete",
	})
	p := createTestProvider(t, app, "acme")
	r := platformRouter(app)

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/providers/%d/catalog/extra", p.ID),
		strings.NewReader(`{"upstream_model_id":"openrouter/foo/bar","display_name":"Initial"}`))
	req.Header.Set("Authorization", "Bearer "+raw)
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("create extra answered %d: %s", w.Code, w.Body.String())
	}

	ts := httptest.NewServer(r)
	defer ts.Close()
	ctx := context.Background()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "0"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   ts.URL + "/api/v1/mcp",
		HTTPClient: &http.Client{Transport: bearerTransport{token: raw}},
	}, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer session.Close()

	names := map[string]bool{}
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			t.Fatalf("tools: %v", err)
		}
		names[tool.Name] = true
	}
	if !names["vs_provider_catalog_extra_update"] || !names["vs_provider_catalog_extra_delete"] {
		t.Fatalf("catalog extra tools missing: %v", toolNames(names))
	}
	if names["vs_provider_catalog_sync"] {
		t.Fatalf("catalog sync must not be listed without its scope: %v", toolNames(names))
	}

	res, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "vs_provider_catalog_extra_update",
		Arguments: map[string]any{
			"id": float64(p.ID), "model_id": "openrouter/foo/bar", "display_name": "Via MCP",
		},
	})
	if err != nil {
		t.Fatalf("call: %v", err)
	}
	if res.IsError {
		t.Fatalf("extra update failed: %s", toolErrorText(res))
	}
	var extra database.ProviderExtraModel
	if err := app.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, "openrouter/foo/bar").First(&extra).Error; err != nil {
		t.Fatalf("load extra: %v", err)
	}
	if extra.DisplayName == nil || *extra.DisplayName != "Via MCP" {
		t.Fatalf("display name = %v, want Via MCP", extra.DisplayName)
	}

	w = httptest.NewRecorder()
	req, _ = http.NewRequest(http.MethodDelete,
		fmt.Sprintf("/api/v1/providers/%d/catalog/extra/openrouter/foo/bar", p.ID), nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	r.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("rest extra delete answered %d: %s", w.Code, w.Body.String())
	}
	var count int64
	app.GDB.Model(&database.ProviderExtraModel{}).
		Where("provider_id = ? AND upstream_model_id = ?", p.ID, "openrouter/foo/bar").Count(&count)
	if count != 0 {
		t.Fatalf("extra row still present after delete")
	}

	extraRow := database.ProviderExtraModel{
		ProviderID: p.ID, UpstreamModelID: "vendor/delete-me", Source: "manual",
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
	}
	if err := app.GDB.Create(&extraRow).Error; err != nil {
		t.Fatalf("seed extra: %v", err)
	}
	res, err = session.CallTool(ctx, &mcp.CallToolParams{
		Name: "vs_provider_catalog_extra_delete",
		Arguments: map[string]any{
			"id": float64(p.ID), "model_id": "vendor/delete-me",
		},
	})
	if err != nil {
		t.Fatalf("delete call: %v", err)
	}
	if res.IsError {
		t.Fatalf("extra delete failed: %s", toolErrorText(res))
	}
	app.GDB.Model(&database.ProviderExtraModel{}).
		Where("provider_id = ? AND upstream_model_id = ?", p.ID, "vendor/delete-me").Count(&count)
	if count != 0 {
		t.Fatalf("extra row still present after MCP delete")
	}
}

func TestPlatformScopeCatalogueIncludesExplicitActions(t *testing.T) {
	app, _ := platformTestApp(t, "admin", []string{"read"})
	loadCatalogue := func(role string) string {
		t.Helper()
		var user database.User
		if err := app.GDB.First(&user).Error; err != nil {
			t.Fatalf("load user: %v", err)
		}
		user.Role = role
		if err := app.GDB.Save(&user).Error; err != nil {
			t.Fatalf("save role: %v", err)
		}
		uv, err := core.BuildUserView(app.GDB, &user)
		if err != nil {
			t.Fatalf("build user view: %v", err)
		}
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		ctx.Request = httptest.NewRequest(http.MethodGet, "/api/me/api-keys/scopes", nil)
		ctx.Set(core.CtxUser, uv)
		app.mePlatformKeyScopes(ctx)
		if rec.Code != http.StatusOK {
			t.Fatalf("catalogue answered %d: %s", rec.Code, rec.Body.String())
		}
		return rec.Body.String()
	}
	adminBody := loadCatalogue("admin")
	var parsed struct {
		Categories []struct {
			Category string `json:"category"`
			Actions  []struct {
				Scope string `json:"scope"`
			} `json:"actions"`
		} `json:"categories"`
	}
	if err := json.Unmarshal([]byte(adminBody), &parsed); err != nil {
		t.Fatalf("decode admin catalogue: %v", err)
	}
	catalogCount := 0
	hasModelCreate := false
	hasAnnouncementUpdate := false
	hasRoleGroupUpdate := false
	for _, cat := range parsed.Categories {
		for _, act := range cat.Actions {
			switch act.Scope {
			case "provider-catalog.get", "provider-catalog.sync", "provider-catalog.extra.update":
				catalogCount++
			case "model.create":
				hasModelCreate = true
			case "announcement.update":
				hasAnnouncementUpdate = true
			case "role-group.update":
				hasRoleGroupUpdate = true
			}
		}
	}
	if catalogCount != 3 || !hasModelCreate || !hasAnnouncementUpdate {
		t.Fatalf("admin catalogue missing new actions: catalog=%d model.create=%v announcement.update=%v",
			catalogCount, hasModelCreate, hasAnnouncementUpdate)
	}
	if hasRoleGroupUpdate {
		t.Fatal("admin catalogue must not offer role-group.update")
	}

	ownerBody := loadCatalogue("owner")
	if !strings.Contains(ownerBody, `"scope":"role-group.update"`) {
		t.Fatalf("owner catalogue is missing role-group.update: %s", ownerBody)
	}
}
