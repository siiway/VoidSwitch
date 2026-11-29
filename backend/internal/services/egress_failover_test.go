package services

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

const completionJSON = `{"id":"x","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`

type nodeSpec struct {
	url     string
	typ     constants.NodeType
	pinned  bool
	latency *float64
	local   *string
}

func migrateEgress(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := db.AutoMigrate(&database.Node{}, &database.NodeGroup{},
		&database.NodeGroupMember{}, &database.NodeHealthSample{}); err != nil {
		t.Fatal(err)
	}
}

func seedNodeGroup(t *testing.T, db *gorm.DB, specs []nodeSpec) (int, []int) {
	t.Helper()
	migrateEgress(t, db)
	group := database.NodeGroup{Name: "g", ProbeIntervalSeconds: 60}
	if err := db.Create(&group).Error; err != nil {
		t.Fatal(err)
	}
	ids := make([]int, 0, len(specs))
	for _, s := range specs {
		n := database.Node{
			URL: s.url, Type: string(s.typ), LocalAddress: s.local, Enabled: true,
			Status: string(constants.NodeStatusActive), Weight: 1, LatencyEWMA: s.latency,
		}
		if err := db.Create(&n).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&database.NodeGroupMember{GroupID: group.ID, NodeID: n.ID, Pinned: s.pinned, Weight: 1}).Error; err != nil {
			t.Fatal(err)
		}
		ids = append(ids, n.ID)
	}
	return group.ID, ids
}

func deadProxyURL(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	return "http://" + addr
}

