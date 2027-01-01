package services

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	"github.com/QuantumNous/new-api/relaykit/types"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

// InboundFormat maps an ApiStyle to a RelayKit format.
func InboundFormat(style string) types.RelayFormat {
	switch style {
	case string(constants.ApiStyleAnthropic):
		return types.RelayFormatClaude
	case string(constants.ApiStyleOpenAIResponses):
		return types.RelayFormatOpenAIResponses
	case string(constants.ApiStyleGemini):
		return types.RelayFormatGemini
	default:
		return types.RelayFormatOpenAI
	}
}

// UpstreamFormat maps a provider adapter style to a RelayKit format.
func UpstreamFormat(style constants.ApiStyle) types.RelayFormat {
	return InboundFormat(string(style))
}

// captureLevel is the level to apply to this request, given whether the attempt
// failed. A debug-enabled token overrides the outcome.
func (d *Dispatcher) captureLevel(failed bool) int {
	level := d.req.Capture.LevelFor(d.req.Debug, failed)
	return ClampLogLevel(level)
}

// credentialURLProvider is implemented by adapters whose upstream URL depends on
// the credential (a composite key that carries an account id).
type credentialURLProvider interface {
	UpstreamURLFor(apiKey string) string
}

// Candidate is one viable (upstream, key) pair for a request.
type Candidate struct {
	Provider      *database.Provider
	Upstream      *database.RouteUpstream
	Key           *database.ApiKey
	UpstreamModel string
}

// DispatchRequest is the input to the gateway dispatcher.
type DispatchRequest struct {
	Ctx          context.Context
	DB           *gorm.DB
	Cfg          *config.Settings
	Pool         *ClientPool
	ExposedModel string
	InboundStyle constants.ApiStyle
	Stream       bool
	Body         map[string]any
	Kind         RelayKind
	TokenID      *int
	UserSub      *string
	// Debug marks a debug-enabled token; combined with Capture it decides how
	// much of the request/response is stored.
	Debug bool
	// Capture is the source → level mapping from settings.
	Capture CapturePolicy
	// NoRequest marks a dispatch that is not tied to any downstream HTTP client
	// (e.g. an operator-side probe). When false, a context.Canceled error is
	// attributed to the client (the request context is the only thing that can
	// cancel it); when true there is no client to blame, so it is "server".
	NoRequest bool
	// AnthropicBeta is the client's anthropic-beta header. Beta body fields such
	// as thinking.block_binding are rejected upstream unless the matching beta
	// is announced, so it travels with the body to Anthropic-style upstreams.
	AnthropicBeta string
}

// RelayKind is a coarse endpoint kind used for protocol conversion.
type RelayKind int

const (
	KindChat RelayKind = iota
	KindMessages
	KindResponses
)

// DispatchResult is the outcome of a gateway call.
type DispatchResult struct {
	StatusCode int
	Body       []byte
	Stream     io.ReadCloser // non-nil for streaming success
	Headers    http.Header
	Provider   *database.Provider
	Key        *database.ApiKey
	Upstream   string
	// UpstreamStyle is the provider's API style (e.g. "anthropic"), so the log
	// records the real inbound→upstream protocol pair.
	UpstreamStyle string
	Usage         Usage
	// UsageReady is closed when a streaming response has fully drained and Usage
	// is final (non-stream results set it before returning).
	UsageReady chan struct{}
}

// Usage holds token accounting for one request.
type Usage struct {
	PromptTokens     int64
	CompletionTokens int64
	TotalTokens      int64
	FirstTokenMs     *float64
}

// claudeDefaultMaxTokens is the max_tokens injected when an OpenAI-style request
// is converted for a Claude upstream and the model declares no output cap. The
// Claude Messages API rejects requests without max_tokens; 8192 is the relay
// default (new-api uses the same), overridable per model via limit_output.
const claudeDefaultMaxTokens = 8192

// Dispatcher resolves a route and failovers across upstreams/keys.
type Dispatcher struct {
	req          *DispatchRequest
	seq          []Candidate
	egressNodeID int
	maxTokens    int
	attempts     []*AttemptRecord
	// routeBudget is the route's own max-upstream-attempts (0 = unlimited). The
	// global max_provider_attempts still applies as a second ceiling.
	routeBudget int
	// lastUpstreamStatus is the HTTP status of the last upstream that answered
	// with an error (0 when every failure was a network/credential error, or the
	// last attempt never got a response). The gateway uses it to pass an
	// upstream 400/429 through to the client instead of flattening every failure
	// into a gateway error.
	lastUpstreamStatus int
}

// LastUpstreamStatus returns the status of the last upstream that responded
// with an error, or 0 when no upstream answered.
func (d *Dispatcher) LastUpstreamStatus() int { return d.lastUpstreamStatus }

func NewDispatcher(req *DispatchRequest) *Dispatcher {
	// The relaykit media resolver is process-global; register it on first use so
	// dispatchers constructed in tests or before main() still resolve image/file
	// content.
	installMediaResolver()
	return &Dispatcher{req: req}
}

// Attempts returns the recorded failover trail in chronological order. It is
// valid after Do() returns, whether the dispatch succeeded or exhausted every
// candidate.
func (d *Dispatcher) Attempts() []*AttemptRecord { return d.attempts }

// ParsePassthroughEntry splits a passthrough whitelist entry into its parts.
// The grammar is "exposed [=> upstream] [@ pool]": the exposed id is what
// callers use, `upstream` overrides the id sent to the provider, and `pool`
// selects a key pool. A bare entry uses the exposed id for both.
func ParsePassthroughEntry(entry string) (exposed, upstream, pool string) {
	left, right, mapped := strings.Cut(strings.TrimSpace(entry), "=>")
	if !mapped {
		right = left
	}
	upstream = strings.TrimSpace(right)
	start := 0
	if strings.HasPrefix(upstream, "@cf/") {
		start = 4
	}
	if pos := strings.IndexByte(upstream[start:], '@'); pos >= 0 {
		pool = strings.TrimSpace(upstream[start+pos+1:])
		upstream = strings.TrimSpace(upstream[:start+pos])
	}
	exposed = upstream
	if mapped {
		exposed = strings.TrimSpace(left)
	}
	return exposed, upstream, pool
}

