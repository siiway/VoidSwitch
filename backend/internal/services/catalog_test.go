package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

func newCatalogDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:catalogtest-%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.Provider{}, &database.ApiKey{},
		&database.ExposedModel{}, &database.Route{}, &database.RouteUpstream{},
		&database.ProviderCatalogSync{}, &database.ProviderCatalogModel{},
		&database.ProviderExtraModel{}, &database.ProviderCatalogChange{}, &database.ProviderCatalogSnapshot{}); err != nil {
		t.Fatal(err)
	}
	return db
}

func seedCatalogProvider(t *testing.T, db *gorm.DB, typ, baseURL string) *database.Provider {
	t.Helper()
	p := database.Provider{
		UUID: "cat-" + typ, Name: typ, Slug: typ, Type: typ, BaseURL: baseURL, Enabled: true,
		Priority: 100, Weight: 1, Models: database.JSONOf([]string{}),
		ModelMap: database.JSONOf(map[string]any{}), ModelRoutes: database.JSONOf([]any{}),
		ExtraHeaders: database.JSONOf(map[string]any{}), KeySelectMode: "round_robin",
		PassthroughModels: database.JSONOf([]string{}), UpstreamCooldownStatusCodes: database.JSONOf([]int{}),
		UpstreamRetryAfterHeaders: database.JSONOf([]string{}), SelectiveIgnoreRules: database.JSONOf([]any{}),
		NormalizeDeveloperRoleToSystem: true, NewAPIMode: "auto",
	}
	if err := db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	return &p
}

func TestResolveCatalogPath(t *testing.T) {
	cases := []struct{ base, path, want string }{
		{"https://api.anthropic.com/v1", "", "https://api.anthropic.com/v1/models"},
		{"https://api.anthropic.com/v1", "models", "https://api.anthropic.com/v1/models"},
		{"https://example.com/proxy/v1", "models", "https://example.com/proxy/v1/models"},
		{"https://example.com/proxy/v1", "/v1/models", "https://example.com/v1/models"},
		{"https://api.openai.com/v1", "https://mirror.example.com/models", "https://mirror.example.com/models"},
		{"https://api.deepseek.com", "models", "https://api.deepseek.com/models"},
	}
	for _, c := range cases {
		got, err := resolveCatalogPath(c.base, c.path)
		if err != nil {
			t.Fatalf("%s + %q: %v", c.base, c.path, err)
		}
		if got != c.want {
			t.Fatalf("%s + %q = %s, want %s", c.base, c.path, got, c.want)
		}
	}
}

func TestSameOriginNormalisesDefaultPort(t *testing.T) {
	if !sameOrigin("https://api.example.com/v1", "https://api.example.com:443/models") {
		t.Fatal("default https port should compare equal")
	}
	if sameOrigin("https://api.example.com", "http://api.example.com/models") {
		t.Fatal("scheme change is cross-origin")
	}
	if sameOrigin("https://a.example.com", "https://b.example.com") {
		t.Fatal("host change is cross-origin")
	}
}

func TestExtractCatalogMetadata(t *testing.T) {
	item := map[string]any{
		"id": "m1", "display_name": "Model One",
		"limit":        map[string]any{"context": float64(200000), "output": float64(8192)},
		"architecture": map[string]any{"input_modalities": []any{"text", "image"}, "output_modalities": []any{"text"}},
		"custom_field": "keep-me",
	}
	md := extractCatalogMetadata(item)
	if md.DisplayName == nil || *md.DisplayName != "Model One" {
		t.Fatalf("display name = %v", md.DisplayName)
	}
	if md.LimitContext == nil || *md.LimitContext != 200000 {
		t.Fatalf("limit context = %v", md.LimitContext)
	}
	if md.LimitOutput == nil || *md.LimitOutput != 8192 {
		t.Fatalf("limit output = %v", md.LimitOutput)
	}
	if md.Modalities["input"] == nil {
		t.Fatalf("modalities = %v", md.Modalities)
	}
	if md.Structured["custom_field"] != "keep-me" {
		t.Fatalf("structured passthrough = %v", md.Structured)
	}
}

func TestFetchCatalogPaginatesOpenAICursor(t *testing.T) {
	var mu sync.Mutex
	pages := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		pages++
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Query().Get("after") {
		case "":
			w.Write([]byte(`{"data":[{"id":"a"},{"id":"b"}],"has_more":true,"last_id":"b"}`))
		default:
			w.Write([]byte(`{"data":[{"id":"c"}],"has_more":false}`))
		}
	}))
	defer srv.Close()

	res, err := FetchCatalog(context.Background(), srv.Client(), "GET", srv.URL+"/models", "", constants.ApiStyleOpenAI)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 3 {
		t.Fatalf("items = %d, want 3", len(res.Items))
	}
	if pages != 2 {
		t.Fatalf("pages = %d, want 2", pages)
	}
}