func proxyServer(t *testing.T, hits *atomic.Int32, status int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if status != http.StatusOK {
			w.WriteHeader(status)
			w.Write([]byte(`{"error":{"message":"boom"}}`))
			return
		}
		w.Write([]byte(completionJSON))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestResolveEgressRoutes(t *testing.T) {
	slow, mid, fast := f64(300), f64(120), f64(10)
	local := "10.0.0.1"

	tests := []struct {
		name     string
		settings map[string]any
		specs    []nodeSpec
		noGroup  bool
		want     []string
	}{
		{
			name:     "ranked by score",
			settings: map[string]any{},
			specs: []nodeSpec{
				{url: "http://slow:1", typ: constants.NodeTypeHTTP, latency: slow},
				{url: "http://fast:1", typ: constants.NodeTypeHTTP, latency: fast},
				{url: "http://mid:1", typ: constants.NodeTypeHTTP, latency: mid},
			},
			want: []string{"http://fast:1", "http://mid:1", "http://slow:1"},
		},
		{
			name:     "pinned first",
			settings: map[string]any{},
			specs: []nodeSpec{
				{url: "http://fast:1", typ: constants.NodeTypeHTTP, latency: fast},
				{url: "http://slow:1", typ: constants.NodeTypeHTTP, latency: slow, pinned: true},
				{url: "http://mid:1", typ: constants.NodeTypeHTTP, latency: mid},
			},
			want: []string{"http://slow:1", "http://fast:1", "http://mid:1"},
		},
		{
			name:     "default cap is three",
			settings: map[string]any{},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
				{url: "http://c:1", typ: constants.NodeTypeHTTP, latency: f64(3)},
				{url: "http://d:1", typ: constants.NodeTypeHTTP, latency: f64(4)},
			},
			want: []string{"http://a:1", "http://b:1", "http://c:1"},
		},
		{
			name:     "cap of two",
			settings: map[string]any{"network_max_attempts": float64(2)},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
				{url: "http://c:1", typ: constants.NodeTypeHTTP, latency: f64(3)},
			},
			want: []string{"http://a:1", "http://b:1"},
		},
		{
			name:     "cap of one",
			settings: map[string]any{"network_max_attempts": float64(1)},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
			},
			want: []string{"http://a:1"},
		},
		{
			name:     "non positive cap behaves as one",
			settings: map[string]any{"network_max_attempts": float64(0)},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
			},
			want: []string{"http://a:1"},
		},
		{
			name:     "cap above group size",
			settings: map[string]any{"network_max_attempts": float64(10)},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
			},
			want: []string{"http://a:1", "http://b:1"},
		},
		{
			name:     "duplicate direct addresses collapse",
			settings: map[string]any{},
			specs: []nodeSpec{
				{url: "direct://one", typ: constants.NodeTypeDirect, latency: f64(1)},
				{url: "direct://two", typ: constants.NodeTypeDirect, latency: f64(2)},
				{url: "http://p:1", typ: constants.NodeTypeHTTP, latency: f64(3)},
			},
			want: []string{"", "http://p:1"},
		},
		{
			name:     "same node kind with different local address is distinct",
			settings: map[string]any{},
			specs: []nodeSpec{
				{url: "direct://one", typ: constants.NodeTypeDirect, latency: f64(1)},
				{url: "http://p:1", typ: constants.NodeTypeHTTP, latency: f64(2), local: &local},
				{url: "http://p:2", typ: constants.NodeTypeHTTP, latency: f64(3), local: &local},
			},
			want: []string{"", "http://p:1", "http://p:2"},
		},
		{
			name:     "dedupe does not consume the cap",
			settings: map[string]any{"network_max_attempts": float64(2)},
			specs: []nodeSpec{
				{url: "direct://one", typ: constants.NodeTypeDirect, latency: f64(1)},
				{url: "direct://two", typ: constants.NodeTypeDirect, latency: f64(2)},
				{url: "http://p:1", typ: constants.NodeTypeHTTP, latency: f64(3)},
			},
			want: []string{"", "http://p:1"},
		},
		{
			name:     "empty group falls back to direct",
			settings: map[string]any{},
			specs:    nil,
			want:     []string{""},
		},
		{
			name:     "no default group falls back to direct",
			settings: map[string]any{},
			noGroup:  true,
			want:     []string{""},
		},
		{
			name:     "switching off without static proxy is direct",
			settings: map[string]any{"proxy_switching_enabled": false},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP},
				{url: "http://b:1", typ: constants.NodeTypeHTTP},
			},
			want: []string{""},
		},
		{
			name:     "switching off uses static proxy only",
			settings: map[string]any{"proxy_switching_enabled": false, "static_proxy_url": "socks5://static:1080"},
			specs: []nodeSpec{
				{url: "http://a:1", typ: constants.NodeTypeHTTP},
				{url: "http://b:1", typ: constants.NodeTypeHTTP},
			},
			want: []string{"socks5://static:1080"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			setTestSettings(t, tc.settings)
			db := newTestDB(t)
			provider := &database.Provider{}
			if !tc.noGroup {
				groupID, _ := seedNodeGroup(t, db, tc.specs)
				provider.NodeGroupID = &groupID
			} else {
				migrateEgress(t, db)
			}

			routes := ResolveEgressRoutes(db, provider, "sec")
			got := make([]string, len(routes))
			for i, r := range routes {
				if r.ProxyURL != nil {
					got[i] = *r.ProxyURL
				}
			}
			if fmt.Sprint(got) != fmt.Sprint(tc.want) {
				t.Fatalf("routes = %q, want %q", got, tc.want)
			}
			if first := ResolveEgress(db, provider, "sec"); first.NodeID != routes[0].NodeID || egressKey(first) != egressKey(routes[0]) {
				t.Fatalf("ResolveEgress = %+v, want first route %+v", first, routes[0])
			}
		})
	}
}

func TestResolveEgressRoutesSkipsDisabledNodes(t *testing.T) {
	setTestSettings(t, map[string]any{})
	db := newTestDB(t)
	groupID, ids := seedNodeGroup(t, db, []nodeSpec{
		{url: "http://a:1", typ: constants.NodeTypeHTTP, latency: f64(1)},
		{url: "http://b:1", typ: constants.NodeTypeHTTP, latency: f64(2)},
	})
	db.Model(&database.Node{}).Where("id = ?", ids[0]).Update("status", string(constants.NodeStatusDisabled))

	routes := ResolveEgressRoutes(db, &database.Provider{NodeGroupID: &groupID}, "sec")
	if len(routes) != 1 || routes[0].NodeID != ids[1] {
		t.Fatalf("routes = %+v, want only node %d", routes, ids[1])
	}
}