// resolvePassthrough matches a "provider-slug/exposed-model-id" request against
// the providers' passthrough whitelists. Passthrough models bypass the exposed
// model + route system and dispatch straight to one provider, so they get a
// single synthetic candidate. Returns nil when the id is not a passthrough id.
func (d *Dispatcher) resolvePassthrough(model string) (*Candidate, error) {
	i := strings.Index(model, "/")
	if i <= 0 {
		return nil, nil
	}
	slug, exposedID := model[:i], model[i+1:]
	var provider database.Provider
	if err := d.req.DB.Where("slug = ?", slug).First(&provider).Error; err != nil {
		return nil, nil
	}
	if !provider.PassthroughEnabled {
		return nil, nil
	}
	for _, entry := range ReadMappings(provider.PassthroughModels) {
		exposed, upstream, pool := entry.Exposed, entry.Upstream, entry.Pool
		if exposed != exposedID {
			continue
		}
		if !provider.Enabled {
			return nil, fmt.Errorf("provider for %q is disabled", model)
		}
		if upstream == "" {
			upstream = exposedID
		}
		return &Candidate{
			Provider:      &provider,
			Upstream:      passthroughUpstream(&provider, upstream, pool),
			UpstreamModel: upstream,
		}, nil
	}
	return nil, fmt.Errorf("model %q is not in this provider's passthrough list", model)
}

// passthroughUpstream builds the synthetic route-upstream a passthrough model
// dispatches through, so the rest of the dispatch path (body rewriting, cooldown
// bookkeeping) sees the same shape as a routed model.
func passthroughUpstream(p *database.Provider, upstreamModel, pool string) *database.RouteUpstream {
	id := p.ID
	return &database.RouteUpstream{
		ProviderID:    &id,
		UpstreamModel: upstreamModel,
		KeyPool:       pool,
		Enabled:       true,
		Weight:        1,
	}
}

// resolve builds the ordered candidate list for the exposed model. Phase 1
// honours group_position ordering, enabled flags, provider health ordering by
// node-latency is deferred; cooldowns are checked against upstream_cooldowns.
func (d *Dispatcher) resolve() error {
	db := d.req.DB

	// Resolution order matches resolvePublicModel in the handlers package: an
	// exposed row *with a route* wins, so an admin's own model keeps its route;
	// otherwise a passthrough whitelist match serves the request; otherwise the
	// row (if any) is used and the missing route is reported.
	var model database.ExposedModel
	exposedErr := db.Where("model_id = ? AND enabled = ?", d.req.ExposedModel, true).First(&model).Error
	routed := false
	if exposedErr == nil {
		var route database.Route
		routed = db.Where("exposed_model_id = ?", model.ID).First(&route).Error == nil
	}

	if !routed {
		// Passthrough ids (provider-slug/model) bypass the exposed-model + route
		// system and dispatch to a single provider.
		if cand, err := d.resolvePassthrough(d.req.ExposedModel); err != nil {
			return err
		} else if cand != nil {
			now := time.Now().UTC()
			keys, kerr := d.candidateKeys(cand.Provider, cand.Upstream.KeyPool, now)
			if kerr != nil {
				return kerr
			}
			// A provider with no usable key can never serve the call, so the request
			// fails here with a message that names the provider instead of a generic
			// "all upstreams failed".
			if len(keys) == 0 {
				return fmt.Errorf("provider %q has no usable key for model %q", cand.Provider.Name, d.req.ExposedModel)
			}
			d.seq = make([]Candidate, 0, len(keys))
			for i := range keys {
				d.seq = append(d.seq, Candidate{
					Provider:      cand.Provider,
					Upstream:      cand.Upstream,
					Key:           &keys[i],
					UpstreamModel: cand.UpstreamModel,
				})
			}
			return nil
		}
	}

	if exposedErr != nil {
		return fmt.Errorf("model not found: %w", exposedErr)
	}
	var route database.Route
	if err := db.Where("exposed_model_id = ?", model.ID).First(&route).Error; err != nil {
		return fmt.Errorf("no route for model %q: %w", d.req.ExposedModel, err)
	}
	d.routeBudget = route.MaxUpstreamAttempts
	var upstreams []database.RouteUpstream
	if err := db.Where("route_id = ? AND enabled = ?", route.ID, true).
		Order("group_position asc, position asc, weight desc").Find(&upstreams).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	var candidates []Candidate
	var cooledCandidates []Candidate
	// keyless names the providers skipped for having no usable key. Unlike a
	// cooled-down upstream (which may recover), a provider without a key cannot
	// serve the call, so it fails immediately and the reason is reported.
	var keyless []string
	for i := range upstreams {
		u := &upstreams[i]
		if u.ProviderID == nil {
			continue
		}
		var provider database.Provider
		if err := db.Where("id = ? AND enabled = ?", *u.ProviderID, true).First(&provider).Error; err != nil {
			continue
		}
		cooled := d.cooled(provider.ID, u.UpstreamModel, u.KeyPool, now)
		keys, err := d.candidateKeys(&provider, u.KeyPool, now)
		if err != nil {
			continue
		}
		if len(keys) == 0 {
			keyless = append(keyless, provider.Name)
			continue
		}
		for i := range keys {
			candidate := Candidate{
				Provider:      &provider,
				Upstream:      u,
				Key:           &keys[i],
				UpstreamModel: u.UpstreamModel,
			}
			if cooled {
				cooledCandidates = append(cooledCandidates, candidate)
			} else {
				candidates = append(candidates, candidate)
			}
		}
	}
	behavior := route.UpstreamAllCooledBehavior
	if behavior == "" {
		behavior = GetString("upstream_all_cooled_behavior", "ignore_cooldown")
	}
	if behavior == "ignore_cooldown" {
		candidates = append(candidates, cooledCandidates...)
	}
	if len(candidates) == 0 {
		if len(keyless) > 0 {
			return fmt.Errorf("no usable upstream/key for model %q: %s has no usable key",
				d.req.ExposedModel, strings.Join(keyless, ", "))
		}
		return fmt.Errorf("no usable upstream/key for model %q", d.req.ExposedModel)
	}
	d.seq = candidates
	return nil
}

func (d *Dispatcher) cooled(providerID int, upstreamModel, pool string, now time.Time) bool {
	var count int64
	d.req.DB.Model(&database.UpstreamCooldown{}).
		Where("provider_id = ? AND upstream_model = ? AND key_pool = ? AND until > ?",
			providerID, upstreamModel, pool, now).Count(&count)
	return count > 0
}