// Cloudflare's /ai/models/search returns result + result_info {page, per_page}
// and no total: a full page means another page follows, a short (or empty) page
// ends the walk.
func TestFetchCatalogPaginatesCloudflareResultInfo(t *testing.T) {
	var pages []int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		page := 1
		if p := r.URL.Query().Get("page"); p != "" {
			page = int(p[0] - '0')
		}
		pages = append(pages, page)
		w.Header().Set("Content-Type", "application/json")
		switch page {
		case 1:
			w.Write([]byte(`{"success":true,"result":[{"name":"@cf/a"},{"name":"@cf/b"}],"result_info":{"page":1,"per_page":2}}`))
		case 2:
			w.Write([]byte(`{"success":true,"result":[{"name":"@cf/c"}],"result_info":{"page":2,"per_page":2}}`))
		default:
			t.Errorf("unexpected page %d", page)
			w.Write([]byte(`{"success":true,"result":[],"result_info":{"page":3,"per_page":2}}`))
		}
	}))
	defer srv.Close()

	res, err := FetchCatalog(context.Background(), srv.Client(), "GET", srv.URL+"/ai/models/search?per_page=2", "tok", constants.ApiStyleOpenAI)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 3 {
		t.Fatalf("items = %d, want 3", len(res.Items))
	}
	if len(pages) != 2 || pages[0] != 1 || pages[1] != 2 {
		t.Fatalf("pages = %v, want [1 2]", pages)
	}
}

// An exact multiple of per_page needs one extra (empty) request to learn the
// catalog ended; that empty page is not an item and not an error.
func TestFetchCatalogCloudflareStopsOnEmptyPage(t *testing.T) {
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("page") == "2" {
			w.Write([]byte(`{"success":true,"result":[],"result_info":{"page":2,"per_page":2}}`))
			return
		}
		w.Write([]byte(`{"success":true,"result":[{"name":"@cf/a"},{"name":"@cf/b"}],"result_info":{"page":1,"per_page":2}}`))
	}))
	defer srv.Close()

	res, err := FetchCatalog(context.Background(), srv.Client(), "GET", srv.URL+"/ai/models/search?per_page=2", "", constants.ApiStyleOpenAI)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Items) != 2 || requests != 2 {
		t.Fatalf("items = %d, requests = %d, want 2, 2", len(res.Items), requests)
	}
}

func TestFetchCatalogDropsCredentialCrossOriginRedirect(t *testing.T) {
	var crossAuth string
	cross := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		crossAuth = r.Header.Get("Authorization")
		w.Write([]byte(`{"data":[{"id":"x"}]}`))
	}))
	defer cross.Close()

	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Always redirect to the other server (different port = different origin).
		http.Redirect(w, r, cross.URL+"/models", http.StatusFound)
	}))
	defer origin.Close()

	if _, err := FetchCatalog(context.Background(), origin.Client(), "GET", origin.URL+"/models", "sk-secret", constants.ApiStyleOpenAI); err != nil {
		t.Fatal(err)
	}
	if crossAuth != "" {
		t.Fatalf("credential leaked across origin: %q", crossAuth)
	}
}

func TestSyncProviderCatalogDiffAndEmptyProtection(t *testing.T) {
	db := newCatalogDB(t)
	state := []string{"m1", "m2"}
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		items := make([]string, 0, len(state))
		for _, id := range state {
			items = append(items, fmt.Sprintf(`{"id":%q}`, id))
		}
		w.Write([]byte(`{"data":[` + strings.Join(items, ",") + `]}`))
	}))
	defer srv.Close()

	p := seedCatalogProvider(t, db, "openai", srv.URL+"/v1")
	secret := "s"

	out, err := SyncProviderCatalog(context.Background(), db, secret, p.ID, false)
	if err != nil {
		t.Fatalf("first sync: %v", err)
	}
	if out.State != "ok" || len(out.Added) != 2 {
		t.Fatalf("first sync = %+v", out)
	}

	// Metadata change + removal.
	mu.Lock()
	state = []string{"m2"}
	mu.Unlock()
	// Give m2 new metadata by changing the payload shape next time.
	srv2Handler := srv.Config.Handler
	_ = srv2Handler
	out, err = SyncProviderCatalog(context.Background(), db, secret, p.ID, false)
	if err != nil {
		t.Fatalf("second sync: %v", err)
	}
	if len(out.Removed) != 1 || out.Removed[0] != "m1" {
		t.Fatalf("removed = %v", out.Removed)
	}

	// A legitimately empty catalog must not replace the snapshot.
	mu.Lock()
	state = nil
	mu.Unlock()
	out, err = SyncProviderCatalog(context.Background(), db, secret, p.ID, false)
	if err != nil {
		t.Fatalf("empty sync: %v", err)
	}
	if !out.EmptyPending || out.State != "anomaly" {
		t.Fatalf("empty sync should be pending, got %+v", out)
	}
	var count int64
	db.Model(&database.ProviderCatalogModel{}).Where("provider_id = ?", p.ID).Count(&count)
	if count != 1 {
		t.Fatalf("snapshot replaced on empty catalog: %d rows", count)
	}

	// Accepting the empty catalog clears it.
	out, err = SyncProviderCatalog(context.Background(), db, secret, p.ID, true)
	if err != nil {
		t.Fatalf("accept empty: %v", err)
	}
	db.Model(&database.ProviderCatalogModel{}).Where("provider_id = ?", p.ID).Count(&count)
	if count != 0 {
		t.Fatalf("snapshot not cleared after accept: %d rows", count)
	}
}