type failoverFixture struct {
	db     *gorm.DB
	cfg    *config.Settings
	ids    []int
	cancel context.CancelFunc
	ctx    context.Context
}

func newFailoverFixture(t *testing.T, settings map[string]any, specs []nodeSpec) *failoverFixture {
	t.Helper()
	setTestSettings(t, settings)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(completionJSON))
	}))
	t.Cleanup(upstream.Close)

	db := newTestDB(t)
	const secret = "sec"
	seedDispatch(t, db, upstream.URL, secret)
	groupID, ids := seedNodeGroup(t, db, specs)
	db.Model(&database.Provider{}).Where("slug = ?", "mock").Update("node_group_id", groupID)

	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	return &failoverFixture{db: db, cfg: cfg, ids: ids, ctx: ctx, cancel: cancel}
}

func (f *failoverFixture) dispatch() (*Dispatcher, *DispatchResult, error) {
	req := attemptDispatchReq(f.db, f.cfg, false, false)
	req.Ctx = f.ctx
	d := NewDispatcher(req)
	res, err := d.Do()
	return d, res, err
}

func (f *failoverFixture) node(t *testing.T, id int) database.Node {
	t.Helper()
	var n database.Node
	if err := f.db.Select("id", "failed_count", "status").First(&n, id).Error; err != nil {
		t.Fatal(err)
	}
	return n
}

func (f *failoverFixture) samples(id int) int64 {
	var n int64
	f.db.Model(&database.NodeHealthSample{}).Where("node_id = ?", id).Count(&n)
	return n
}