func (d *Dispatcher) candidateKeys(p *database.Provider, pool string, now time.Time) ([]database.ApiKey, error) {
	q := d.req.DB.Where("provider_id = ? AND status = ?", p.ID, string(constants.KeyStatusActive))
	if pool != "" {
		q = q.Where("pool = ?", pool)
	}
	var keys []database.ApiKey
	if err := q.Order("sort_order asc, id asc").Find(&keys).Error; err != nil {
		return nil, err
	}
	// Filter out rate-limited keys still parked.
	out := keys[:0]
	for _, k := range keys {
		if k.RateLimitUntil != nil && k.RateLimitUntil.After(now) {
			continue
		}
		out = append(out, k)
	}
	return out, nil
}

// Do executes the dispatch, failovering over candidates. For streaming success it
// returns the upstream response body (SSE) already converted to the inbound
// style; callers copy it to the client.
func (d *Dispatcher) Do() (*DispatchResult, error) {
	if err := d.resolve(); err != nil {
		return nil, err
	}
	// Attempt budget. max_provider_attempts is the global ceiling (it includes
	// the first request); a route may narrow it further with its own
	// max_upstream_attempts. Without this the loop walked every candidate, so a
	// single request could fire far more upstream calls than configured.
	budget := GetInt("max_provider_attempts", 6)
	if budget < 1 {
		budget = 1
	}
	if d.routeBudget > 0 && d.routeBudget < budget {
		budget = d.routeBudget
	}

	var lastErr error
	for _, cand := range d.seq {
		if len(d.attempts) >= budget {
			break
		}
		// The caller went away: further upstream calls can only waste egress and
		// burn provider quota, and each would fail with "context canceled".
		if err := d.req.Ctx.Err(); err != nil {
			if n := len(d.attempts); n > 0 {
				d.markCancelSource(d.attempts[n-1], err)
			}
			lastErr = err
			break
		}
		res, err := d.attempt(cand)
		if err != nil {
			lastErr = err
			continue
		}
		// "200 OK + 0 tokens" auto-retry: when the provider opts in, a non-stream
		// success that produced no tokens is a degenerate upstream result — count
		// it as a failure and try the next candidate rather than delivering an
		// empty reply.
		if cand.Provider.RetryOnZeroToken && !d.req.Stream && res.Usage.TotalTokens == 0 {
			d.noteFailure(cand, 200)
			// Mark the attempt so the trail explains why a 200 was retried.
			if n := len(d.attempts); n > 0 {
				d.attempts[n-1].Error = strPtr("upstream returned 200 OK with 0 tokens")
			}
			lastErr = fmt.Errorf("upstream %s returned 200 OK with 0 tokens", cand.Provider.Name)
			continue
		}
		return res, nil
	}
	return nil, fmt.Errorf("all upstreams failed: %v", lastErr)
}

// markCancelSource attributes a cancelled attempt when the dispatch loop itself
// noticed the context died between attempts (so the last recorded attempt gets
// the reason even though its HTTP call may have failed with a bare wrapped
// context.Canceled).
// RedactProxyURL strips userinfo from a proxy URL so a persisted attempt trail
// never carries proxy credentials; host and port stay readable (the proxy
// itself is the diagnostic detail, its password is not).
func RedactProxyURL(u *string) *string {
	if u == nil || *u == "" {
		return nil
	}
	parsed, err := url.Parse(*u)
	if err != nil || parsed.Host == "" {
		redacted := "<REDACTED:proxy>"
		return &redacted
	}
	parsed.User = nil
	redacted := parsed.String()
	return &redacted
}

// nodeNoteOf resolves a node's display note (the "name" shown on the Nodes
// page) for the network attempt trail. It is a cheap primary-key lookup; a
// missing node or empty note leaves the field unset.
func nodeNoteOf(db *gorm.DB, nodeID int) *string {
	if nodeID <= 0 || db == nil {
		return nil
	}
	var note *string
	_ = db.Table("nodes").Select("note").Where("id = ?", nodeID).Scan(&note).Error
	if note == nil || strings.TrimSpace(*note) == "" {
		return nil
	}
	return note
}

func (d *Dispatcher) markCancelSource(rec *AttemptRecord, err error) {
	if rec == nil || rec.CancelSource != "" {
		return
	}
	if src := d.cancelSourceOf(err); src != "" {
		rec.CancelSource = src
	}
}

// cancelSourceOf decides the reason a cancelled context died. The downstream
// client's request context is the only one that can cancel on its own; when
// NoRequest is set there is no client, so our own context (timeout, lease
// watch, shutdown) is the cause.
func (d *Dispatcher) cancelSourceOf(err error) string {
	if err == nil {
		return ""
	}
	if d.req.NoRequest {
		return classifyCancelSource(err, true)
	}
	return classifyCancelSource(err, false)
}

// localSendError marks a failure to even build the call; it says nothing about
// the egress route, so it is neither retried on another route nor held against
// the node.
type localSendError struct{ error }

// sendUpstream makes one network call over one egress route and reports the
// node's health. It returns an error only when no response headers arrived;
// HTTP status handling stays with the caller.
func (d *Dispatcher) sendUpstream(egress Egress, url string, headers map[string]string, raw []byte, rec *AttemptRecord, na *NetworkAttempt) (*http.Response, error) {
	if egress.NodeKind == "agent" {
		h := make(map[string]string, len(headers)+1)
		for k, v := range headers {
			h[k] = v
		}
		start := time.Now()
		resp, err := SendThroughAgent(d.req.Ctx, egress, http.MethodPost, url, h, raw, 300*time.Second)
		if err != nil {
			return nil, err
		}
		d.recordNodeHealth(egress.NodeID, true, float64(time.Since(start).Milliseconds()))
		return resp, nil
	}
	route := NewRoute(egress.ProxyURL, egress.LocalAddress)
	client, err := d.req.Pool.Get(route, 15*time.Second, 300*time.Second)
	if err != nil {
		na.PoolTimeout = true
		return nil, localSendError{err}
	}
	httpReq, err := http.NewRequestWithContext(d.req.Ctx, http.MethodPost, url, bytes.NewReader(raw))
	if err != nil {
		return nil, localSendError{err}
	}
	for k, v := range headers {
		httpReq.Header.Set(k, v)
	}
	start := time.Now()
	tracker := &connectTrace{start: start}
	resp, err := client.Do(httpReq.WithContext(httptrace.WithClientTrace(httpReq.Context(), tracker.trace())))
	rec.ConnectMs = tracker.elapsed()
	if err != nil {
		return nil, err
	}
	d.recordNodeHealth(egress.NodeID, true, float64(time.Since(start).Milliseconds()))
	return resp, nil
}

