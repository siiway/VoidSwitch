package services

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

// Egress is a resolved outbound path for one request.
type Egress struct {
	// NodeKind is "", "direct", "http", "socks5" or "agent".
	NodeKind string
	// ProxyURL is set for http/socks5 nodes and the static proxy.
	ProxyURL *string
	// LocalAddress binds the outbound socket.
	LocalAddress *string
	// AgentURL + AgentToken are set for agent nodes.
	AgentURL   string
	AgentToken string
	NodeID     int
}

// ResolveEgress picks the first outbound route for the provider.
func ResolveEgress(db *gorm.DB, provider *database.Provider, secretKey string) Egress {
	return ResolveEgressRoutes(db, provider, secretKey)[0]
}

// ResolveEgressRoutes lists the outbound routes a request may try, best first.
// With proxy switching off there is exactly one: the static proxy or direct.
// Otherwise it is the provider's node group in dispatch order (pinned first,
// then by health score), de-duplicated by egress address and capped by
// network_max_attempts. A group with no usable node degrades to direct so a
// misconfigured pool can never lock traffic out.
func ResolveEgressRoutes(db *gorm.DB, provider *database.Provider, secretKey string) []Egress {
	if !GetBool("proxy_switching_enabled", true) {
		if static := GetString("static_proxy_url", ""); static != "" {
			s := static
			return []Egress{{NodeKind: nodeKindForURL(static), ProxyURL: &s}}
		}
		return []Egress{{NodeKind: "direct"}}
	}

	groupID := provider.NodeGroupID
	if groupID == nil {
		id := DefaultNodeGroupID(db)
		if id == 0 {
			return []Egress{{NodeKind: "direct"}}
		}
		groupID = &id
	}
	return GroupEgressRoutes(db, *groupID, secretKey)
}

// GroupEgressRoutes expands one node group into its failover egress list.
func GroupEgressRoutes(db *gorm.DB, groupID int, secretKey string) []Egress {
	limit := max(GetInt("network_max_attempts", 3), 1)
	seen := map[string]bool{}
	var routes []Egress
	for _, n := range ExpandGroupNodes(db, groupID) {
		e := EgressFromNode(db, &n, secretKey)
		key := egressKey(e)
		if seen[key] {
			continue
		}
		seen[key] = true
		routes = append(routes, e)
		if len(routes) == limit {
			break
		}
	}
	if len(routes) == 0 {
		return []Egress{{NodeKind: "direct"}}
	}
	return routes
}

// ResolveDefaultGroupRoutes returns the egress routes of the default node group
// (or direct when there is none / proxy switching is off). Operator-side
// upstream calls that are not tied to a provider — the models.dev sync — route
// through it like client traffic does.
func ResolveDefaultGroupRoutes(db *gorm.DB, secretKey string) []Egress {
	if !GetBool("proxy_switching_enabled", true) {
		if static := GetString("static_proxy_url", ""); static != "" {
			s := static
			return []Egress{{NodeKind: nodeKindForURL(static), ProxyURL: &s}}
		}
		return []Egress{{NodeKind: "direct"}}
	}
	id := DefaultNodeGroupID(db)
	if id == 0 {
		return []Egress{{NodeKind: "direct"}}
	}
	return GroupEgressRoutes(db, id, secretKey)
}

func egressKey(e Egress) string {
	proxy, local := "", ""
	if e.ProxyURL != nil {
		proxy = *e.ProxyURL
	}
	if e.LocalAddress != nil {
		local = *e.LocalAddress
	}
	return strings.Join([]string{e.NodeKind, proxy, local, e.AgentURL}, "\x00")
}

// EgressFromNode builds an Egress from a node row.
func EgressFromNode(db *gorm.DB, n *database.Node, secretKey string) Egress {
	switch constants.NodeType(n.Type) {
	case constants.NodeTypeDirect:
		return Egress{NodeKind: "direct", NodeID: n.ID}
	case constants.NodeTypeAgent:
		token := ""
		if n.TokenCiphertext != nil && *n.TokenCiphertext != "" {
			if pt, err := decryptSecret(*n.TokenCiphertext, secretKey); err == nil {
				token = pt
			}
		}
		return Egress{NodeKind: "agent", AgentURL: strings.Replace(n.URL, "+agent://", "://", 1), AgentToken: token, NodeID: n.ID}
	case constants.NodeTypeSocks5:
		u := n.URL
		return Egress{NodeKind: "socks5", ProxyURL: &u, LocalAddress: n.LocalAddress, NodeID: n.ID}
	default:
		u := findProxyURL(db, n)
		kind := nodeKindForURL(u)
		return Egress{NodeKind: kind, ProxyURL: &u, LocalAddress: n.LocalAddress, NodeID: n.ID}
	}
}

func findProxyURL(_ *gorm.DB, n *database.Node) string {
	if n.URL != "" {
		return n.URL
	}
	return ""
}

