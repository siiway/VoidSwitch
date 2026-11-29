package handlers

import (
	"bytes"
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
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

const nodeTestSecret = "node-test-secret-key"

func nodeTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:nodes-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.Node{}, &database.NodeGroup{}, &database.NodeGroupMember{}, &database.AuditLog{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	cfg := &config.Settings{}
	cfg.Server.SecretKey = nodeTestSecret
	return &App{GDB: db, Cfg: cfg}
}

func callNodesCreate(t *testing.T, a *App, role string, body any) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/admin/nodes", bytes.NewReader(raw))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 1, Sub: "u-sub", Role: role}, Role: role})
	a.nodesCreate(c)
	c.Writer.WriteHeaderNow()
	return w
}

func TestParseNodeURL(t *testing.T) {
	tests := []struct {
		name     string
		raw      string
		wantURL  string
		wantType string
		wantTok  string
		wantCmt  string
		wantErr  bool
	}{
		{"plain http", "http://10.0.0.1:8080", "http://10.0.0.1:8080", "http", "", "", false},
		{"plain https", "https://proxy.example.com:443", "https://proxy.example.com:443", "http", "", "", false},
		{"socks5", "socks5://127.0.0.1:1080", "socks5://127.0.0.1:1080", "socks5", "", "", false},
		{"uppercase scheme", "HTTP://host:1", "HTTP://host:1", "http", "", "", false},
		{"comment", "http://10.0.0.1:8080 # hk exit", "http://10.0.0.1:8080", "http", "", "hk exit", false},
		{"comment without spaces", "socks5://h:1#tokyo", "socks5://h:1", "socks5", "", "tokyo", false},
		{"comment trimmed", "  http://h:1   #   padded comment   ", "http://h:1", "http", "", "padded comment", false},
		{"empty comment", "http://h:1 #", "http://h:1", "http", "", "", false},
		{"only first hash splits", "http://h:1 # a # b", "http://h:1", "http", "", "a # b", false},
		{"direct", "direct", "", "direct", "", "", false},
		{"direct scheme", "direct://", "", "direct", "", "", false},
		{"direct uppercase", "DIRECT", "", "direct", "", "", false},
		{"direct with comment", "direct # local", "", "direct", "", "local", false},
		{"http agent", "http+agent://10.0.0.2:9000?s3cret-token", "http+agent://10.0.0.2:9000", "agent", "s3cret-token", "", false},
		{"https agent", "https+agent://agent.example.com?tok", "https+agent://agent.example.com", "agent", "tok", "", false},
		{"agent without token", "http+agent://10.0.0.2:9000", "http+agent://10.0.0.2:9000", "agent", "", "", false},
		{"agent with comment", "https+agent://h:1?tok # edge", "https+agent://h:1", "agent", "tok", "edge", false},
		{"agent token trimmed", "http+agent://h:1? tok ", "http+agent://h:1", "agent", "tok", "", false},
		{"surrounding whitespace", "  \t http://h:1 \n", "http://h:1", "http", "", "", false},
		{"unrecognised scheme", "ftp://h:21", "", "", "", "", true},
		{"bare host", "10.0.0.1:8080", "", "", "", "", true},
		{"empty", "", "", "", "", "", true},
		{"only comment", "# nothing", "", "", "", "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotURL, gotType, gotTok, gotCmt, err := parseNodeURL(tt.raw)
			if (err != nil) != tt.wantErr {
				t.Fatalf("parseNodeURL(%q) err = %v, wantErr %v", tt.raw, err, tt.wantErr)
			}
			if tt.wantErr {
				return
			}
			if gotURL != tt.wantURL || gotType != tt.wantType || gotTok != tt.wantTok || gotCmt != tt.wantCmt {
				t.Fatalf("parseNodeURL(%q) = (%q, %q, %q, %q), want (%q, %q, %q, %q)",
					tt.raw, gotURL, gotType, gotTok, gotCmt, tt.wantURL, tt.wantType, tt.wantTok, tt.wantCmt)
			}
		})
	}
}

