package services

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

const probeTestSecret = "probe-test-secret"

func newProbeDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:probetest-%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.Node{}, &database.NodeGroup{}, &database.NodeGroupMember{}, &database.NodeHealthSample{}); err != nil {
		t.Fatal(err)
	}
	return db
}

func readSamples(db *gorm.DB) []database.NodeHealthSample {
	var out []database.NodeHealthSample
	db.Select("id", "node_id", "source", "success", "latency_ms", "status_code", "error").Order("id").Find(&out)
	return out
}

func seedProbeNode(t *testing.T, db *gorm.DB, n database.Node) database.Node {
	t.Helper()
	n.Enabled, n.Status, n.Weight = true, "active", 1
	if err := db.Create(&n).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

func TestApplyNodeLatency(t *testing.T) {
	tests := []struct {
		name     string
		halfLife any
		prev     *float64
		sample   float64
		want     float64
	}{
		{"first sample seeds the ewma", 300, nil, 120, 120},
		{"half life 60 gives alpha 0.5", 60, f64(100), 200, 150},
		{"long half life clamps alpha to 0.8", 300, f64(100), 200, 180},
		{"very long half life still clamps", 100000, f64(100), 200, 180},
		{"tiny half life clamps alpha to 0.2", 1, f64(100), 200, 120},
		{"non positive half life falls back to 0.3", 0, f64(100), 200, 130},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			setTestSettings(t, map[string]any{"node_rank_ewma_half_life_seconds": tt.halfLife})
			n := database.Node{LatencyEWMA: tt.prev}
			ApplyNodeLatency(&n, tt.sample)
			if n.LatencyMs == nil || *n.LatencyMs != tt.sample {
				t.Fatalf("LatencyMs = %v, want %v", n.LatencyMs, tt.sample)
			}
			if n.LatencyEWMA == nil || absDiff(*n.LatencyEWMA, tt.want) > 1e-9 {
				t.Fatalf("LatencyEWMA = %v, want %v", n.LatencyEWMA, tt.want)
			}
		})
	}
}

func absDiff(a, b float64) float64 {
	if a > b {
		return a - b
	}
	return b - a
}

func TestProbeURLForNode(t *testing.T) {
	db := newProbeDB(t)
	node := seedProbeNode(t, db, database.Node{URL: "http://n1:1", Type: "http"})
	lonely := seedProbeNode(t, db, database.Node{URL: "http://n2:1", Type: "http"})

	setTestSettings(t, map[string]any{})
	if got := ProbeURLForNode(db, node.ID); got != defaultNodeProbeURL {
		t.Fatalf("built-in default = %q, want %q", got, defaultNodeProbeURL)
	}

	setTestSettings(t, map[string]any{"node_default_probe_url": "  "})
	if got := ProbeURLForNode(db, node.ID); got != defaultNodeProbeURL {
		t.Fatalf("blank setting must fall back to the built-in, got %q", got)
	}

	setTestSettings(t, map[string]any{"node_default_probe_url": " https://setting.example/health "})
	if got := ProbeURLForNode(db, node.ID); got != "https://setting.example/health" {
		t.Fatalf("setting default = %q", got)
	}

	blank := "   "
	g1 := database.NodeGroup{Name: "g1", ProbeIntervalSeconds: 60, ProbeURL: &blank}
	db.Create(&g1)
	db.Create(&database.NodeGroupMember{GroupID: g1.ID, NodeID: node.ID, Weight: 1})
	if got := ProbeURLForNode(db, node.ID); got != "https://setting.example/health" {
		t.Fatalf("a blank group probe url must be ignored, got %q", got)
	}

	late := "https://late.example/"
	g3 := database.NodeGroup{Name: "g3", ProbeIntervalSeconds: 60, ProbeURL: &late}
	db.Create(&g3)
	db.Create(&database.NodeGroupMember{GroupID: g3.ID, NodeID: node.ID, Weight: 1})
	if got := ProbeURLForNode(db, node.ID); got != late {
		t.Fatalf("group probe url = %q, want %q", got, late)
	}

	early := " https://early.example/ping "
	g2 := database.NodeGroup{Name: "g2", ProbeIntervalSeconds: 60, ProbeURL: &early}
	db.Create(&g2)
	db.Create(&database.NodeGroupMember{GroupID: g2.ID, NodeID: node.ID, Weight: 1})
	if got := ProbeURLForNode(db, node.ID); got != late {
		t.Fatalf("the lowest group id with a url wins (g3 was created before g2 but g2.id > g3.id), got %q", got)
	}

	if got := ProbeURLForNode(db, lonely.ID); got != "https://setting.example/health" {
		t.Fatalf("a node outside any group uses the setting, got %q", got)
	}
}