func nodeKindForURL(raw string) string {
	lower := strings.ToLower(raw)
	switch {
	case strings.HasPrefix(lower, "socks5://"), strings.HasPrefix(lower, "socks5h://"),
		strings.HasPrefix(lower, "socks4://"), strings.HasPrefix(lower, "socks4a://"):
		return "socks5"
	case strings.HasPrefix(lower, "http://"), strings.HasPrefix(lower, "https://"):
		return "http"
	case raw == "":
		return "direct"
	default:
		return "http"
	}
}

// NodeScore ranks nodes ascending (lower is better): EWMA latency, a linear
// penalty per consecutive failure, and a proximity term that grows as the node
// nears the auto-disable threshold.
func NodeScore(n *database.Node) float64 {
	latency := 0.0
	if n.LatencyEWMA != nil {
		latency = *n.LatencyEWMA
	}
	alpha := GetFloat("node_rank_alpha", 1.0)
	beta := GetFloat("node_rank_beta", 100.0)
	gamma := GetFloat("node_rank_gamma", 1000.0)
	threshold := float64(GetInt("max_proxy_failures", 3))
	if threshold < 1 {
		threshold = 1
	}
	proximity := float64(n.FailedCount) / threshold
	if proximity > 1 {
		proximity = 1
	}
	return alpha*latency + beta*float64(n.FailedCount) + gamma*proximity
}

// RankNodes orders nodes the way the dispatcher tries them: pinned first, then
// by score, then heavier weight, then id.
func RankNodes(nodes []database.Node, pinned map[int]bool) {
	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := &nodes[i], &nodes[j]
		if pinned[a.ID] != pinned[b.ID] {
			return pinned[a.ID]
		}
		if sa, sb := NodeScore(a), NodeScore(b); sa != sb {
			return sa < sb
		}
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		return a.ID < b.ID
	})
}

// ExpandGroupNodes returns a group's enabled, active nodes in dispatch order.
func ExpandGroupNodes(db *gorm.DB, groupID int) []database.Node {
	return groupNodes(db, groupID, true)
}

// ExpandGroupNodesAll is ExpandGroupNodes without the enabled/active filter: it
// answers "which nodes belong to this group", which is what probing needs (a
// disabled node is exactly the one to inspect).
func ExpandGroupNodesAll(db *gorm.DB, groupID int) []database.Node {
	return groupNodes(db, groupID, false)
}

func groupNodes(db *gorm.DB, groupID int, activeOnly bool) []database.Node {
	var members []database.NodeGroupMember
	db.Where("group_id = ?", groupID).Order("id").Find(&members)
	ids := make([]int, 0, len(members))
	pinned := map[int]bool{}
	for _, m := range members {
		ids = append(ids, m.NodeID)
		pinned[m.NodeID] = m.Pinned
	}
	if len(ids) == 0 {
		return nil
	}
	q := db.Where("id IN ?", ids)
	if activeOnly {
		q = q.Where("enabled = ? AND status = ?", true, string(constants.NodeStatusActive))
	}
	var out []database.Node
	q.Order("id").Find(&out)
	RankNodes(out, pinned)
	return out
}

// SendThroughAgent performs an upstream request via a voidswitch-agent relay.
// timeout bounds connection establishment and the wait for response headers
// only, mirroring the direct/proxy ClientPool semantics; reading the body is
// bounded by the caller's context. Callers that need an overall deadline must
// pass a context with one (non-streaming requests do; streaming relays do not,
// so a long generation is not cut off mid-body).
func SendThroughAgent(ctx context.Context, e Egress, method, upstreamURL string, headers map[string]string, body []byte, timeout time.Duration) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(e.AgentURL, "/")+"/", strings.NewReader(string(body)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-VS-Upstream-URL", upstreamURL)
	if e.AgentToken != "" {
		req.Header.Set("Authorization", "Bearer "+e.AgentToken)
	}
	for k, v := range headers {
		// Do not leak the upstream credential to the agent's own auth header.
		if strings.EqualFold(k, "Authorization") && e.AgentToken != "" {
			req.Header.Set("X-VS-Upstream-Authorization", v)
			continue
		}
		req.Header.Set(k, v)
	}
	transport := &http.Transport{
		MaxIdleConns:          50,
		IdleConnTimeout:       90 * time.Second,
		ForceAttemptHTTP2:     true,
		ResponseHeaderTimeout: timeout,
		TLSHandshakeTimeout:   timeout,
	}
	dialer := &net.Dialer{Timeout: timeout}
	transport.DialContext = dialer.DialContext
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return client.Do(req)
}

func fmtEgress(e Egress) string {
	if e.NodeKind == "agent" {
		return fmt.Sprintf("agent(%s)", e.AgentURL)
	}
	if e.ProxyURL != nil {
		return fmt.Sprintf("%s(%s)", e.NodeKind, *e.ProxyURL)
	}
	return e.NodeKind
}

func decryptSecret(ciphertext, secretKey string) (string, error) {
	return cryptoutil.DecryptSecret(ciphertext, secretKey)
}
