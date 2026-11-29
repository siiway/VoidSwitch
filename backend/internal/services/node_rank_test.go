package services

import (
	"math"
	"testing"

	"github.com/siiway/voidswitch/internal/database"
)

func setTestSettings(t *testing.T, values map[string]any) {
	t.Helper()
	settingsMu.Lock()
	previous := settingsCache
	next := make(map[string]any, len(values))
	for k, v := range values {
		next[k] = v
	}
	settingsCache = next
	settingsMu.Unlock()
	t.Cleanup(func() {
		settingsMu.Lock()
		settingsCache = previous
		settingsMu.Unlock()
	})
}

func f64(v float64) *float64 { return &v }

func TestNodeScore(t *testing.T) {
	defaults := map[string]any{
		"node_rank_alpha": 1.0, "node_rank_beta": 100.0, "node_rank_gamma": 1000.0, "max_proxy_failures": 3,
	}
	tests := []struct {
		name     string
		settings map[string]any
		node     database.Node
		want     float64
	}{
		{"healthy no latency", defaults, database.Node{}, 0},
		{"ewma latency", defaults, database.Node{LatencyEWMA: f64(50)}, 50},
		{"last latency ignored without ewma", defaults, database.Node{LatencyMs: f64(80)}, 0},
		{"ewma preferred over last latency", defaults, database.Node{LatencyMs: f64(80), LatencyEWMA: f64(20)}, 20},
		{"one failure of three", defaults, database.Node{FailedCount: 1}, 100 + 1000.0/3},
		{"two failures of three", defaults, database.Node{FailedCount: 2, LatencyEWMA: f64(10)}, 10 + 200 + 2000.0/3},
		{"at threshold", defaults, database.Node{FailedCount: 3}, 300 + 1000},
		{"proximity is capped past threshold", defaults, database.Node{FailedCount: 6}, 600 + 1000},
		{
			"custom weights",
			map[string]any{"node_rank_alpha": 2.0, "node_rank_beta": 10.0, "node_rank_gamma": 50.0, "max_proxy_failures": 5},
			database.Node{FailedCount: 1, LatencyEWMA: f64(30)},
			60 + 10 + 10,
		},
		{
			"threshold below one is clamped",
			map[string]any{"node_rank_alpha": 1.0, "node_rank_beta": 100.0, "node_rank_gamma": 1000.0, "max_proxy_failures": 0},
			database.Node{FailedCount: 1},
			100 + 1000,
		},
		{"unset settings use defaults", map[string]any{}, database.Node{FailedCount: 3, LatencyEWMA: f64(5)}, 5 + 300 + 1000},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			setTestSettings(t, tt.settings)
			if got := NodeScore(&tt.node); math.Abs(got-tt.want) > 1e-9 {
				t.Fatalf("NodeScore = %v, want %v", got, tt.want)
			}
		})
	}
}

func rankedIDs(nodes []database.Node) []int {
	out := make([]int, len(nodes))
	for i, n := range nodes {
		out[i] = n.ID
	}
	return out
}

func equalInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestRankNodes(t *testing.T) {
	tests := []struct {
		name   string
		nodes  []database.Node
		pinned map[int]bool
		want   []int
	}{
		{
			name: "lower score first",
			nodes: []database.Node{
				{ID: 1, LatencyEWMA: f64(300)}, {ID: 2, LatencyEWMA: f64(20)}, {ID: 3, LatencyEWMA: f64(100)},
			},
			want: []int{2, 3, 1},
		},
		{
			name: "pinned first even when worse",
			nodes: []database.Node{
				{ID: 1, LatencyEWMA: f64(10)}, {ID: 2, LatencyEWMA: f64(900), FailedCount: 2}, {ID: 3, LatencyEWMA: f64(5)},
			},
			pinned: map[int]bool{2: true},
			want:   []int{2, 3, 1},
		},
		{
			name: "pinned ordered among themselves by score",
			nodes: []database.Node{
				{ID: 1, LatencyEWMA: f64(500)}, {ID: 2, LatencyEWMA: f64(50)}, {ID: 3, LatencyEWMA: f64(1)},
			},
			pinned: map[int]bool{1: true, 2: true},
			want:   []int{2, 1, 3},
		},
		{
			name: "weight breaks equal scores, heavier first",
			nodes: []database.Node{
				{ID: 1, Weight: 1, LatencyEWMA: f64(40)}, {ID: 2, Weight: 5, LatencyEWMA: f64(40)}, {ID: 3, Weight: 3, LatencyEWMA: f64(40)},
			},
			want: []int{2, 3, 1},
		},
		{
			name: "id breaks equal score and weight",
			nodes: []database.Node{
				{ID: 9, Weight: 2}, {ID: 4, Weight: 2}, {ID: 7, Weight: 2},
			},
			want: []int{4, 7, 9},
		},
		{
			name: "one failure outranks large latency gap",
			nodes: []database.Node{
				{ID: 1, LatencyEWMA: f64(10), FailedCount: 1}, {ID: 2, LatencyEWMA: f64(400)},
			},
			want: []int{2, 1},
		},
		{
			name: "nearer the threshold ranks lower",
			nodes: []database.Node{
				{ID: 1, FailedCount: 2}, {ID: 2, FailedCount: 1}, {ID: 3, FailedCount: 0},
			},
			want: []int{3, 2, 1},
		},
		{name: "empty", nodes: nil, want: []int{}},
		{name: "single", nodes: []database.Node{{ID: 5}}, want: []int{5}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			setTestSettings(t, map[string]any{})
			nodes := append([]database.Node(nil), tt.nodes...)
			RankNodes(nodes, tt.pinned)
			if got := rankedIDs(nodes); !equalInts(got, tt.want) {
				t.Fatalf("order = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestRankNodesUsesConfiguredGamma(t *testing.T) {
	nodes := func() []database.Node {
		return []database.Node{
			{ID: 1, FailedCount: 1, Weight: 1},
			{ID: 2, LatencyEWMA: f64(250), Weight: 1},
		}
	}

	setTestSettings(t, map[string]any{"node_rank_beta": 0.0, "node_rank_gamma": 0.0})
	n := nodes()
	RankNodes(n, nil)
	if got := rankedIDs(n); !equalInts(got, []int{1, 2}) {
		t.Fatalf("with no failure penalty order = %v, want [1 2]", got)
	}

	setTestSettings(t, map[string]any{"node_rank_beta": 100.0, "node_rank_gamma": 1000.0})
	n = nodes()
	RankNodes(n, nil)
	if got := rankedIDs(n); !equalInts(got, []int{2, 1}) {
		t.Fatalf("with failure penalty order = %v, want [2 1]", got)
	}
}