func (d *Dispatcher) attempt(cand Candidate) (*DispatchResult, error) {
	n := len(d.attempts) + 1
	rec := &AttemptRecord{
		Attempt:         n,
		ProviderAttempt: intPtr(n),
		Method:          strPtr(http.MethodPost),
		Provider:        strPtr(cand.Provider.Name),
		ProviderID:      intPtr(cand.Provider.ID),
		KeyID:           intPtr(cand.Key.ID),
		KeyPreview:      strPtr(cand.Key.KeyPreview),
		Pool:            nullableString(cand.Upstream.KeyPool),
		UpstreamModel:   strPtr(cand.UpstreamModel),
	}
	start := time.Now()
	// Register the append first so it runs last: the recording helpers below
	// mutate the same pointer the deferred append captures.
	defer func() { d.attempts = append(d.attempts, rec) }()

	recordDuration := func() {
		dur := float64(time.Since(start).Milliseconds())
		rec.DurationMs = &dur
		if last := len(rec.NetworkAttempts) - 1; last >= 0 {
			rec.NetworkAttempts[last].DurationMs = &dur
		}
	}

	plainKey, err := ResolveCredential(d.req.Ctx, d.req.DB, cand.Provider, cand.Key, d.req.Cfg.Server.SecretKey)
	if err != nil {
		recordDuration()
		rec.Error = strPtr("resolve credential: " + err.Error())
		return nil, fmt.Errorf("resolve credential: %w", err)
	}

	adapter := ResolveAdapter(cand.Provider)
	// Some providers embed credential-derived values in the URL (Cloudflare's
	// account id), so the credential-aware form is preferred when the adapter
	// offers one.
	url := adapter.UpstreamURL()
	if cu, ok := adapter.(credentialURLProvider); ok {
		url = cu.UpstreamURLFor(plainKey)
	}
	var extraHeaders map[string]string
	if d.req.AnthropicBeta != "" && adapter.GetStyle() == constants.ApiStyleAnthropic {
		extraHeaders = map[string]string{"anthropic-beta": d.req.AnthropicBeta}
	}
	headers := adapter.Headers(plainKey, extraHeaders)
	rec.URL = strPtr(url)
	rec.ReqHeaders = redactRequestHeaders(headers)
	upstreamBody, err := d.buildUpstreamBody(cand, adapter.GetStyle())
	if err != nil {
		recordDuration()
		rec.Error = strPtr(err.Error())
		return nil, err
	}
	// An adapter may force streaming regardless of what the caller asked for
	// (the Codex backend only speaks SSE). The request is then received as a
	// stream and aggregated below, so the caller still gets one response.
	upstreamStream := d.req.Stream
	if s, ok := upstreamBody["stream"].(bool); ok && !d.req.Stream {
		upstreamStream = s
	}
	if upstreamStream {
		headers["Accept"] = "text/event-stream"
		rec.ReqHeaders = redactRequestHeaders(headers)
	}
	raw, _ := json.Marshal(upstreamBody)
	// The request body is attached after the outcome is known: only a level-3
	// capture includes it, and a failed attempt must not gain one just because it
	// was prepared before the response arrived.
	withReqBody := func() {
		if rec.ReqBody == nil {
			rec.ReqBody = captureValue(upstreamBody, logBodyCaptureMax())
		}
	}

	routes := ResolveEgressRoutes(d.req.DB, cand.Provider, d.req.Cfg.Server.SecretKey)
	var resp *http.Response
	for i, egress := range routes {
		d.egressNodeID = egress.NodeID
		rec.ProxyURL = RedactProxyURL(egress.ProxyURL)
		rec.LocalAddress = egress.LocalAddress
		rec.RouteType = strPtr(routeTypeOf(egress))
		rec.ConnectMs = nil
		rec.NetworkAttempts = append(rec.NetworkAttempts, NetworkAttempt{
			Attempt:   i + 1,
			NodeID:    intPtrOrNil(egress.NodeID),
			NodeNote:  nodeNoteOf(d.req.DB, egress.NodeID),
			RouteType: strPtr(routeTypeOf(egress)),
		})
		na := &rec.NetworkAttempts[len(rec.NetworkAttempts)-1]
		netStart := time.Now()

		var sendErr error
		resp, sendErr = d.sendUpstream(egress, url, headers, raw, rec, na)
		if sendErr == nil {
			break
		}
		msg := redactEgressText(sendErr.Error(), egress)
		rec.Error = strPtr(msg)
		na.Error = strPtr(msg)
		dur := float64(time.Since(netStart).Milliseconds())
		na.DurationMs = &dur
		if errors.As(sendErr, new(localSendError)) {
			rec.NetworkError = false
			recordDuration()
			return nil, fmt.Errorf("%s", msg)
		}
		rec.NetworkError = true
		if src := d.cancelSourceOf(sendErr); src != "" {
			rec.CancelSource = src
		}
		// The node carried the request and the upstream was merely slow: retrying
		// would replay a request the upstream may still be processing.
		if strings.Contains(sendErr.Error(), "timeout awaiting response headers") {
			recordDuration()
			return nil, fmt.Errorf("%s", msg)
		}
		d.recordNodeHealth(egress.NodeID, false, 0)
		// A cancelled caller, or the last route, ends the attempt; any other
		// network failure before response headers moves on to the next route.
		if d.req.Ctx.Err() != nil || i == len(routes)-1 {
			recordDuration()
			return nil, fmt.Errorf("%s", msg)
		}
	}
	rec.Error = nil
	rec.NetworkError = false
	rec.NetworkAttempts[len(rec.NetworkAttempts)-1].StatusCode = intPtr(resp.StatusCode)

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		d.lastUpstreamStatus = resp.StatusCode
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
		// Some upstreams echo the credential back in the error (e.g. OpenAI's
		// "Incorrect API key provided: sk-…"); never persist or return it.
		b = []byte(redactSecrets(string(b), plainKey))
		recordDuration()
		rec.StatusCode = intPtr(resp.StatusCode)
		rec.ErrorClass = strPtr(string(adapter.Classify(resp.StatusCode, nil)))
		rec.RespHeaders = redactedResponseHeaders(resp.Header)
		level := d.captureLevel(true)
		if level == LogLevelBodies || level == LogLevelError {
			rec.RespBody = captureBody(b, logBodyCaptureMax())
			rec.ReqBody = nil
		} else if level == LogLevelHeaders {
			rec.RespBody = nil
		}
		// Level 4 splits the response body out of the message; the others keep the
		// short form with a truncated body, which is what the error column shows.
		var errMsg string
		if level == LogLevelError {
			errMsg = redactSecrets(fmt.Sprintf("upstream %s returned %d", cand.Provider.Name, resp.StatusCode), plainKey)
		} else {
			errMsg = redactSecrets(fmt.Sprintf("upstream %s returned %d: %s", cand.Provider.Name, resp.StatusCode, truncate(string(b), 300)), plainKey)
			if level == LogLevelBodies {
				withReqBody()
			}
		}
		rec.Error = strPtr(errMsg)
		d.noteFailure(cand, resp.StatusCode)
		return nil, fmt.Errorf("%s", errMsg)
	}

	d.noteSuccess(cand)
	rec.StatusCode = intPtr(resp.StatusCode)
	rec.ErrorClass = strPtr("ok")
	rec.RespHeaders = redactedResponseHeaders(resp.Header)

	upstreamFormat := UpstreamFormat(adapter.GetStyle())
	inboundFormat := InboundFormat(string(d.req.InboundStyle))

	if upstreamStream {
		level := d.captureLevel(false)
		streamBody := io.ReadCloser(resp.Body)
		if level == LogLevelBodies {
			rec.respCapture = newBodyCapture(logBodyCaptureMax())
			streamBody = &captureReader{src: resp.Body, c: rec.respCapture}
			withReqBody()
		}
		stream := d.convertStream(streamBody, upstreamFormat, inboundFormat, cand.UpstreamModel)
		// Record the duration here: this covers the forced-stream aggregate
		// below as well, which would otherwise return before the call.
		recordDuration()
		// The caller asked for one response but the adapter forced a stream:
		// drain the converted SSE here and answer with a single body, which is
		// the contract a non-streaming client expects.
		if !d.req.Stream {
			return d.aggregateStream(stream, resp, rec, cand)
		}
		ready := make(chan struct{})
		res := &DispatchResult{
			StatusCode: http.StatusOK, Stream: stream, Headers: resp.Header,
			Provider: cand.Provider, Key: cand.Key, Upstream: cand.UpstreamModel,
			UpstreamStyle: string(adapter.GetStyle()),
			UsageReady:    ready,
		}
		// Tee the converted downstream SSE to accumulate usage + first-token time.
		res.Stream = newUsageTee(stream, res, ready)
		return res, nil
	}

	defer resp.Body.Close()
	bodyBytes, _ := io.ReadAll(resp.Body)
	recordDuration()
	level := d.captureLevel(false)
	if level == LogLevelBodies || level == LogLevelError {
		rec.RespBody = captureBody(bodyBytes, logBodyCaptureMax())
	}
	if level == LogLevelBodies {
		withReqBody()
	}
	outBody, err := d.convertResponse(bodyBytes, upstreamFormat, inboundFormat, cand.UpstreamModel)
	if err != nil {
		rec.Error = strPtr(err.Error())
		return nil, err
	}
	usage := extractUsage(bodyBytes)
	rec.PromptTokens = usage.PromptTokens
	rec.CompletionTokens = usage.CompletionTokens
	rec.TotalTokens = usage.TotalTokens
	return &DispatchResult{
		StatusCode: http.StatusOK, Body: outBody, Headers: resp.Header,
		Provider: cand.Provider, Key: cand.Key, Upstream: cand.UpstreamModel,
		UpstreamStyle: string(adapter.GetStyle()),
		Usage:         usage,
	}, nil
}