func TestDispatchFailsOverToNextNode(t *testing.T) {
	var hitsB atomic.Int32
	good := proxyServer(t, &hitsB, http.StatusOK)

	tests := []struct {
		name     string
		second   func() nodeSpec
		wantType string
		wantURL  *string
	}{
		{
			name: "working http proxy",
			second: func() nodeSpec {
				return nodeSpec{url: good.URL, typ: constants.NodeTypeHTTP, latency: f64(50)}
			},
			wantType: "proxy",
			wantURL:  &good.URL,
		},
		{
			name: "direct node",
			second: func() nodeSpec {
				return nodeSpec{url: "direct://b", typ: constants.NodeTypeDirect, latency: f64(50)}
			},
			wantType: "direct",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			hitsB.Store(0)
			dead := deadProxyURL(t)
			f := newFailoverFixture(t, map[string]any{}, []nodeSpec{
				{url: dead, typ: constants.NodeTypeHTTP, latency: f64(1)},
				tc.second(),
			})

			d, res, err := f.dispatch()
			if err != nil {
				t.Fatalf("dispatch: %v", err)
			}
			if res == nil {
				t.Fatal("no result")
			}
			attempts := d.Attempts()
			if len(attempts) != 1 {
				t.Fatalf("recorded %d attempts, want 1", len(attempts))
			}
			rec := attempts[0]
			if len(rec.NetworkAttempts) != 2 {
				t.Fatalf("network attempts = %d, want 2: %+v", len(rec.NetworkAttempts), rec.NetworkAttempts)
			}
			first, second := rec.NetworkAttempts[0], rec.NetworkAttempts[1]
			if first.Attempt != 1 || second.Attempt != 2 {
				t.Fatalf("attempt numbers = %d,%d", first.Attempt, second.Attempt)
			}
			if first.Error == nil || first.StatusCode != nil {
				t.Fatalf("first attempt = %+v, want an error and no status", first)
			}
			if first.NodeID == nil || *first.NodeID != f.ids[0] || first.RouteType == nil || *first.RouteType != "proxy" {
				t.Fatalf("first attempt identity = %+v", first)
			}
			if first.DurationMs == nil {
				t.Fatal("first attempt has no duration")
			}
			if second.Error != nil || second.StatusCode == nil || *second.StatusCode != http.StatusOK {
				t.Fatalf("second attempt = %+v, want status 200 and no error", second)
			}
			if second.NodeID == nil || *second.NodeID != f.ids[1] || second.RouteType == nil || *second.RouteType != tc.wantType {
				t.Fatalf("second attempt identity = %+v", second)
			}
			if rec.RouteType == nil || *rec.RouteType != tc.wantType {
				t.Fatalf("rec.RouteType = %v, want %s", rec.RouteType, tc.wantType)
			}
			if tc.wantURL == nil && rec.ProxyURL != nil {
				t.Fatalf("rec.ProxyURL = %q, want nil", *rec.ProxyURL)
			}
			if tc.wantURL != nil && (rec.ProxyURL == nil || *rec.ProxyURL != *tc.wantURL) {
				t.Fatalf("rec.ProxyURL = %v, want %s", rec.ProxyURL, *tc.wantURL)
			}
			if rec.Error != nil || rec.NetworkError {
				t.Fatalf("a recovered attempt must not stay flagged: error=%v network=%v", rec.Error, rec.NetworkError)
			}
			if rec.StatusCode == nil || *rec.StatusCode != http.StatusOK {
				t.Fatalf("rec.StatusCode = %v, want 200", rec.StatusCode)
			}

			a, b := f.node(t, f.ids[0]), f.node(t, f.ids[1])
			if a.FailedCount != 1 {
				t.Fatalf("node A failed_count = %d, want 1", a.FailedCount)
			}
			if b.FailedCount != 0 || b.Status != string(constants.NodeStatusActive) {
				t.Fatalf("node B not healthy: %+v", b)
			}
			var failed, ok int64
			f.db.Model(&database.NodeHealthSample{}).Where("node_id = ? AND success = ?", f.ids[0], false).Count(&failed)
			f.db.Model(&database.NodeHealthSample{}).Where("node_id = ? AND success = ?", f.ids[1], true).Count(&ok)
			if failed != 1 || ok != 1 {
				t.Fatalf("health samples failed=%d ok=%d, want 1/1", failed, ok)
			}
		})
	}
}

func TestDispatchAllRoutesDead(t *testing.T) {
	tests := []struct {
		name  string
		nodes int
		limit any
		want  int
	}{
		{"cap below routes", 4, float64(2), 2},
		{"default cap", 4, nil, 3},
		{"routes below cap", 2, float64(5), 2},
		{"single attempt", 3, float64(1), 1},
		{"single node", 1, nil, 1},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			settings := map[string]any{"max_proxy_failures": float64(100)}
			if tc.limit != nil {
				settings["network_max_attempts"] = tc.limit
			}
			specs := make([]nodeSpec, tc.nodes)
			for i := range specs {
				specs[i] = nodeSpec{url: deadProxyURL(t), typ: constants.NodeTypeHTTP, latency: f64(float64(i + 1))}
			}
			f := newFailoverFixture(t, settings, specs)

			d, res, err := f.dispatch()
			if err == nil || res != nil {
				t.Fatalf("expected failure, got res=%v err=%v", res, err)
			}
			attempts := d.Attempts()
			if len(attempts) != 1 {
				t.Fatalf("recorded %d attempts, want 1", len(attempts))
			}
			rec := attempts[0]
			if len(rec.NetworkAttempts) != tc.want {
				t.Fatalf("network attempts = %d, want %d", len(rec.NetworkAttempts), tc.want)
			}
			for i, na := range rec.NetworkAttempts {
				if na.Error == nil || na.StatusCode != nil || na.DurationMs == nil {
					t.Fatalf("network attempt %d = %+v, want error, duration, no status", i, na)
				}
				if na.NodeID == nil || *na.NodeID != f.ids[i] {
					t.Fatalf("network attempt %d node = %v, want %d", i, na.NodeID, f.ids[i])
				}
			}
			if !rec.NetworkError || rec.Error == nil {
				t.Fatalf("attempt not flagged: error=%v network=%v", rec.Error, rec.NetworkError)
			}
			for i, id := range f.ids {
				want := 0
				if i < tc.want {
					want = 1
				}
				if got := f.node(t, id).FailedCount; got != want {
					t.Fatalf("node %d failed_count = %d, want %d", i, got, want)
				}
			}
		})
	}
}