func TestDecodeNodeInputs(t *testing.T) {
	t.Run("urls with batch note", func(t *testing.T) {
		got := decodeNodeInputs(map[string]any{
			"urls": []any{"http://a:1", "  ", "socks5://b:2", 3},
			"note": "batch",
		})
		if len(got) != 2 {
			t.Fatalf("got %d inputs, want 2: %+v", len(got), got)
		}
		if got[0].URL != "http://a:1" || got[1].URL != "socks5://b:2" {
			t.Fatalf("unexpected urls: %+v", got)
		}
		for _, in := range got {
			if in.Note == nil || *in.Note != "batch" {
				t.Fatalf("batch note not propagated: %+v", in)
			}
		}
	})

	t.Run("urls without note", func(t *testing.T) {
		got := decodeNodeInputs(map[string]any{"urls": []any{"http://a:1"}})
		if len(got) != 1 || got[0].Note != nil {
			t.Fatalf("got %+v, want one input with no note", got)
		}
	})

	t.Run("nodes objects", func(t *testing.T) {
		got := decodeNodeInputs(map[string]any{
			"nodes": []any{
				map[string]any{"url": "http+agent://h:1", "token": "t", "note": "n", "weight": float64(5), "local_address": "1.2.3.4"},
				"not an object",
				map[string]any{"url": "http://x:1"},
			},
		})
		if len(got) != 2 {
			t.Fatalf("got %d inputs, want 2", len(got))
		}
		first := got[0]
		if first.URL != "http+agent://h:1" || first.Token != "t" || first.Note == nil || *first.Note != "n" ||
			first.Weight == nil || *first.Weight != 5 || first.LocalAddress == nil || *first.LocalAddress != "1.2.3.4" {
			t.Fatalf("first input mis-decoded: %+v", first)
		}
		if got[1].Note != nil || got[1].Weight != nil || got[1].LocalAddress != nil {
			t.Fatalf("second input should carry only a url: %+v", got[1])
		}
	})

	t.Run("single url", func(t *testing.T) {
		got := decodeNodeInputs(map[string]any{"url": "http://a:1", "token": "tk", "weight": float64(2)})
		if len(got) != 1 || got[0].URL != "http://a:1" || got[0].Token != "tk" || *got[0].Weight != 2 {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("urls wins over nodes and url", func(t *testing.T) {
		got := decodeNodeInputs(map[string]any{
			"urls": []any{"http://a:1"}, "nodes": []any{map[string]any{"url": "http://b:1"}}, "url": "http://c:1",
		})
		if len(got) != 1 || got[0].URL != "http://a:1" {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("empty body", func(t *testing.T) {
		if got := decodeNodeInputs(nil); len(got) != 0 {
			t.Fatalf("got %+v, want none", got)
		}
		if got := decodeNodeInputs(map[string]any{"urls": []any{" ", ""}}); len(got) != 0 {
			t.Fatalf("blank urls must be dropped, got %+v", got)
		}
	})
}

func decodeNodeViews(t *testing.T, w *httptest.ResponseRecorder) []map[string]any {
	t.Helper()
	var out []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("invalid JSON: %v (%s)", err, w.Body.String())
	}
	return out
}

func TestNodesCreateCommentBecomesNote(t *testing.T) {
	a := nodeTestApp(t)
	w := callNodesCreate(t, a, "owner", map[string]any{
		"urls": []string{"http://10.0.0.1:8080 # hk exit", "socks5://10.0.0.2:1080"},
		"note": "batch note",
	})
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	views := decodeNodeViews(t, w)
	if len(views) != 2 {
		t.Fatalf("created %d nodes, want 2", len(views))
	}
	if views[0]["url"] != "http://10.0.0.1:8080" || views[0]["note"] != "hk exit" {
		t.Fatalf("comment must override the batch note and stay out of the url: %v", views[0])
	}
	if views[1]["note"] != "batch note" {
		t.Fatalf("a line without a comment keeps the batch note: %v", views[1])
	}

	var rows []database.Node
	a.GDB.Order("id").Find(&rows)
	if len(rows) != 2 || rows[0].Note == nil || *rows[0].Note != "hk exit" || rows[0].Type != "http" ||
		!rows[0].Enabled || rows[0].Status != "active" || rows[0].Weight != 1 {
		t.Fatalf("persisted rows wrong: %+v", rows)
	}
}

func TestNodesCreateLongCommentTruncated(t *testing.T) {
	a := nodeTestApp(t)
	long := strings.Repeat("x", 400)
	w := callNodesCreate(t, a, "owner", map[string]any{"urls": []string{"http://h:1 # " + long}})
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	views := decodeNodeViews(t, w)
	if note, _ := views[0]["note"].(string); len(note) != 255 {
		t.Fatalf("note length = %d, want 255", len(note))
	}
}

func TestNodesCreateSkipsDuplicates(t *testing.T) {
	a := nodeTestApp(t)
	a.GDB.Create(&database.Node{URL: "http://exists:1", Type: "http", Enabled: true, Status: "active", Weight: 1})

	w := callNodesCreate(t, a, "owner", map[string]any{
		"urls": []string{"http://exists:1", "http://new:1", "http://new:1 # again", "direct", "direct://"},
	})
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	views := decodeNodeViews(t, w)
	if len(views) != 2 {
		t.Fatalf("created %d nodes, want 2 (new + direct): %v", len(views), views)
	}
	var count int64
	a.GDB.Model(&database.Node{}).Count(&count)
	if count != 3 {
		t.Fatalf("total nodes = %d, want 3", count)
	}

	w = callNodesCreate(t, a, "owner", map[string]any{"urls": []string{"http://exists:1", "http://new:1"}})
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "No new nodes") {
		t.Fatalf("all-duplicate batch should answer 400, got %d %s", w.Code, w.Body.String())
	}
}

func TestNodesCreateAgentTokenEncryptedAndMasked(t *testing.T) {
	const token = "agent-secret-token-0123456789"
	tests := []struct {
		name        string
		body        map[string]any
		wantToken   string
		ownerView   string
		wantURL     string
		wantComment string
	}{
		{
			name:      "token in url",
			body:      map[string]any{"urls": []string{"http+agent://10.0.0.5:9000?" + token + " # edge"}},
			wantToken: token, ownerView: "agent-…6789", wantURL: "http+agent://10.0.0.5:9000", wantComment: "edge",
		},
		{
			name:      "token field",
			body:      map[string]any{"nodes": []map[string]any{{"url": "https+agent://h:1", "token": token}}},
			wantToken: token, ownerView: "agent-…6789", wantURL: "https+agent://h:1",
		},
		{
			name:      "url token beats field",
			body:      map[string]any{"nodes": []map[string]any{{"url": "http+agent://h:2?urltok", "token": "fieldtok"}}},
			wantToken: "urltok", ownerView: "***", wantURL: "http+agent://h:2",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := nodeTestApp(t)
			w := callNodesCreate(t, a, "owner", tt.body)
			if w.Code != http.StatusCreated {
				t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
			}
			views := decodeNodeViews(t, w)
			if len(views) != 1 {
				t.Fatalf("created %d nodes", len(views))
			}
			if views[0]["url"] != tt.wantURL || views[0]["type"] != "agent" {
				t.Fatalf("view = %v", views[0])
			}
			if views[0]["token_preview"] != tt.ownerView {
				t.Fatalf("owner token_preview = %v, want %q", views[0]["token_preview"], tt.ownerView)
			}
			if strings.Contains(w.Body.String(), tt.wantToken) {
				t.Fatalf("response leaks the plaintext token: %s", w.Body.String())
			}
			if tt.wantComment != "" && views[0]["note"] != tt.wantComment {
				t.Fatalf("note = %v, want %q", views[0]["note"], tt.wantComment)
			}

			var row database.Node
			if err := a.GDB.First(&row).Error; err != nil {
				t.Fatal(err)
			}
			if row.TokenCiphertext == nil || *row.TokenCiphertext == "" || *row.TokenCiphertext == tt.wantToken {
				t.Fatalf("token must be stored encrypted, got %v", row.TokenCiphertext)
			}
			plain, err := cryptoutil.DecryptSecret(*row.TokenCiphertext, nodeTestSecret)
			if err != nil || plain != tt.wantToken {
				t.Fatalf("round trip = (%q, %v), want %q", plain, err, tt.wantToken)
			}
		})
	}
}

func TestNodeTokenPreviewLengthBoundary(t *testing.T) {
	a := nodeTestApp(t)
	enc := func(s string) *string {
		ct, err := cryptoutil.EncryptSecret(s, nodeTestSecret)
		if err != nil {
			t.Fatal(err)
		}
		return &ct
	}
	empty := ""
	tests := []struct {
		name  string
		node  database.Node
		owner bool
		want  *string
	}{
		{"no token", database.Node{}, true, nil},
		{"empty ciphertext", database.Node{TokenCiphertext: &empty}, true, nil},
		{"23 chars masked", database.Node{TokenCiphertext: enc(strings.Repeat("a", 23))}, true, ptrTo("***")},
		{"24 chars shows edges", database.Node{TokenCiphertext: enc("abcdef" + strings.Repeat("x", 14) + "wxyz")}, true, ptrTo("abcdef…wxyz")},
		{"long token shows edges", database.Node{TokenCiphertext: enc("abcdef" + strings.Repeat("x", 40) + "wxyz")}, true, ptrTo("abcdef…wxyz")},
		{"undecryptable", database.Node{TokenCiphertext: ptrTo("gAAAAAnot-a-real-token")}, true, ptrTo("***")},
		{"non-owner", database.Node{TokenCiphertext: enc(strings.Repeat("a", 40))}, false, ptrTo("•••")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := a.nodeTokenPreview(&tt.node, tt.owner)
			if (got == nil) != (tt.want == nil) || (got != nil && *got != *tt.want) {
				t.Fatalf("preview = %v, want %v", derefStr(got), derefStr(tt.want))
			}
		})
	}
}

func ptrTo(s string) *string { return &s }

func derefStr(s *string) string {
	if s == nil {
		return "<nil>"
	}
	return *s
}

func TestNodesCreateTokenPreviewHiddenFromAdmin(t *testing.T) {
	a := nodeTestApp(t)
	w := callNodesCreate(t, a, "admin", map[string]any{"urls": []string{"http+agent://h:1?abcdefghijklmnop"}})
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	views := decodeNodeViews(t, w)
	if views[0]["token_preview"] != "•••" {
		t.Fatalf("a non-owner must only see a placeholder, got %v", views[0]["token_preview"])
	}
}

func TestNodesCreateNonAgentHasNoTokenPreview(t *testing.T) {
	a := nodeTestApp(t)
	w := callNodesCreate(t, a, "owner", map[string]any{"urls": []string{"http://h:1"}})
	views := decodeNodeViews(t, w)
	if views[0]["token_preview"] != nil {
		t.Fatalf("token_preview = %v, want null", views[0]["token_preview"])
	}
}

func TestNodesCreateRejectsBadInput(t *testing.T) {
	tests := []struct {
		name string
		body map[string]any
		want int
	}{
		{"empty body", map[string]any{}, http.StatusUnprocessableEntity},
		{"unrecognised scheme", map[string]any{"urls": []string{"ftp://h:1"}}, http.StatusUnprocessableEntity},
		{"blank node url", map[string]any{"nodes": []map[string]any{{"url": "  "}}}, http.StatusUnprocessableEntity},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := nodeTestApp(t)
			w := callNodesCreate(t, a, "owner", tt.body)
			if w.Code != tt.want {
				t.Fatalf("status = %d, want %d (%s)", w.Code, tt.want, w.Body.String())
			}
		})
	}
}