func TestSyncProviderCatalogCrossOriginIsAnonymous(t *testing.T) {
	db := newCatalogDB(t)
	secret := "s"
	// Two servers: provider base is server A, sync URL points at server B.
	var seenAuth string
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		w.Write([]byte(`{"data":[{"id":"m"}]}`))
	}))
	defer b.Close()
	a := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"data":[]}`))
	}))
	defer a.Close()

	p := seedCatalogProvider(t, db, "openai", a.URL+"/v1")
	ct, _ := cryptoutil.EncryptSecret("sk-key", secret)
	key := database.ApiKey{ProviderID: p.ID, KeyCiphertext: ct, KeyHash: "h", KeyPreview: "sk-…",
		Status: "active", Weight: 1, Balance: database.JSONOf(map[string]any{})}
	db.Create(&key)

	sync, _ := LoadCatalogSync(db, p.ID)
	sync.SyncURL = b.URL + "/models"
	kid := key.ID
	sync.SyncKeyID = &kid
	sync.ConfigVersion = 2
	db.Save(sync)

	if _, err := SyncProviderCatalog(context.Background(), db, secret, p.ID, false); err != nil {
		t.Fatalf("sync: %v", err)
	}
	if seenAuth != "" {
		t.Fatalf("cross-origin sync sent a credential: %q", seenAuth)
	}
}

func TestCatalogViewMergesExtras(t *testing.T) {
	db := newCatalogDB(t)
	p := seedCatalogProvider(t, db, "openai", "https://api.example.com/v1")
	db.Create(&database.ProviderCatalogModel{
		ProviderID: p.ID, UpstreamModelID: "shared", DisplayName: strptr("From Sync"),
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
		FirstSeenAt: time.Now(), LastSeenAt: time.Now(),
	})
	db.Create(&database.ProviderExtraModel{
		ProviderID: p.ID, UpstreamModelID: "shared", DisplayName: strptr("Manual Wins"), Source: "manual",
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
	})
	db.Create(&database.ProviderExtraModel{
		ProviderID: p.ID, UpstreamModelID: "only-extra", Source: "manual",
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
	})

	view, err := BuildCatalogView(db, p, "s")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Models) != 2 {
		t.Fatalf("models = %d, want 2", len(view.Models))
	}
	var shared *CatalogModelView
	for i := range view.Models {
		if view.Models[i].UpstreamModelID == "shared" {
			shared = &view.Models[i]
		}
	}
	if shared == nil || shared.DisplayName == nil || *shared.DisplayName != "Manual Wins" {
		t.Fatalf("manual metadata should win: %+v", shared)
	}
	if len(shared.Sources) != 2 {
		t.Fatalf("shared should carry both sources: %v", shared.Sources)
	}
}

func TestParseCatalogPassthroughKeepsAtCfID(t *testing.T) {
	// Ambiguous: upstream starts with "@" — we keep the raw value rather than
	// truncating "…/x" as a pool, because truncation would break the real id.
	exposed, upstream, pool := parseCatalogPassthrough("alias => @cf/meta/x @ pool")
	if exposed != "alias" || upstream != "@cf/meta/x @ pool" || pool != "" {
		t.Fatalf("got (%q,%q,%q)", exposed, upstream, pool)
	}
	// A normal pool suffix is still split.
	e, u, p := parseCatalogPassthrough("alias => real-model @ pool")
	if e != "alias" || u != "real-model" || p != "pool" {
		t.Fatalf("normal entry: (%q,%q,%q)", e, u, p)
	}
	// A bare @cf/… id is not mistaken for a pool.
	e2, u2, p2 := parseCatalogPassthrough("@cf/meta/y")
	if e2 != "@cf/meta/y" || u2 != "@cf/meta/y" || p2 != "" {
		t.Fatalf("bare @cf id: (%q,%q,%q)", e2, u2, p2)
	}
}

func TestModelIDsRoundTripJSON(t *testing.T) {
	var v any
	_ = json.Unmarshal([]byte(`{"data":[{"id":"a"},"b"]}`), &v)
	items, ok := modelListItems(v)
	if !ok || len(items) != 2 {
		t.Fatalf("items = %v ok=%v", items, ok)
	}
}

func strptr(s string) *string { return &s }

// A catalog request the upstream rejects (e.g. 401) must keep the diagnostic
// detail in both the returned error and the internal request-log row: endpoint,
// status, redacted request/response headers and a body snippet. Before, the row
// said only "upstream rejected discovery" with nothing to debug with.
func TestFetchCatalogReportsRejectedResponseDetails(t *testing.T) {
	var logBody atomic.Value
	previous := RecordInternalCall
	RecordInternalCall = func(c InternalCall) { logBody.Store(c) }
	t.Cleanup(func() { RecordInternalCall = previous })

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Test", "yes")
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"error":{"message":"bad key"}}`))
	}))
	defer srv.Close()

	_, err := FetchCatalog(context.Background(), srv.Client(), http.MethodGet, srv.URL+"/models", "sk-secret", constants.ApiStyleOpenAI)
	if err == nil {
		t.Fatal("expected an error")
	}
	var fe *ModelsFetchError
	if !errors.As(err, &fe) {
		t.Fatalf("error type = %T", err)
	}
	if fe.Status != http.StatusUnauthorized || !strings.Contains(fe.Body, "bad key") {
		t.Fatalf("ModelsFetchError = %+v", fe)
	}
	if _, ok := fe.Headers["X-Test"]; !ok {
		t.Fatalf("headers missing: %v", fe.Headers)
	}
	if strings.Contains(err.Error(), "sk-secret") {
		t.Fatalf("error leaked credential: %v", err)
	}

	call, ok := logBody.Load().(InternalCall)
	if !ok {
		t.Fatal("no internal log call recorded")
	}
	if call.StatusCode != http.StatusUnauthorized || call.RespHeaders["X-Test"] != "yes" {
		t.Fatalf("internal call = %+v", call)
	}
	if call.ReqHeaders["authorization"] != "<redacted>" {
		t.Fatalf("request headers = %v", call.ReqHeaders)
	}
	if call.RespBody == nil || !strings.Contains(fmt.Sprint(call.RespBody), "bad key") {
		t.Fatalf("response body = %v", call.RespBody)
	}
}