func TestDispatchDoesNotRetryNetworkOnHTTPStatus(t *testing.T) {
	var hitsA, hitsB atomic.Int32
	bad := proxyServer(t, &hitsA, http.StatusInternalServerError)
	good := proxyServer(t, &hitsB, http.StatusOK)

	f := newFailoverFixture(t, map[string]any{}, []nodeSpec{
		{url: bad.URL, typ: constants.NodeTypeHTTP, latency: f64(1)},
		{url: good.URL, typ: constants.NodeTypeHTTP, latency: f64(2)},
	})

	d, res, err := f.dispatch()
	if err == nil || res != nil {
		t.Fatalf("expected the 500 to surface, got res=%v err=%v", res, err)
	}
	if hitsB.Load() != 0 {
		t.Fatalf("second node was hit %d times, want 0", hitsB.Load())
	}
	if hitsA.Load() != 1 {
		t.Fatalf("first node was hit %d times, want 1", hitsA.Load())
	}
	attempts := d.Attempts()
	if len(attempts) != 1 {
		t.Fatalf("recorded %d attempts, want 1", len(attempts))
	}
	rec := attempts[0]
	if len(rec.NetworkAttempts) != 1 {
		t.Fatalf("network attempts = %d, want 1", len(rec.NetworkAttempts))
	}
	na := rec.NetworkAttempts[0]
	if na.StatusCode == nil || *na.StatusCode != http.StatusInternalServerError || na.Error != nil {
		t.Fatalf("network attempt = %+v, want status 500 without error", na)
	}
	if rec.NetworkError {
		t.Fatal("an HTTP status must not be flagged as a network error")
	}
	a, b := f.node(t, f.ids[0]), f.node(t, f.ids[1])
	if a.FailedCount != 0 || b.FailedCount != 0 || f.samples(f.ids[0]) != 1 || f.samples(f.ids[1]) != 0 {
		t.Fatalf("node health touched: a=%+v b=%+v", a, b)
	}
}

func TestDispatchCancelledContextStopsNetworkFailover(t *testing.T) {
	var hitsB atomic.Int32
	good := proxyServer(t, &hitsB, http.StatusOK)

	var f *failoverFixture
	hijacker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.cancel()
		conn, _, err := w.(http.Hijacker).Hijack()
		if err == nil {
			conn.Close()
		}
	}))
	t.Cleanup(hijacker.Close)

	f = newFailoverFixture(t, map[string]any{}, []nodeSpec{
		{url: hijacker.URL, typ: constants.NodeTypeHTTP, latency: f64(1)},
		{url: good.URL, typ: constants.NodeTypeHTTP, latency: f64(2)},
	})

	d, res, err := f.dispatch()
	if err == nil || res != nil {
		t.Fatalf("expected failure, got res=%v err=%v", res, err)
	}
	if hitsB.Load() != 0 {
		t.Fatalf("second node was hit %d times after cancellation", hitsB.Load())
	}
	attempts := d.Attempts()
	if len(attempts) != 1 {
		t.Fatalf("recorded %d attempts, want 1", len(attempts))
	}
	if n := len(attempts[0].NetworkAttempts); n != 1 {
		t.Fatalf("network attempts = %d, want 1", n)
	}
	if attempts[0].NetworkAttempts[0].Error == nil {
		t.Fatal("cancelled attempt has no error recorded")
	}
	if got := f.node(t, f.ids[0]).FailedCount; got != 0 {
		t.Fatalf("a cancelled caller was held against the node: failed_count = %d", got)
	}
	if f.samples(f.ids[0]) != 0 || f.samples(f.ids[1]) != 0 {
		t.Fatal("node health was recorded for a cancelled caller")
	}
}