func TestNodesCreateWeightClamped(t *testing.T) {
	a := nodeTestApp(t)
	w := callNodesCreate(t, a, "owner", map[string]any{"nodes": []map[string]any{
		{"url": "http://a:1", "weight": -4}, {"url": "http://b:1", "weight": 7}, {"url": "http://c:1"},
	}})
	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var rows []database.Node
	a.GDB.Order("id").Find(&rows)
	if rows[0].Weight != 0 || rows[1].Weight != 7 || rows[2].Weight != 1 {
		t.Fatalf("weights = %d,%d,%d, want 0,7,1", rows[0].Weight, rows[1].Weight, rows[2].Weight)
	}
}

func TestBuildMemberRows(t *testing.T) {
	a := nodeTestApp(t)
	var ids []int
	for _, u := range []string{"http://a:1", "http://b:1", "http://c:1"} {
		n := database.Node{URL: u, Type: "http", Enabled: true, Status: "active", Weight: 1}
		a.GDB.Create(&n)
		ids = append(ids, n.ID)
	}
	pin, zero, big := true, 0, 9

	t.Run("valid with dedupe weight floor and pin", func(t *testing.T) {
		rows, msg := a.buildMemberRows(42, []nodeGroupMemberInput{
			{NodeID: &ids[0], Weight: &zero, Pinned: &pin},
			{NodeID: &ids[1], Weight: &big},
			{NodeID: &ids[0], Weight: &big},
			{NodeID: &ids[2]},
		})
		if msg != "" {
			t.Fatalf("unexpected error %q", msg)
		}
		if len(rows) != 3 {
			t.Fatalf("got %d rows, want 3 (duplicate dropped): %+v", len(rows), rows)
		}
		want := []database.NodeGroupMember{
			{GroupID: 42, NodeID: ids[0], Weight: 1, Pinned: true},
			{GroupID: 42, NodeID: ids[1], Weight: 9},
			{GroupID: 42, NodeID: ids[2], Weight: 1},
		}
		for i := range want {
			if rows[i] != want[i] {
				t.Fatalf("row %d = %+v, want %+v", i, rows[i], want[i])
			}
		}
	})

	t.Run("missing node_id", func(t *testing.T) {
		if _, msg := a.buildMemberRows(1, []nodeGroupMemberInput{{}}); !strings.Contains(msg, "node_id") {
			t.Fatalf("msg = %q", msg)
		}
	})

	t.Run("unknown node", func(t *testing.T) {
		bad := 9999
		if _, msg := a.buildMemberRows(1, []nodeGroupMemberInput{{NodeID: &ids[0]}, {NodeID: &bad}}); !strings.Contains(msg, "9999") {
			t.Fatalf("msg = %q", msg)
		}
	})

	t.Run("empty list is valid", func(t *testing.T) {
		rows, msg := a.buildMemberRows(1, nil)
		if msg != "" || len(rows) != 0 {
			t.Fatalf("rows = %+v msg = %q", rows, msg)
		}
	})
}