func TestProbeNodeAnyHTTPStatusIsOK(t *testing.T) {
	for _, status := range []int{200, 204, 301, 401, 403, 404, 429, 500, 503} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
				_, _ = w.Write([]byte("body"))
			}))
			defer srv.Close()
			setTestSettings(t, map[string]any{"node_default_probe_url": srv.URL, "node_probe_timeout_seconds": 5})
			db := newProbeDB(t)
			n := seedProbeNode(t, db, database.Node{URL: "", Type: "direct"})

			res := ProbeNode(context.Background(), db, &n, probeTestSecret)
			if !res.OK || res.Error != nil {
				t.Fatalf("status %d must count as OK, got %+v", status, res)
			}
			if res.StatusCode == nil || *res.StatusCode != status {
				t.Fatalf("StatusCode = %v, want %d", res.StatusCode, status)
			}
			if res.URL != srv.URL {
				t.Fatalf("URL = %q, want %q", res.URL, srv.URL)
			}
			if res.LatencyMs == nil || *res.LatencyMs <= 0 {
				t.Fatalf("latency not reported: %+v", res)
			}
			if n.LastCheckedAt == nil || n.LatencyMs == nil || n.LatencyEWMA == nil {
				t.Fatalf("node not updated: %+v", n)
			}

			samples := readSamples(db)
			if len(samples) != 1 {
				t.Fatalf("samples = %d, want 1", len(samples))
			}
			s := samples[0]
			if !s.Success || s.Source != "probe" || s.NodeID != n.ID || s.StatusCode == nil || *s.StatusCode != status ||
				s.LatencyMs == nil || s.Error != nil {
				t.Fatalf("sample = %+v", s)
			}
		})
	}
}

func TestProbeNodeUnreachable(t *testing.T) {
	setTestSettings(t, map[string]any{"node_default_probe_url": "http://127.0.0.1:1/", "node_probe_timeout_seconds": 2})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "", Type: "direct"})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if res.OK {
		t.Fatalf("an unreachable target must fail: %+v", res)
	}
	if res.Error == nil || *res.Error == "" {
		t.Fatalf("error not reported: %+v", res)
	}
	if res.StatusCode != nil {
		t.Fatalf("StatusCode = %d, want nil", *res.StatusCode)
	}
	if n.LastCheckedAt == nil {
		t.Fatal("LastCheckedAt must be set on failure too")
	}
	if n.LatencyEWMA != nil {
		t.Fatalf("a failed probe must not feed the latency ewma: %v", *n.LatencyEWMA)
	}

	samples := readSamples(db)
	if len(samples) != 1 {
		t.Fatalf("samples = %d, want 1", len(samples))
	}
	s := samples[0]
	if s.Success || s.StatusCode != nil || s.Error == nil || !strings.Contains(*s.Error, "127.0.0.1:1") {
		t.Fatalf("failure sample = %+v", s)
	}
}

func TestProbeNodeTruncatesLongErrorInSample(t *testing.T) {
	setTestSettings(t, map[string]any{"node_default_probe_url": "http://127.0.0.1:1/" + strings.Repeat("a", 400), "node_probe_timeout_seconds": 2})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "", Type: "direct"})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if res.OK || res.Error == nil || len(*res.Error) <= 255 {
		t.Fatalf("test setup should produce a long error, got %+v", res)
	}
	s := readSamples(db)[0]
	if s.Error == nil || len(*s.Error) != 255 {
		t.Fatalf("sample error length = %v, want 255", s.Error)
	}
}

func TestProbeNodeLatencyBlendsIntoEWMA(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer srv.Close()
	setTestSettings(t, map[string]any{"node_default_probe_url": srv.URL, "node_rank_ewma_half_life_seconds": 60})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "", Type: "direct", LatencyEWMA: f64(10000)})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if !res.OK || res.LatencyMs == nil {
		t.Fatalf("probe failed: %+v", res)
	}
	want := 0.5*(*res.LatencyMs) + 0.5*10000
	if n.LatencyEWMA == nil || absDiff(*n.LatencyEWMA, want) > 1e-6 {
		t.Fatalf("ewma = %v, want %v", n.LatencyEWMA, want)
	}
}