// aggregateStream drains a converted SSE stream and returns one non-streaming
// response in the caller's inbound protocol. A Responses stream ends with a
// `response.completed` event whose `response` is the finished object, so that
// object is the answer; a chat-completions stream is folded from its deltas.
// An empty or unparseable stream is reported as an upstream failure instead of
// a bare 200, which a non-streaming client would render as an empty reply.
func (d *Dispatcher) aggregateStream(stream *convertedStream, resp *http.Response, rec *AttemptRecord, cand Candidate) (*DispatchResult, error) {
	defer stream.Close()
	raw, err := io.ReadAll(stream)
	if err != nil {
		rec.Error = strPtr(err.Error())
		return nil, err
	}
	outBody, usage, aerr := aggregateSSE(raw, InboundFormat(string(d.req.InboundStyle)))
	if aerr != nil {
		// A stream that did not finish is an upstream failure. Its body is what
		// explains why, so it is kept at the error level, like any non-2xx reply.
		if level := d.captureLevel(true); level == LogLevelBodies || level == LogLevelError {
			rec.RespBody = captureBody(raw, logBodyCaptureMax())
		}
		rec.Error = strPtr(aerr.Error())
		return nil, aerr
	}
	// Same capture rule as the ordinary non-stream path: bodies are stored only
	// at the level that asks for them, never because a stream happened to pass.
	// The converted reply is what the client received, so it replaces the raw
	// upstream SSE the stream tee may have collected.
	usage = stream.upstreamUsage(usage)
	rec.respCapture = nil
	if d.captureLevel(false) == LogLevelBodies {
		rec.RespBody = captureBody(outBody, logBodyCaptureMax())
	}
	rec.PromptTokens = usage.PromptTokens
	rec.CompletionTokens = usage.CompletionTokens
	rec.TotalTokens = usage.TotalTokens
	return &DispatchResult{
		StatusCode: http.StatusOK, Body: outBody, Headers: resp.Header,
		Provider: cand.Provider, Key: cand.Key, Upstream: cand.UpstreamModel,
		UpstreamStyle: string(ResolveAdapter(cand.Provider).GetStyle()),
		Usage:         usage,
	}, nil
}