func TestNodeGroupMembersOrdering(t *testing.T) {
	a := nodeTestApp(t)
	ewma := func(v float64) *float64 { return &v }
	nodes := []database.Node{
		{URL: "http://slow:1", Type: "http", Enabled: true, Status: "active", Weight: 1, LatencyEWMA: ewma(300)},
		{URL: "http://fast:1", Type: "http", Enabled: true, Status: "active", Weight: 1, LatencyEWMA: ewma(20)},
		{URL: "http://pinned:1", Type: "http", Enabled: true, Status: "active", Weight: 1, LatencyEWMA: ewma(900)},
		{URL: "", Type: "direct", Enabled: false, Status: "active", Weight: 1},
	}
	for i := range nodes {
		a.GDB.Create(&nodes[i])
	}
	g := database.NodeGroup{Name: "g", ProbeIntervalSeconds: 60}
	a.GDB.Create(&g)
	for i := range nodes {
		a.GDB.Create(&database.NodeGroupMember{GroupID: g.ID, NodeID: nodes[i].ID, Weight: 1, Pinned: i == 2})
	}
	other := database.NodeGroup{Name: "other", ProbeIntervalSeconds: 60}
	a.GDB.Create(&other)
	a.GDB.Create(&database.NodeGroupMember{GroupID: other.ID, NodeID: nodes[0].ID, Weight: 1})

	got := a.nodeGroupMembers(g.ID)
	if len(got) != 4 {
		t.Fatalf("got %d members, want 4", len(got))
	}
	wantOrder := []int{nodes[2].ID, nodes[3].ID, nodes[1].ID, nodes[0].ID}
	for i, m := range got {
		if m.NodeID != wantOrder[i] {
			t.Fatalf("order = %v, want %v", memberIDs(got), wantOrder)
		}
		if m.Rank == nil || *m.Rank != i {
			t.Fatalf("member %d rank = %v, want %d", m.NodeID, m.Rank, i)
		}
	}
	if !got[0].Pinned {
		t.Fatal("pinned flag lost")
	}
	if got[1].NodeURL == nil || *got[1].NodeURL != "(direct)" {
		t.Fatalf("direct node url = %v, want (direct)", got[1].NodeURL)
	}
	if got[1].NodeStatus == nil || *got[1].NodeStatus != "disabled" {
		t.Fatalf("a disabled node must report status disabled, got %v", got[1].NodeStatus)
	}

	if len(a.nodeGroupMembers(other.ID)) != 1 {
		t.Fatal("members of another group must not leak")
	}
	if len(a.nodeGroupMembers(99999)) != 0 {
		t.Fatal("unknown group must have no members")
	}
}