func connectRejectingProxy(t *testing.T, hits *atomic.Int32, reason string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		conn, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		fmt.Fprintf(conn, "HTTP/1.1 502 %s\r\nContent-Length: 0\r\n\r\n", reason)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestDispatchHeaderTimeoutIsNotRetried(t *testing.T) {
	tests := []struct {
		name         string
		reason       string
		wantNetwork  int
		wantHitsB    int32
		wantFailedA  int
		wantSamples  int64
		wantSamplesB int64
	}{
		{"timeout awaiting response headers", "timeout awaiting response headers", 1, 0, 0, 0, 0},
		{"other network error fails over", "Bad Gateway", 2, 1, 1, 1, 1},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var hitsA, hitsB atomic.Int32
			a := connectRejectingProxy(t, &hitsA, tc.reason)
			b := connectRejectingProxy(t, &hitsB, tc.reason)
			f := newFailoverFixture(t, map[string]any{"max_proxy_failures": float64(100)}, []nodeSpec{
				{url: a.URL, typ: constants.NodeTypeHTTP, latency: f64(1)},
				{url: b.URL, typ: constants.NodeTypeHTTP, latency: f64(2)},
			})
			f.db.Model(&database.Provider{}).Where("slug = ?", "mock").Update("base_url", "https://upstream.invalid")

			d, res, err := f.dispatch()
			if err == nil || res != nil {
				t.Fatalf("expected failure, got res=%v err=%v", res, err)
			}
			rec := d.Attempts()[0]
			if len(rec.NetworkAttempts) != tc.wantNetwork {
				t.Fatalf("network attempts = %d, want %d", len(rec.NetworkAttempts), tc.wantNetwork)
			}
			if !rec.NetworkError || rec.Error == nil {
				t.Fatalf("attempt not flagged: error=%v network=%v", rec.Error, rec.NetworkError)
			}
			if hitsA.Load() != 1 || hitsB.Load() != tc.wantHitsB {
				t.Fatalf("hits a=%d b=%d, want 1/%d", hitsA.Load(), hitsB.Load(), tc.wantHitsB)
			}
			if got := f.node(t, f.ids[0]).FailedCount; got != tc.wantFailedA {
				t.Fatalf("node A failed_count = %d, want %d", got, tc.wantFailedA)
			}
			if f.samples(f.ids[0]) != tc.wantSamples || f.samples(f.ids[1]) != tc.wantSamplesB {
				t.Fatalf("samples a=%d b=%d, want %d/%d", f.samples(f.ids[0]), f.samples(f.ids[1]), tc.wantSamples, tc.wantSamplesB)
			}
		})
	}
}

func TestDispatchLocalSendErrorDoesNotRetryOrBlameNode(t *testing.T) {
	var hitsB atomic.Int32
	good := proxyServer(t, &hitsB, http.StatusOK)
	f := newFailoverFixture(t, map[string]any{}, []nodeSpec{
		{url: deadProxyURL(t), typ: constants.NodeTypeHTTP, latency: f64(1)},
		{url: good.URL, typ: constants.NodeTypeHTTP, latency: f64(2)},
	})
	f.db.Model(&database.Provider{}).Where("slug = ?", "mock").Update("base_url", "http://[::1")

	d, res, err := f.dispatch()
	if err == nil || res != nil {
		t.Fatalf("expected failure, got res=%v err=%v", res, err)
	}
	rec := d.Attempts()[0]
	if len(rec.NetworkAttempts) != 1 || rec.NetworkAttempts[0].Error == nil {
		t.Fatalf("network attempts = %+v, want one failed", rec.NetworkAttempts)
	}
	if rec.NetworkError {
		t.Fatal("a local build failure must not be flagged as a network error")
	}
	if hitsB.Load() != 0 || f.node(t, f.ids[0]).FailedCount != 0 || f.samples(f.ids[0]) != 0 {
		t.Fatal("node was retried or blamed for a local failure")
	}
}