func TestProbeNodeUsesGroupProbeURL(t *testing.T) {
	var mu sync.Mutex
	var hits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits = append(hits, r.URL.Path)
		mu.Unlock()
	}))
	defer srv.Close()
	setTestSettings(t, map[string]any{"node_default_probe_url": "http://127.0.0.1:1/unused"})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "", Type: "direct"})
	groupURL := srv.URL + "/group-probe"
	g := database.NodeGroup{Name: "g", ProbeIntervalSeconds: 60, ProbeURL: &groupURL}
	db.Create(&g)
	db.Create(&database.NodeGroupMember{GroupID: g.ID, NodeID: n.ID, Weight: 1})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if !res.OK || res.URL != groupURL {
		t.Fatalf("res = %+v", res)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(hits) != 1 || hits[0] != "/group-probe" {
		t.Fatalf("hits = %v", hits)
	}
}

func TestProbeNodeThroughHTTPProxy(t *testing.T) {
	var gotURL, gotHost string
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotURL, gotHost = r.URL.String(), r.Host
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer proxySrv.Close()
	setTestSettings(t, map[string]any{"node_default_probe_url": "http://probe-target.invalid/v1/models"})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: proxySrv.URL, Type: "http"})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if !res.OK || res.StatusCode == nil || *res.StatusCode != 401 {
		t.Fatalf("res = %+v", res)
	}
	if gotURL != "http://probe-target.invalid/v1/models" || gotHost != "probe-target.invalid" {
		t.Fatalf("proxy saw url=%q host=%q, the probe did not go through the node", gotURL, gotHost)
	}
}

func TestProbeNodeThroughAgent(t *testing.T) {
	const token = "agent-token-xyz"
	var mu sync.Mutex
	var gotAuth, gotUpstream, gotMethod string
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotAuth, gotUpstream, gotMethod = r.Header.Get("Authorization"), r.Header.Get("X-VS-Upstream-URL"), r.Method
		mu.Unlock()
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer agent.Close()
	setTestSettings(t, map[string]any{"node_default_probe_url": "https://upstream.example/models"})
	db := newProbeDB(t)
	ct, err := cryptoutil.EncryptSecret(token, probeTestSecret)
	if err != nil {
		t.Fatal(err)
	}
	n := seedProbeNode(t, db, database.Node{
		URL: "http+agent://" + strings.TrimPrefix(agent.URL, "http://"), Type: "agent", TokenCiphertext: &ct,
	})

	res := ProbeNode(context.Background(), db, &n, probeTestSecret)
	if !res.OK || res.StatusCode == nil || *res.StatusCode != 500 {
		t.Fatalf("res = %+v", res)
	}
	mu.Lock()
	defer mu.Unlock()
	if gotAuth != "Bearer "+token || gotUpstream != "https://upstream.example/models" || gotMethod != http.MethodGet {
		t.Fatalf("agent saw auth=%q upstream=%q method=%q", gotAuth, gotUpstream, gotMethod)
	}
}

func TestEgressFromNodeAgentRewritesScheme(t *testing.T) {
	ct, _ := cryptoutil.EncryptSecret("tok", probeTestSecret)
	tests := []struct {
		url  string
		want string
	}{
		{"http+agent://10.0.0.1:9000", "http://10.0.0.1:9000"},
		{"https+agent://agent.example.com", "https://agent.example.com"},
	}
	for _, tt := range tests {
		n := database.Node{ID: 3, URL: tt.url, Type: "agent", TokenCiphertext: &ct}
		e := EgressFromNode(nil, &n, probeTestSecret)
		if e.NodeKind != "agent" || e.AgentURL != tt.want || e.AgentToken != "tok" || e.NodeID != 3 {
			t.Fatalf("EgressFromNode(%q) = %+v", tt.url, e)
		}
	}
}

func TestNodeProbeResultJSONShape(t *testing.T) {
	code := 401
	raw, err := json.Marshal(NodeProbeResult{OK: true, URL: "u", StatusCode: &code})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for _, k := range []string{"ok", "url", "status_code", "latency_ms", "error"} {
		if _, ok := m[k]; !ok {
			t.Fatalf("key %q missing from %s", k, raw)
		}
	}
}