// aggregateSSE folds an SSE body into a single response of the given protocol,
// returning the usage reported by the stream.
func aggregateSSE(raw []byte, format types.RelayFormat) ([]byte, Usage, error) {
	dec := newSSEReader(bytes.NewReader(raw))
	var (
		lastFull   []byte
		incomplete []byte
		chat       map[string]any
		content    strings.Builder
		reasoning  strings.Builder
		toolCalls  = map[int]map[string]any{}
		finish     any
		usage      Usage
		sawFailure bool
	)
	for {
		data, _, ok := dec.Next()
		if !ok {
			break
		}
		data = strings.TrimSpace(data)
		if data == "" || data == "[DONE]" {
			continue
		}
		var frame map[string]any
		if json.Unmarshal([]byte(data), &frame) != nil {
			continue
		}
		var counts usageCounts
		counts.observe(frame)
		if u := counts.usage(); u.TotalTokens > 0 {
			usage = u
		}
		switch format {
		case types.RelayFormatOpenAIResponses:
			// Several events carry the whole response object (created, in_progress,
			// completed, incomplete, failed), so its presence proves nothing. The
			// object's own status is what says whether the run finished, and the
			// final event is kept so its nested usage can be read.
			inner, _ := frame["response"].(map[string]any)
			status, _ := inner["status"].(string)
			switch status {
			case "completed":
				lastFull, _ = json.Marshal(inner)
			case "incomplete":
				incomplete, _ = json.Marshal(inner)
			case "failed":
				sawFailure = true
			}
		case types.RelayFormatOpenAI:
			// Deltas are folded into a single choice, so a reply carrying
			// several cannot be represented. Refusing is better than silently
			// merging the candidates into one garbled message.
			if choices, ok := frame["choices"].([]any); ok {
				for _, raw := range choices {
					choice, _ := raw.(map[string]any)
					if idx, ok := choice["index"].(float64); ok && idx != 0 {
						return nil, usage, fmt.Errorf("upstream returned several choices; a stream can only be folded into a single-choice response")
					}
				}
			}
			chat = foldChatChunk(frame, chat, &content, &reasoning, toolCalls, &finish)
		default:
			return nil, Usage{}, fmt.Errorf("a %s stream cannot be folded into one response; request a stream instead", format)
		}
	}
	if format == types.RelayFormatOpenAIResponses {
		// A completed run is the answer. An incomplete one is a real result too
		// (the output hit its token limit), so it is passed through as-is. A
		// failed run, or a stream that stopped before any final event, is an
		// upstream failure and must not be dressed up as a success.
		if sawFailure || (lastFull == nil && incomplete == nil) {
			return nil, usage, fmt.Errorf("upstream stream ended without a completed response")
		}
		if lastFull != nil {
			return lastFull, usage, nil
		}
		return incomplete, usage, nil
	}
	if chat == nil {
		return nil, usage, fmt.Errorf("upstream stream ended without a completed response")
	}
	choices, _ := chat["choices"].([]any)
	if len(choices) == 0 {
		if content.Len() == 0 && len(toolCalls) == 0 {
			return nil, usage, fmt.Errorf("upstream stream ended without a completed response")
		}
		choices = []any{map[string]any{"index": 0, "message": map[string]any{}}}
		chat["choices"] = choices
	}
	choice, _ := choices[0].(map[string]any)
	msg, _ := choice["message"].(map[string]any)
	if msg == nil {
		msg = map[string]any{}
		choice["message"] = msg
	}
	finishReason := "stop"
	if s, ok := finish.(string); ok && s != "" {
		finishReason = s
	}
	msg["role"] = "assistant"
	if len(toolCalls) > 0 {
		msg["tool_calls"] = orderedToolCalls(toolCalls)
		if finishReason == "stop" {
			finishReason = "tool_calls"
		}
	}
	msg["content"] = content.String()
	if reasoning.Len() > 0 {
		msg["reasoning_content"] = reasoning.String()
	}
	choice["finish_reason"] = finishReason
	if chat["usage"] == nil {
		chat["usage"] = map[string]any{
			"prompt_tokens": usage.PromptTokens, "completion_tokens": usage.CompletionTokens,
			"total_tokens": usage.TotalTokens,
		}
	}
	chat["object"] = "chat.completion"
	out, err := json.Marshal(chat)
	if err != nil {
		return nil, usage, err
	}
	return out, usage, nil
}

// foldChatChunk merges one chat.completion.chunk into an accumulating response.
func foldChatChunk(frame, acc map[string]any, content, reasoning *strings.Builder, toolCalls map[int]map[string]any, finish *any) map[string]any {
	if acc == nil {
		acc = map[string]any{}
		for _, k := range []string{"id", "model", "created", "system_fingerprint"} {
			if v, ok := frame[k]; ok {
				acc[k] = v
			}
		}
	}
	if u, ok := frame["usage"].(map[string]any); ok {
		acc["usage"] = u
	}
	choices, _ := frame["choices"].([]any)
	for _, raw := range choices {
		choice, _ := raw.(map[string]any)
		if choice == nil {
			continue
		}
		if fr, ok := choice["finish_reason"]; ok && fr != nil {
			*finish = fr
		}
		delta, _ := choice["delta"].(map[string]any)
		if delta == nil {
			continue
		}
		if s, ok := delta["content"].(string); ok {
			content.WriteString(s)
		}
		if s, ok := delta["reasoning_content"].(string); ok {
			reasoning.WriteString(s)
		}
		if s, ok := delta["reasoning"].(string); ok {
			reasoning.WriteString(s)
		}
		calls, _ := delta["tool_calls"].([]any)
		for _, rawCall := range calls {
			call, _ := rawCall.(map[string]any)
			if call == nil {
				continue
			}
			idx := 0
			if n, ok := call["index"].(float64); ok {
				idx = int(n)
			}
			slot := toolCalls[idx]
			if slot == nil {
				slot = map[string]any{"type": "function"}
				toolCalls[idx] = slot
			}
			// Continuation chunks repeat the tool call without an id; a null
			// must not wipe the id the first chunk established.
			if v, ok := call["id"]; ok && v != nil {
				slot["id"] = v
			}
			if fn, ok := call["function"].(map[string]any); ok {
				cur, _ := slot["function"].(map[string]any)
				if cur == nil {
					cur = map[string]any{}
					slot["function"] = cur
				}
				if v, ok := fn["name"]; ok {
					cur["name"] = v
				}
				if v, ok := fn["arguments"].(string); ok {
					prev, _ := cur["arguments"].(string)
					cur["arguments"] = prev + v
				}
			}
		}
	}
	return acc
}

