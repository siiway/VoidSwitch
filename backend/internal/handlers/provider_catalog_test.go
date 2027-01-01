package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func catalogTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:cataloghdl-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(
		&database.Provider{}, &database.ApiKey{}, &database.ExposedModel{},
		&database.Route{}, &database.RouteUpstream{}, &database.ProviderCatalogSync{},
		&database.ProviderCatalogModel{}, &database.ProviderExtraModel{},
		&database.ProviderCatalogChange{}, &database.ProviderCatalogSnapshot{}, &database.AuditLog{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	cfg := &config.Settings{}
	cfg.Server.SecretKey = "test-secret"
	return &App{GDB: db, Cfg: cfg}
}

func catalogReq(t *testing.T, a *App, method, path, body string, handler gin.HandlerFunc, params gin.Params) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	var rdr *strings.Reader
	if body != "" {
		rdr = strings.NewReader(body)
	} else {
		rdr = strings.NewReader("")
	}
	c.Request = httptest.NewRequest(method, path, rdr)
	c.Request.Header.Set("Content-Type", "application/json")
	c.Params = params
	c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 1, Sub: "u", Role: "admin"}, Role: "admin"})
	handler(c)
	c.Writer.WriteHeaderNow()
	return w
}

func TestProviderCatalogExtraCRUD(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "crud")
	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}

	w := catalogReq(t, a, http.MethodPost, "/api/admin/providers/1/catalog/extra",
		`{"upstream_model_id":"my-model","display_name":"My Model","limit_context":32000}`,
		a.providerCatalogExtraCreate, params)
	if w.Code != http.StatusOK {
		t.Fatalf("create extra: %d %s", w.Code, w.Body.String())
	}
	var extra database.ProviderExtraModel
	if err := a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, "my-model").First(&extra).Error; err != nil {
		t.Fatalf("extra not stored: %v", err)
	}
	if extra.DisplayName == nil || *extra.DisplayName != "My Model" {
		t.Fatalf("display name = %v", extra.DisplayName)
	}

	// Update.
	paramsPATCH := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}, {Key: "modelId", Value: "/my-model"}}
	w = catalogReq(t, a, http.MethodPatch, "/api/admin/providers/1/catalog/extra/my-model",
		`{"display_name":"Renamed"}`, a.providerCatalogExtraUpdate, paramsPATCH)
	if w.Code != http.StatusOK {
		t.Fatalf("update extra: %d %s", w.Code, w.Body.String())
	}
	a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, "my-model").First(&extra)
	if extra.DisplayName == nil || *extra.DisplayName != "Renamed" {
		t.Fatalf("update did not apply: %v", extra.DisplayName)
	}

	// Delete.
	w = catalogReq(t, a, http.MethodDelete, "/api/admin/providers/1/catalog/extra/my-model",
		"", a.providerCatalogExtraDelete, paramsPATCH)
	if w.Code != http.StatusNoContent {
		t.Fatalf("delete extra: %d %s", w.Code, w.Body.String())
	}
	var count int64
	a.GDB.Model(&database.ProviderExtraModel{}).Where("provider_id = ?", p.ID).Count(&count)
	if count != 0 {
		t.Fatalf("extra not deleted: %d", count)
	}
}

func TestProviderCatalogExtraRejectsDuplicate(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "dup")
	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}
	body := `{"upstream_model_id":"dup-model"}`
	if w := catalogReq(t, a, http.MethodPost, "/x", body, a.providerCatalogExtraCreate, params); w.Code != http.StatusOK {
		t.Fatalf("first create: %d %s", w.Code, w.Body.String())
	}
	if w := catalogReq(t, a, http.MethodPost, "/x", body, a.providerCatalogExtraCreate, params); w.Code != http.StatusConflict {
		t.Fatalf("duplicate create = %d, want 409", w.Code)
	}
}

func TestProviderCatalogSettingsRejectsForeignKey(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "own")
	other := createTestProvider(t, a, "other")
	key := database.ApiKey{ProviderID: other.ID, KeyCiphertext: "x", KeyHash: "h", KeyPreview: "p",
		Status: "active", Weight: 1, Balance: database.JSONOf(map[string]any{})}
	a.GDB.Create(&key)

	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}
	w := catalogReq(t, a, http.MethodPatch, "/x",
		fmt.Sprintf(`{"sync_key_id":%d}`, key.ID), a.providerCatalogSettings, params)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("foreign key accepted: %d %s", w.Code, w.Body.String())
	}
}