func TestTruncateRunes(t *testing.T) {
	tests := []struct {
		name string
		in   string
		n    int
		want string
	}{
		{"shorter", "abc", 5, "abc"},
		{"exact", "abc", 3, "abc"},
		{"ascii cut", "abcdef", 3, "abc"},
		{"zero", "abc", 0, ""},
		{"empty", "", 3, ""},
		{"multi-byte cut keeps whole characters", "代理节点失败", 3, "代理节"},
		{"multi-byte exact", "代理节点", 4, "代理节点"},
		{"mixed", "a代b理c", 4, "a代b理"},
		{"emoji", "😀😀😀", 2, "😀😀"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := TruncateRunes(tt.in, tt.n)
			if got != tt.want {
				t.Fatalf("TruncateRunes(%q, %d) = %q, want %q", tt.in, tt.n, got, tt.want)
			}
			if !utf8.ValidString(got) {
				t.Fatalf("result %q is not valid UTF-8", got)
			}
		})
	}
}

func TestSaveNodeProbeWritesOnlyProbeColumns(t *testing.T) {
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http", Weight: 1})
	stale := n

	db.Model(&database.Node{}).Where("id = ?", n.ID).Updates(map[string]any{"weight": 9, "note": "edited meanwhile", "url": "http://b:2"})

	now := time.Now().UTC()
	reason := "probe failed"
	stale.LastCheckedAt, stale.LatencyMs, stale.LatencyEWMA = &now, f64(12), f64(15)
	stale.Status, stale.FailedCount, stale.DisabledReason = "disabled", 4, &reason
	if err := SaveNodeProbe(db, &stale); err != nil {
		t.Fatal(err)
	}

	var got database.Node
	db.Select("id", "url", "weight", "note", "status", "failed_count", "disabled_reason", "latency_ms", "latency_ewma").First(&got, n.ID)
	if got.Status != "disabled" || got.FailedCount != 4 || got.DisabledReason == nil || *got.DisabledReason != reason ||
		got.LatencyMs == nil || *got.LatencyMs != 12 || got.LatencyEWMA == nil || *got.LatencyEWMA != 15 {
		t.Fatalf("probe columns not saved: %+v", got)
	}
	if got.Weight != 9 || got.Note == nil || *got.Note != "edited meanwhile" || got.URL != "http://b:2" {
		t.Fatalf("concurrent edits were overwritten: %+v", got)
	}

	revived := got
	revived.Status, revived.FailedCount, revived.DisabledReason = "active", 0, nil
	if err := SaveNodeProbe(db, &revived); err != nil {
		t.Fatal(err)
	}
	db.Select("id", "status", "failed_count", "disabled_reason").First(&got, n.ID)
	if got.Status != "active" || got.FailedCount != 0 || got.DisabledReason != nil {
		t.Fatalf("zero values and nil must be written too: %+v", got)
	}
}

func newHealthDispatcher(db *gorm.DB, ctx context.Context) *Dispatcher {
	return NewDispatcher(&DispatchRequest{DB: db, Ctx: ctx})
}

// SQLite cannot scan the timestamptz column back, so the success path (which
// reads the row) needs last_checked_at cleared first; PostgreSQL has no such limit.
func clearLastChecked(db *gorm.DB, id int) {
	db.Model(&database.Node{}).Where("id = ?", id).Update("last_checked_at", nil)
}