// orderedToolCalls returns the accumulated tool calls by their stream index.
func orderedToolCalls(toolCalls map[int]map[string]any) []any {
	keys := make([]int, 0, len(toolCalls))
	for k := range toolCalls {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	out := make([]any, 0, len(keys))
	for _, k := range keys {
		out = append(out, toolCalls[k])
	}
	return out
}

func (d *Dispatcher) buildUpstreamBody(cand Candidate, upstreamStyle constants.ApiStyle) (map[string]any, error) {
	inbound := parseRequestDTO(d.req.Body, d.req.InboundStyle)
	target := UpstreamFormat(upstreamStyle)
	meta := &convmeta.Values{
		OriginModelName:     d.req.ExposedModel,
		UpstreamModelName:   cand.UpstreamModel,
		ChannelMetaAttached: true,
		Options: &convmeta.Options{
			Claude: convmeta.ClaudeOptions{
				DefaultMaxTokens: func(string) int { return d.defaultMaxTokens() },
			},
		},
	}
	res, err := relayconvert.ConvertRequest(d.req.Ctx, meta, target, inbound)
	if err != nil {
		return nil, fmt.Errorf("convert request: %w", err)
	}
	raw, err := json.Marshal(res.Value)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	// Ensure model is the upstream model.
	out["model"] = cand.UpstreamModel
	// OpenAI-style upstreams: optionally remap role "developer" -> "system"
	// (per-provider toggle, default on) so older upstreams don't reject it.
	if upstreamStyle == constants.ApiStyleOpenAI && cand.Provider.NormalizeDeveloperRoleToSystem {
		normalizeDeveloperRoles(out)
	}
	if adapter := ResolveAdapter(cand.Provider); adapter != nil {
		out = adapter.PrepareBody(out)
	}
	if upstreamStyle == constants.ApiStyleOpenAIResponses && d.req.InboundStyle != constants.ApiStyleOpenAIResponses {
		tools, _ := out["tools"].([]any)
		for _, item := range tools {
			tool, _ := item.(map[string]any)
			if tool["type"] == "function" && tool["strict"] == nil {
				tool["strict"] = false
			}
		}
	}
	return out, nil
}

// defaultMaxTokens resolves the max_tokens injected when an OpenAI-style request
// reaches a Claude upstream without one: the exposed model's configured output
// cap (limit_output), else claudeDefaultMaxTokens. The result is cached for the
// request so failover attempts do not re-read the model row.
func (d *Dispatcher) defaultMaxTokens() int {
	if d.maxTokens > 0 {
		return d.maxTokens
	}
	d.maxTokens = claudeDefaultMaxTokens
	var m database.ExposedModel
	if err := d.req.DB.Select("limit_output").Where("model_id = ?", d.req.ExposedModel).
		Limit(1).Find(&m).Error; err != nil {
		slog.Warn("default max tokens lookup failed", "model", d.req.ExposedModel, "err", err)
	} else if m.LimitOutput != nil && *m.LimitOutput > 0 {
		d.maxTokens = *m.LimitOutput
	}
	return d.maxTokens
}

func (d *Dispatcher) convertResponse(raw []byte, from, to types.RelayFormat, model string) ([]byte, error) {
	respDTO, err := parseResponseDTO(raw, from)
	if err != nil {
		return nil, err
	}
	meta := &convmeta.Values{OriginModelName: d.req.ExposedModel, UpstreamModelName: model, ChannelMetaAttached: true}
	res, err := relayconvert.ConvertResponse(d.req.Ctx, meta, to, respDTO)
	if err != nil {
		return nil, fmt.Errorf("convert response: %w", err)
	}
	return json.Marshal(res.Value)
}

func (d *Dispatcher) convertStream(body io.ReadCloser, from, to types.RelayFormat, model string) *convertedStream {
	pr, pw := io.Pipe()
	stream := &convertedStream{PipeReader: pr}
	go func() {
		defer body.Close()
		defer pw.Close()
		state, err := relayconvert.NewResponseStreamState(from, to, relayconvert.ResponseStreamOptions{
			Model:        d.req.ExposedModel,
			IncludeUsage: true,
		})
		if err != nil {
			_ = pw.CloseWithError(err)
			return
		}
		dec := newSSEReader(body)
		meta := &convmeta.Values{OriginModelName: d.req.ExposedModel, UpstreamModelName: model, ChannelMetaAttached: true}
		for {
			data, event, ok := dec.Next()
			if !ok {
				break
			}
			stream.observe(data)
			chunkDTO, err := parseStreamChunk(data, event, from)
			if err != nil || chunkDTO == nil {
				continue
			}
			results, err := relayconvert.ConvertStreamResponseChunk(d.req.Ctx, meta, state, chunkDTO)
			if err != nil {
				continue
			}
			for _, r := range results {
				if b, err := json.Marshal(r.Value); err == nil {
					writeSSE(pw, b)
				}
			}
		}
		if finals, err := relayconvert.FinalizeStreamResponse(d.req.Ctx, meta, state); err == nil {
			for _, r := range finals {
				if b, err := json.Marshal(r.Value); err == nil {
					writeSSE(pw, b)
				}
			}
		}
		pw.Write([]byte("data: [DONE]\n\n"))
	}()
	return stream
}

func (d *Dispatcher) noteFailure(cand Candidate, status int) {
	db := d.req.DB
	_ = db.Model(&database.ApiKey{}).Where("id = ?", cand.Key.ID).
		UpdateColumn("failed_count", gorm.Expr("failed_count + 1")).Error
	// Simple cooldown on 429/5xx per route upstream config (default 180s).
	codes := []int{}
	database.DecodeJSON(cand.Upstream.CooldownStatusCodes, &codes)
	if len(codes) == 0 {
		codes = []int{0, 429, 500, 502, 503, 504}
	}
	if containsInt(codes, status) {
		secs := cand.Upstream.CooldownSeconds
		if secs <= 0 {
			secs = GetInt("upstream_cooldown_seconds", 180)
		}
		until := time.Now().UTC().Add(time.Duration(secs) * time.Second)
		cd := database.UpstreamCooldown{
			ProviderID: cand.Provider.ID, UpstreamModel: cand.UpstreamModel,
			KeyPool: cand.Upstream.KeyPool, Until: until,
			TriggerStatus: status, TriggerSource: "global", TriggeredAt: time.Now().UTC(),
		}
		_ = db.Where("provider_id = ? AND upstream_model = ? AND key_pool = ?",
			cand.Provider.ID, cand.UpstreamModel, cand.Upstream.KeyPool).FirstOrCreate(&cd).Error
		_ = db.Model(&database.UpstreamCooldown{}).
			Where("provider_id = ? AND upstream_model = ? AND key_pool = ?",
				cand.Provider.ID, cand.UpstreamModel, cand.Upstream.KeyPool).
			Updates(map[string]any{"until": until, "trigger_status": status, "triggered_at": time.Now().UTC()}).Error
	}
}

func (d *Dispatcher) noteSuccess(cand Candidate) {
	now := time.Now().UTC()
	db := d.req.DB
	_ = db.Model(&database.ApiKey{}).Where("id = ?", cand.Key.ID).
		Updates(map[string]any{"failed_count": 0, "last_used_at": now}).Error
	_ = db.Where("provider_id = ? AND upstream_model = ? AND key_pool = ?",
		cand.Provider.ID, cand.UpstreamModel, cand.Upstream.KeyPool).
		Delete(&database.UpstreamCooldown{}).Error
}

func containsInt(s []int, v int) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// ---- DTO parsing helpers --------------------------------------------------

func parseRequestDTO(body map[string]any, style constants.ApiStyle) any {
	raw, _ := json.Marshal(body)
	switch style {
	case constants.ApiStyleAnthropic:
		var req dto.ClaudeRequest
		_ = json.Unmarshal(raw, &req)
		return &req
	case constants.ApiStyleOpenAIResponses:
		var req dto.OpenAIResponsesRequest
		_ = json.Unmarshal(raw, &req)
		return &req
	case constants.ApiStyleGemini:
		var req dto.GeminiChatRequest
		_ = json.Unmarshal(raw, &req)
		return &req
	default:
		var req dto.GeneralOpenAIRequest
		_ = json.Unmarshal(raw, &req)
		return &req
	}
}

func parseResponseDTO(raw []byte, from types.RelayFormat) (any, error) {
	switch from {
	case types.RelayFormatClaude:
		var r dto.ClaudeResponse
		if err := json.Unmarshal(raw, &r); err != nil {
			return nil, err
		}
		return &r, nil
	case types.RelayFormatOpenAIResponses:
		var r dto.OpenAIResponsesResponse
		if err := json.Unmarshal(raw, &r); err != nil {
			return nil, err
		}
		return &r, nil
	case types.RelayFormatGemini:
		var r dto.GeminiChatResponse
		if err := json.Unmarshal(raw, &r); err != nil {
			return nil, err
		}
		return &r, nil
	default:
		var r dto.OpenAITextResponse
		if err := json.Unmarshal(raw, &r); err != nil {
			return nil, err
		}
		return &r, nil
	}
}

func parseStreamChunk(data, event string, from types.RelayFormat) (any, error) {
	switch from {
	case types.RelayFormatClaude:
		var c dto.ClaudeResponse
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return nil, err
		}
		return &c, nil
	case types.RelayFormatOpenAIResponses:
		var c dto.ResponsesStreamResponse
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return nil, err
		}
		return &c, nil
	case types.RelayFormatGemini:
		var c dto.GeminiChatResponse
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return nil, err
		}
		return &c, nil
	default:
		var c dto.ChatCompletionsStreamResponse
		if err := json.Unmarshal([]byte(data), &c); err != nil {
			return nil, err
		}
		return &c, nil
	}
}