func TestProviderCatalogSettingsBumpsVersion(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "bump")
	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}
	w := catalogReq(t, a, http.MethodPatch, "/x",
		`{"sync_url":"https://mirror.example.com/v1"}`, a.providerCatalogSettings, params)
	if w.Code != http.StatusOK {
		t.Fatalf("settings: %d %s", w.Code, w.Body.String())
	}
	var sync database.ProviderCatalogSync
	a.GDB.Where("provider_id = ?", p.ID).First(&sync)
	if sync.ConfigVersion < 2 {
		t.Fatalf("config_version not bumped: %d", sync.ConfigVersion)
	}
	if sync.SyncURL != "https://mirror.example.com/v1" {
		t.Fatalf("sync_url = %q", sync.SyncURL)
	}
}

func TestProviderCatalogPreviewCrossOriginAnonymous(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "preview")
	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}
	w := catalogReq(t, a, http.MethodGet,
		"/x?url=https://other.example.com/v1/models", "", a.providerCatalogPreview, params)
	if w.Code != http.StatusOK {
		t.Fatalf("preview: %d %s", w.Code, w.Body.String())
	}
	var resp map[string]any
	json.Unmarshal(w.Body.Bytes(), &resp)
	if resp["same_origin"] != false || resp["anonymous"] != true {
		t.Fatalf("cross-origin preview wrong: %v", resp)
	}
}

func TestProviderCatalogBatchEnable(t *testing.T) {
	a := catalogTestApp(t)
	p1 := createTestProvider(t, a, "b1")
	p2 := createTestProvider(t, a, "b2")
	body := fmt.Sprintf(`{"provider_ids":[%d,%d],"enabled":true}`, p1.ID, p2.ID)
	w := catalogReq(t, a, http.MethodPost, "/x", body, a.providerCatalogBatchEnable, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("batch enable: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Updated int `json:"updated"`
	}
	json.Unmarshal(w.Body.Bytes(), &resp)
	if resp.Updated != 2 {
		t.Fatalf("updated = %d, want 2", resp.Updated)
	}
	var count int64
	a.GDB.Model(&database.ProviderCatalogSync{}).Where("enabled = ?", true).Count(&count)
	if count != 2 {
		t.Fatalf("enabled syncs = %d", count)
	}
}

// The legacy `models` field must read/write only the operator-entered extras,
// never the route/passthrough/converted set.
func TestProviderLegacyModelsRoundTripPreservesOtherExtras(t *testing.T) {
	a := catalogTestApp(t)
	p := createTestProvider(t, a, "legacy")
	a.GDB.Create(&database.ProviderExtraModel{ProviderID: p.ID, UpstreamModelID: "route-added", Source: "route",
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{})})

	if got := providerCatalogExtraClientModels(a.GDB, p.ID); len(got) != 0 {
		t.Fatalf("route-source extras must not appear in legacy models: %v", got)
	}
	if err := providerCatalogReplaceClientModels(a.GDB, p.ID, []string{"manual-a", "manual-b"}); err != nil {
		t.Fatal(err)
	}
	got := providerCatalogExtraClientModels(a.GDB, p.ID)
	if strings.Join(got, ",") != "manual-a,manual-b" {
		t.Fatalf("legacy models = %v", got)
	}
	// The route-sourced extra survives.
	var n int64
	a.GDB.Model(&database.ProviderExtraModel{}).Where("provider_id = ? AND source = ?", p.ID, "route").Count(&n)
	if n != 1 {
		t.Fatalf("route extra lost: %d", n)
	}
}

func TestProviderCatalogSyncMapsUpstream401To502(t *testing.T) {
	a := catalogTestApp(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"error":{"message":"bad key"}}`))
	}))
	defer upstream.Close()
	p := createTestProvider(t, a, "sync401")
	p.BaseURL = upstream.URL + "/v1"
	a.GDB.Model(&p).Update("base_url", p.BaseURL)
	key := database.ApiKey{ProviderID: p.ID, KeyCiphertext: "x", KeyHash: "h401", KeyPreview: "p",
		Status: "active", Weight: 1, Balance: database.JSONOf(map[string]any{})}
	a.GDB.Create(&key)
	params := gin.Params{{Key: "id", Value: fmt.Sprint(p.ID)}}
	w := catalogReq(t, a, http.MethodPatch, "/x", fmt.Sprintf(`{"sync_key_id":%d}`, key.ID), a.providerCatalogSettings, params)
	if w.Code != http.StatusOK {
		t.Fatalf("settings: %d %s", w.Code, w.Body.String())
	}
	w = catalogReq(t, a, http.MethodPost, "/x", `{}`, a.providerCatalogSync, params)
	if w.Code != http.StatusBadGateway {
		t.Fatalf("upstream 401 sync status = %d %s, want 502", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "401") {
		t.Fatalf("body should keep the upstream status: %s", w.Body.String())
	}
}