func loadHealthNode(t *testing.T, db *gorm.DB, id int) database.Node {
	t.Helper()
	var n database.Node
	if err := db.Select("id", "enabled", "status", "failed_count", "disabled_reason", "latency_ms", "latency_ewma").First(&n, id).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRecordNodeHealthAutoDisablesAfterMaxFailures(t *testing.T) {
	setTestSettings(t, map[string]any{"max_proxy_failures": 3})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http"})
	d := newHealthDispatcher(db, context.Background())

	for i := 1; i <= 2; i++ {
		d.recordNodeHealth(n.ID, false, 0)
		got := loadHealthNode(t, db, n.ID)
		if got.FailedCount != i || got.Status != "active" {
			t.Fatalf("after %d failures: %+v", i, got)
		}
	}
	d.recordNodeHealth(n.ID, false, 0)
	got := loadHealthNode(t, db, n.ID)
	if got.FailedCount != 3 || got.Status != "disabled" || got.DisabledReason == nil || !strings.Contains(*got.DisabledReason, "3 consecutive") {
		t.Fatalf("third failure must disable the node: %+v", got)
	}
	if !got.Enabled {
		t.Fatal("auto-disable must not flip the operator's enabled switch")
	}

	samples := readSamples(db)
	if len(samples) != 3 {
		t.Fatalf("samples = %d, want 3", len(samples))
	}
	for _, s := range samples {
		if s.Success || s.Source != "request" || s.NodeID != n.ID {
			t.Fatalf("sample = %+v", s)
		}
	}
}

func TestRecordNodeHealthSuccessResetsAndRevives(t *testing.T) {
	setTestSettings(t, map[string]any{"max_proxy_failures": 3})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http"})
	d := newHealthDispatcher(db, context.Background())

	d.recordNodeHealth(n.ID, false, 0)
	d.recordNodeHealth(n.ID, false, 0)
	clearLastChecked(db, n.ID)
	d.recordNodeHealth(n.ID, true, 80)
	got := loadHealthNode(t, db, n.ID)
	if got.FailedCount != 0 || got.Status != "active" || got.LatencyMs == nil || *got.LatencyMs != 80 ||
		got.LatencyEWMA == nil || *got.LatencyEWMA != 80 {
		t.Fatalf("success must reset failures and record latency: %+v", got)
	}

	for i := 0; i < 3; i++ {
		d.recordNodeHealth(n.ID, false, 0)
	}
	if got := loadHealthNode(t, db, n.ID); got.Status != "disabled" {
		t.Fatalf("setup failed, status = %s", got.Status)
	}
	clearLastChecked(db, n.ID)
	d.recordNodeHealth(n.ID, true, 40)
	got = loadHealthNode(t, db, n.ID)
	if got.Status != "active" || got.DisabledReason != nil || got.FailedCount != 0 {
		t.Fatalf("a successful request must revive an enabled node: %+v", got)
	}

	db.Model(&database.Node{}).Where("id = ?", n.ID).Updates(map[string]any{"enabled": false, "status": "disabled"})
	clearLastChecked(db, n.ID)
	d.recordNodeHealth(n.ID, true, 40)
	if got := loadHealthNode(t, db, n.ID); got.Status != "disabled" {
		t.Fatalf("an operator-disabled node must stay disabled, status = %s", got.Status)
	}
}

func TestRecordNodeHealthLimitZeroNeverAutoDisables(t *testing.T) {
	setTestSettings(t, map[string]any{"max_proxy_failures": 0})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http"})
	d := newHealthDispatcher(db, context.Background())
	for i := 0; i < 5; i++ {
		d.recordNodeHealth(n.ID, false, 0)
	}
	got := loadHealthNode(t, db, n.ID)
	if got.FailedCount != 5 || got.Status != "active" {
		t.Fatalf("limit 0 means never auto-disable: %+v", got)
	}
}

func TestRecordNodeHealthIgnoresFailureWhenContextCancelled(t *testing.T) {
	setTestSettings(t, map[string]any{"max_proxy_failures": 1})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http"})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	d := newHealthDispatcher(db, ctx)

	d.recordNodeHealth(n.ID, false, 0)
	got := loadHealthNode(t, db, n.ID)
	if got.FailedCount != 0 || got.Status != "active" {
		t.Fatalf("a client-cancelled request must not count against the node: %+v", got)
	}
	if samples := readSamples(db); len(samples) != 0 {
		t.Fatalf("no sample expected, got %+v", samples)
	}

	d.recordNodeHealth(n.ID, true, 25)
	got = loadHealthNode(t, db, n.ID)
	if got.LatencyMs == nil || *got.LatencyMs != 25 {
		t.Fatalf("a success is still recorded: %+v", got)
	}
}

func TestRecordNodeHealthIgnoresNodeZero(t *testing.T) {
	db := newProbeDB(t)
	newHealthDispatcher(db, context.Background()).recordNodeHealth(0, false, 0)
	if samples := readSamples(db); len(samples) != 0 {
		t.Fatalf("samples = %+v, want none", samples)
	}
}

func TestRecordNodeHealthFailuresAreAtomicUnderConcurrency(t *testing.T) {
	setTestSettings(t, map[string]any{"max_proxy_failures": 100})
	db := newProbeDB(t)
	n := seedProbeNode(t, db, database.Node{URL: "http://a:1", Type: "http"})
	d := newHealthDispatcher(db, context.Background())

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			d.recordNodeHealth(n.ID, false, 0)
		}()
	}
	wg.Wait()
	if got := loadHealthNode(t, db, n.ID); got.FailedCount != 8 {
		t.Fatalf("failed_count = %d, want 8", got.FailedCount)
	}
}