func memberIDs(ms []nodeGroupMemberView) []int {
	out := make([]int, len(ms))
	for i, m := range ms {
		out[i] = m.NodeID
	}
	return out
}

func TestNodeGroupsMembersReplacesList(t *testing.T) {
	a := nodeTestApp(t)
	var ids []int
	for _, u := range []string{"http://a:1", "http://b:1"} {
		n := database.Node{URL: u, Type: "http", Enabled: true, Status: "active", Weight: 1}
		a.GDB.Create(&n)
		ids = append(ids, n.ID)
	}
	g := database.NodeGroup{Name: "g", ProbeIntervalSeconds: 60}
	a.GDB.Create(&g)
	a.GDB.Create(&database.NodeGroupMember{GroupID: g.ID, NodeID: ids[0], Weight: 1})

	gin.SetMode(gin.TestMode)
	put := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(g.ID)}}
		c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 1, Sub: "s", Role: "owner"}, Role: "owner"})
		a.nodeGroupsMembers(c)
		c.Writer.WriteHeaderNow()
		return w
	}

	w := put(fmt.Sprintf(`[{"node_id":%d,"pinned":true},{"node_id":%d,"weight":3}]`, ids[1], ids[0]))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var view nodeGroupView
	if err := json.Unmarshal(w.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	if view.MemberCount != 2 || view.Members[0].NodeID != ids[1] || !view.Members[0].Pinned {
		t.Fatalf("view = %+v", view)
	}

	w = put(`[{"node_id":99999}]`)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown node status = %d, want 422", w.Code)
	}
	var count int64
	a.GDB.Model(&database.NodeGroupMember{}).Where("group_id = ?", g.ID).Count(&count)
	if count != 2 {
		t.Fatalf("a rejected update must leave members untouched, count = %d", count)
	}

	if w = put(`[]`); w.Code != http.StatusOK {
		t.Fatalf("clear status = %d", w.Code)
	}
	a.GDB.Model(&database.NodeGroupMember{}).Where("group_id = ?", g.ID).Count(&count)
	if count != 0 {
		t.Fatalf("members after clear = %d, want 0", count)
	}
}