func agentServer(t *testing.T, hits *atomic.Int32, upstream *atomic.Value) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		upstream.Store(r.Header.Get("X-VS-Upstream-URL"))
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(completionJSON))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestDispatchAgentRouteRecordsNodeHealth(t *testing.T) {
	var hits atomic.Int32
	var seenUpstream atomic.Value
	agent := agentServer(t, &hits, &seenUpstream)
	f := newFailoverFixture(t, map[string]any{}, []nodeSpec{
		{url: "http+agent://" + agent.Listener.Addr().String(), typ: constants.NodeTypeAgent, latency: f64(1)},
	})
	f.db.Model(&database.Node{}).Where("id = ?", f.ids[0]).Update("failed_count", 2)

	d, res, err := f.dispatch()
	if err != nil || res == nil {
		t.Fatalf("dispatch: res=%v err=%v", res, err)
	}
	if hits.Load() != 1 || seenUpstream.Load() == nil || seenUpstream.Load().(string) == "" {
		t.Fatalf("agent hits=%d upstream=%v", hits.Load(), seenUpstream.Load())
	}
	rec := d.Attempts()[0]
	if rec.RouteType == nil || *rec.RouteType != "agent" || len(rec.NetworkAttempts) != 1 {
		t.Fatalf("rec = route %v, network %+v", rec.RouteType, rec.NetworkAttempts)
	}
	na := rec.NetworkAttempts[0]
	if na.StatusCode == nil || *na.StatusCode != http.StatusOK || na.Error != nil {
		t.Fatalf("network attempt = %+v", na)
	}
	if got := f.node(t, f.ids[0]).FailedCount; got != 0 {
		t.Fatalf("agent failed_count = %d, want reset to 0", got)
	}
	var ok int64
	f.db.Model(&database.NodeHealthSample{}).Where("node_id = ? AND success = ?", f.ids[0], true).Count(&ok)
	if ok != 1 {
		t.Fatalf("success samples = %d, want 1", ok)
	}
}

func TestDispatchDeadAgentFailsOverToNextNode(t *testing.T) {
	var hitsB atomic.Int32
	good := proxyServer(t, &hitsB, http.StatusOK)
	f := newFailoverFixture(t, map[string]any{"max_proxy_failures": float64(100)}, []nodeSpec{
		{url: "http+agent://" + deadProxyURL(t)[len("http://"):], typ: constants.NodeTypeAgent, latency: f64(1)},
		{url: good.URL, typ: constants.NodeTypeHTTP, latency: f64(2)},
	})

	d, res, err := f.dispatch()
	if err != nil || res == nil {
		t.Fatalf("dispatch: res=%v err=%v", res, err)
	}
	rec := d.Attempts()[0]
	if len(rec.NetworkAttempts) != 2 || rec.NetworkAttempts[0].Error == nil ||
		rec.NetworkAttempts[1].StatusCode == nil || *rec.NetworkAttempts[1].StatusCode != http.StatusOK {
		t.Fatalf("network attempts = %+v", rec.NetworkAttempts)
	}
	if rec.NetworkAttempts[0].RouteType == nil || *rec.NetworkAttempts[0].RouteType != "agent" {
		t.Fatalf("first route = %v, want agent", rec.NetworkAttempts[0].RouteType)
	}
	if f.node(t, f.ids[0]).FailedCount != 1 || hitsB.Load() != 1 {
		t.Fatalf("failed_count=%d hitsB=%d", f.node(t, f.ids[0]).FailedCount, hitsB.Load())
	}
}
