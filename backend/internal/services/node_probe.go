package services

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

const defaultNodeProbeURL = "https://api.openai.com/v1/models"

// NodeProbeResult is what one probe through a node observed. Any HTTP answer,
// including 401 or 5xx, is OK: the probe asks whether the node carries traffic,
// not whether the target likes an unauthenticated request.
type NodeProbeResult struct {
	OK         bool     `json:"ok"`
	URL        string   `json:"url"`
	StatusCode *int     `json:"status_code"`
	LatencyMs  *float64 `json:"latency_ms"`
	Error      *string  `json:"error"`
}

// ProbeURLForNode picks the URL a node is probed against: the first node group
// holding it that sets one, else the global default.
func ProbeURLForNode(db *gorm.DB, nodeID int) string {
	var groupIDs []int
	db.Model(&database.NodeGroupMember{}).Where("node_id = ?", nodeID).Order("group_id").Pluck("group_id", &groupIDs)
	for _, gid := range groupIDs {
		var g database.NodeGroup
		if err := db.Select("probe_url").First(&g, gid).Error; err == nil && g.ProbeURL != nil {
			if u := strings.TrimSpace(*g.ProbeURL); u != "" {
				return u
			}
		}
	}
	if u := strings.TrimSpace(GetString("node_default_probe_url", "")); u != "" {
		return u
	}
	return defaultNodeProbeURL
}

// ProbeNode probes a node through its own egress, records the observation on
// the row (last check, latency, EWMA) plus a health sample, and returns it. It
// does not change the node's status; callers decide what a failure means.
func ProbeNode(ctx context.Context, db *gorm.DB, n *database.Node, secretKey string) NodeProbeResult {
	probeURL := ProbeURLForNode(db, n.ID)
	ok, latency, statusCode, probeErr := probeEgress(ctx, EgressFromNode(db, n, secretKey), probeURL)

	now := time.Now().UTC()
	n.LastCheckedAt = &now
	res := NodeProbeResult{OK: ok, URL: probeURL, StatusCode: statusCode}
	sample := database.NodeHealthSample{NodeID: n.ID, TS: now, Source: "probe", Success: ok, StatusCode: statusCode}
	if latency > 0 {
		l := latency
		res.LatencyMs, sample.LatencyMs = &l, &l
		if ok {
			ApplyNodeLatency(n, latency)
		}
	}
	if probeErr != nil {
		msg := probeErr.Error()
		res.Error = &msg
		short := TruncateRunes(msg, 255)
		sample.Error = &short
	}
	db.Create(&sample)
	return res
}

// ApplyNodeLatency folds one observed latency into the node's last value and EWMA.
func ApplyNodeLatency(n *database.Node, latencyMs float64) {
	ewma := latencyMs
	if n.LatencyEWMA != nil {
		alpha := ewmaAlpha()
		ewma = alpha*latencyMs + (1-alpha)*(*n.LatencyEWMA)
	}
	n.LatencyMs, n.LatencyEWMA = &latencyMs, &ewma
}

// ewmaAlpha is the weight a new latency sample gets, derived from the configured
// half-life (a shorter half-life reacts faster) and bounded to stay stable.
func ewmaAlpha() float64 {
	halfLife := GetFloat("node_rank_ewma_half_life_seconds", 300)
	if halfLife <= 0 {
		return 0.3
	}
	alpha := 1 - 0.5*(1/(halfLife/60))
	return min(max(alpha, 0.2), 0.8)
}

// probeEgress issues a lightweight GET through the egress path.
func probeEgress(ctx context.Context, e Egress, probeURL string) (bool, float64, *int, error) {
	timeout := time.Duration(GetInt("node_probe_timeout_seconds", 10)) * time.Second
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	elapsed := func() float64 { return float64(time.Since(start).Microseconds()) / 1000 }

	var resp *http.Response
	var err error
	if e.NodeKind == "agent" {
		resp, err = SendThroughAgent(reqCtx, e, http.MethodGet, probeURL, nil, nil, timeout)
	} else {
		var proxyURL *string
		if e.ProxyURL != nil && *e.ProxyURL != "" && e.NodeKind != "direct" {
			u := *e.ProxyURL
			if !strings.Contains(u, "://") {
				u = "http://" + u
			}
			proxyURL = &u
		}
		var client *http.Client
		if client, err = GetPool().Get(Route{ProxyURL: proxyURL, LocalAddress: e.LocalAddress}, timeout, timeout); err == nil {
			var req *http.Request
			if req, err = http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil); err == nil {
				resp, err = client.Do(req)
			}
		}
	}
	if err != nil {
		return false, elapsed(), nil, err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
	code := resp.StatusCode
	return true, elapsed(), &code, nil
}

// TruncateRunes cuts s to at most n characters without splitting a multi-byte one.
func TruncateRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// SaveNodeProbe persists only what a probe and its follow-up decision touch, so
// a probe that ran for seconds cannot overwrite concurrent changes to the row.
func SaveNodeProbe(db *gorm.DB, n *database.Node) error {
	return db.Model(n).Select("LastCheckedAt", "LatencyMs", "LatencyEWMA", "Status", "FailedCount", "DisabledReason").
		Updates(n).Error
}