func writeSSE(w io.Writer, data []byte) {
	_, _ = w.Write([]byte("data: "))
	_, _ = w.Write(data)
	_, _ = w.Write([]byte("\n\n"))
}

// sseReader is a minimal SSE line parser.
type sseReader struct {
	r    *bufio.Reader
	done bool
}

func newSSEReader(r io.Reader) *sseReader {
	return &sseReader{r: bufio.NewReader(r)}
}

func (s *sseReader) Next() (data, event string, ok bool) {
	var dataLines []string
	for {
		line, err := s.r.ReadString('\n')
		if err != nil && line == "" {
			return "", "", false
		}
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			if len(dataLines) > 0 {
				return strings.Join(dataLines, "\n"), event, true
			}
			if err != nil {
				return "", "", false
			}
			continue
		}
		if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		} else if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		}
		if err != nil {
			if len(dataLines) > 0 {
				return strings.Join(dataLines, "\n"), event, true
			}
			return "", "", false
		}
	}
}

// recordNodeHealth updates a node's EWMA latency + failure count and appends a
// health sample (used by the health-history view). Consecutive failures reaching
// max_proxy_failures take the node out of rotation until the resurrector or an
// operator's probe revives it.
func (d *Dispatcher) recordNodeHealth(nodeID int, success bool, latencyMs float64) {
	recordNodeHealthDB(d.req.Ctx, d.req.DB, nodeID, success, latencyMs)
}

func recordNodeHealthDB(ctx context.Context, db *gorm.DB, nodeID int, success bool, latencyMs float64) {
	if nodeID == 0 || (!success && ctx.Err() != nil) {
		return
	}
	now := time.Now().UTC()

	nodes := db.Model(&database.Node{}).Where("id = ?", nodeID)
	if success {
		var node database.Node
		if err := db.First(&node, nodeID).Error; err == nil {
			ApplyNodeLatency(&node, latencyMs)
			updates := map[string]any{
				"last_checked_at": now, "failed_count": 0,
				"latency_ms": node.LatencyMs, "latency_ewma": node.LatencyEWMA,
			}
			nodes.Updates(updates)
			db.Model(&database.Node{}).Where("id = ? AND enabled = ?", nodeID, true).
				Updates(map[string]any{"status": string(constants.NodeStatusActive), "disabled_reason": nil})
		}
	} else {
		nodes.Updates(map[string]any{"last_checked_at": now, "failed_count": gorm.Expr("failed_count + 1")})
		if limit := GetInt("max_proxy_failures", 3); limit > 0 {
			reason := fmt.Sprintf("%d consecutive request failures", limit)
			db.Model(&database.Node{}).
				Where("id = ? AND enabled = ? AND failed_count >= ?", nodeID, true, limit).
				Updates(map[string]any{"status": string(constants.NodeStatusDisabled), "disabled_reason": reason})
		}
	}

	sample := database.NodeHealthSample{
		NodeID: nodeID, TS: now, Source: "request", Success: success,
	}
	if latencyMs > 0 {
		sample.LatencyMs = &latencyMs
	}
	db.Create(&sample)
}

// normalizeDeveloperRoles rewrites OpenAI "developer" role messages to "system".
func normalizeDeveloperRoles(body map[string]any) {
	msgs, ok := body["messages"].([]any)
	if !ok {
		return
	}
	for _, m := range msgs {
		if mm, ok := m.(map[string]any); ok {
			if r, _ := mm["role"].(string); r == "developer" {
				mm["role"] = "system"
			}
		}
	}
}