// With auto-passthrough on, a sync that discovers new models adds them to the
// provider's passthrough whitelist, and each successful sync stores a raw
// upstream snapshot for the git-style history.
func TestSyncProviderCatalogAutoPassthroughAndSnapshot(t *testing.T) {
	db := newCatalogDB(t)
	secret := "s"
	var payload atomic.Value
	payload.Store(`{"data":[{"id":"m1"},{"id":"m2"}]}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(payload.Load().(string)))
	}))
	defer srv.Close()

	p := seedCatalogProvider(t, db, "openai", srv.URL+"/v1")
	sync, _ := LoadCatalogSync(db, p.ID)
	sync.AutoPassthrough = true
	db.Save(sync)

	if _, err := SyncProviderCatalog(context.Background(), db, secret, p.ID, false); err != nil {
		t.Fatalf("sync: %v", err)
	}
	var prov database.Provider
	db.First(&prov, p.ID)
	mappings := ReadMappings(prov.PassthroughModels)
	if len(mappings) != 2 || mappings[0].Exposed != "m1" || mappings[1].Exposed != "m2" {
		t.Fatalf("passthrough mappings = %+v", mappings)
	}
	var snaps []database.ProviderCatalogSnapshot
	db.Where("provider_id = ?", p.ID).Find(&snaps)
	if len(snaps) != 1 || !strings.Contains(string(snaps[0].Payload), "m1") {
		t.Fatalf("snapshots = %+v", snaps)
	}

	// A second sync adds m3 only; m1/m2 stay single entries.
	payload.Store(`{"data":[{"id":"m1"},{"id":"m2"},{"id":"m3"}]}`)
	if _, err := SyncProviderCatalog(context.Background(), db, secret, p.ID, false); err != nil {
		t.Fatalf("sync 2: %v", err)
	}
	db.First(&prov, p.ID)
	mappings = ReadMappings(prov.PassthroughModels)
	if len(mappings) != 3 || mappings[2].Exposed != "m3" {
		t.Fatalf("passthrough mappings after 2nd sync = %+v", mappings)
	}
	db.Where("provider_id = ?", p.ID).Find(&snaps)
	if len(snaps) != 2 {
		t.Fatalf("snapshots = %d, want 2", len(snaps))
	}
}
