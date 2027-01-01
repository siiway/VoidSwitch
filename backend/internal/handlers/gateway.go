package handlers

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// gatewayAuth resolves the caller's Void-Token from the Authorization bearer and
// loads the owning user. Returns false (having written a 401) on failure.
func (a *App) gatewayAuth(c *gin.Context) (*database.VoidToken, *database.User, bool) {
	raw := ""
	if auth := c.GetHeader("Authorization"); strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		raw = strings.TrimSpace(auth[len("bearer "):])
	}
	if raw == "" {
		raw = strings.TrimSpace(c.GetHeader("X-API-Key"))
	}
	if raw == "" {
		a.fail(c, http.StatusUnauthorized, "Missing API key.")
		return nil, nil, false
	}
	hash := core.HashToken(raw)
	var token database.VoidToken
	if err := a.GDB.Where("token_hash = ? AND deleted = ?", hash, false).First(&token).Error; err != nil || !token.Enabled {
		a.fail(c, http.StatusUnauthorized, "Invalid API key.")
		return nil, nil, false
	}
	if token.ExpiresAt != nil && token.ExpiresAt.Before(time.Now().UTC()) {
		a.fail(c, http.StatusUnauthorized, "API key expired.")
		return nil, nil, false
	}
	var user database.User
	if err := a.GDB.Where("id = ?", token.UserID).First(&user).Error; err != nil || !user.Enabled {
		a.fail(c, http.StatusUnauthorized, "Token owner disabled.")
		return nil, nil, false
	}
	return &token, &user, true
}

// passthroughModelRef is one visible passthrough id plus the model card that
// carries its metadata and access control (nil when no card exists).
type passthroughModelRef struct {
	id           string
	row          *database.ExposedModel
	providerName string
	// exposed is the id without its "<provider-slug>/" prefix, kept so a cardless
	// passthrough model can be labelled without re-deriving it from the id.
	exposed string
}

// visiblePassthroughModels lists the passthrough models a caller may actually
// call: enabled providers whose passthrough is on, ids permitted by the token's
// allow-list, and ids the caller's role groups may reach. A passthrough id keeps
// its access control on an exposed-model row of the same id (created when an
// admin sets role groups on the model card); without one it is staff-only,
// matching a regular model with no groups selected.
//
// An id that owns a route is an ordinary model: it is listed from the exposed
// catalog instead, so it is excluded here to avoid advertising it twice.
func (a *App) visiblePassthroughModels(token *database.VoidToken, uv *core.UserView) []passthroughModelRef {
	var providers []database.Provider
	a.GDB.Where("enabled = ? AND passthrough_enabled = ?", true, true).Order("slug").Find(&providers)
	if len(providers) == 0 {
		return nil
	}

	candidates := make([]string, 0, len(providers))
	perProvider := make([][]string, len(providers))
	exposedByID := make(map[string]string, len(candidates))
	for pi := range providers {
		p := &providers[pi]
		for _, entry := range services.ReadMappings(p.PassthroughModels) {
			exposed := entry.Exposed
			if exposed == "" {
				continue
			}
			id := p.Slug + "/" + exposed
			if !modelAllowedForToken(token, id) {
				continue
			}
			perProvider[pi] = append(perProvider[pi], id)
			exposedByID[id] = exposed
			candidates = append(candidates, id)
		}
	}
	if len(candidates) == 0 {
		return nil
	}

	// One query for every candidate's card keeps this off N+1.
	rowsByID := make(map[string]*database.ExposedModel, len(candidates))
	ids := make([]int, 0, len(candidates))
	if candidates != nil {
		var rows []database.ExposedModel
		a.GDB.Where("model_id IN ?", candidates).Find(&rows)
		for i := range rows {
			rowsByID[rows[i].ModelID] = &rows[i]
			ids = append(ids, rows[i].ID)
		}
	}
	routedIDs := make(map[int]bool, len(ids))
	if len(ids) > 0 {
		var routeRows []database.Route
		a.GDB.Select("exposed_model_id").Where("exposed_model_id IN ?", ids).Find(&routeRows)
		for i := range routeRows {
			routedIDs[routeRows[i].ExposedModelID] = true
		}
	}

	isStaff := uv.IsStaff()
	out := []passthroughModelRef{}
	for pi := range perProvider {
		for _, id := range perProvider[pi] {
			row := rowsByID[id]
			if row != nil {
				if routedIDs[row.ID] {
					continue
				}
				// Members must not see a hidden passthrough model.
				if !isStaff && !row.Enabled {
					continue
				}
			}
			var groups []int
			if row != nil {
				database.DecodeJSON(row.AllowedRoleGroupIDs, &groups)
			}
			if !passthroughAllowedForGroups(groups, uv.GroupIDs, isStaff) {
				continue
			}
			out = append(out, passthroughModelRef{
				id: id, exposed: exposedByID[id], row: row, providerName: providers[pi].Name,
			})
		}
	}
	return out
}

// gatewayModelItem is one entry of the `/v1/models` payload (the PY contract):
// identity plus the merged downstream config a client should apply.
//
// `fallbackName` labels a passthrough id that has no model card: a cardless
// passthrough model would otherwise be persisted by a client under its raw
// "<slug>/<id>" form. Its real limits are unknown to the gateway, so none are
// invented — a client applies its own defaults.
func gatewayModelItem(id string, created int64, m *database.ExposedModel, slot *database.ExposedModel, mdIndex map[string]any, fallbackName string) gin.H {
	item := gin.H{"id": id, "object": "model", "created": created, "owned_by": "voidswitch"}
	// `slot` carries metadata for a passthrough id (its model card, when one
	// exists); regular models are their own slot.
	meta := m
	if meta == nil {
		meta = slot
	}
	if meta == nil {
		// Both blocks stay objects on the wire: the plugin picks between them by
		// object-ness, and a null would break that choice.
		item["opencode"] = map[string]any{}
		item["opencode_v2"] = map[string]any{}
		if name := strings.TrimSpace(fallbackName); name != "" {
			item["opencode"] = map[string]any{"name": name}
			item["opencode_v2"] = map[string]any{"name": name}
			item["display_name"] = name
		}
		return item
	}
	var devEntry any
	if meta.ModelsDevID != nil && *meta.ModelsDevID != "" {
		devEntry = mdIndex[*meta.ModelsDevID]
	}
	item["opencode"] = services.BuildOpencodeConfig(meta, devEntry)
	item["opencode_v2"] = services.BuildOpencodeConfigV2(meta, devEntry)
	if meta.DisplayName != nil && *meta.DisplayName != "" {
		item["display_name"] = *meta.DisplayName
	}
	if meta.Description != nil && *meta.Description != "" {
		item["description"] = *meta.Description
	}
	return item
}

// modelsDevIndex resolves every advertised model's models.dev entry in one pass,
// so rendering the list does not query the registry per model.
func (a *App) modelsDevIndex() map[string]any {
	out := map[string]any{}
	var rows []database.ModelsDevCache
	a.GDB.Find(&rows)
	byProvider := make(map[string]map[string]any, len(rows))
	for i := range rows {
		var data map[string]any
		database.DecodeJSON(rows[i].Data, &data)
		if data != nil {
			byProvider[rows[i].ID] = data
		}
	}
	// Registry ids are "provider/model"; resolve that pair out of the cached
	// provider blobs.
	var exposed []database.ExposedModel
	a.GDB.Select("models_dev_id").Where("models_dev_id IS NOT NULL AND models_dev_id <> ''").Find(&exposed)
	for i := range exposed {
		id := *exposed[i].ModelsDevID
		if _, done := out[id]; done {
			continue
		}
		provider, mid, ok := splitModelsDevID(id)
		if !ok {
			continue
		}
		providerBlob, ok := byProvider[provider]
		if !ok {
			continue
		}
		models, ok := providerBlob["models"].(map[string]any)
		if !ok {
			continue
		}
		if entry, ok := models[mid]; ok {
			out[id] = entry
		}
	}
	return out
}

// splitModelsDevID splits "provider/model" at the first slash.
func splitModelsDevID(id string) (provider, model string, ok bool) {
	for i := 0; i < len(id); i++ {
		if id[i] == '/' {
			return id[:i], id[i+1:], true
		}
	}
	return "", "", false
}

func (a *App) keylessProviderIDs() map[int]bool {
	var rows []struct {
		ProviderID int
	}
	a.GDB.Model(&database.ApiKey{}).
		Select("provider_id").
		Where("provider_id IS NOT NULL").
		Group("provider_id").
		Having("COUNT(*) FILTER (WHERE status = ?) = 0", string(constants.KeyStatusActive)).
		Scan(&rows)
	out := make(map[int]bool, len(rows))
	for _, r := range rows {
		out[r.ProviderID] = true
	}
	return out
}

// gatewayModels returns the OpenAI-compatible model list: every model the
// presenting token may actually call. That is the enabled exposed models plus
// the enabled providers' passthrough whitelists, each filtered by the token
// allow-list and (for non-staff) role-group access — the same gates a real call
// passes, so the list never advertises an id that would be rejected.
func (a *App) gatewayModels(c *gin.Context) {
	token, user, ok := a.gatewayAuth(c)
	if !ok {
		return
	}
	a.serveModels(c, token, a.gatewayUserView(user))
}

func (a *App) serveModels(c *gin.Context, token *database.VoidToken, uv *core.UserView) {
	data, err := a.advertisedModels(token, uv)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"object": "list", "data": data})
}

// advertisedModels builds the `/v1/models` payload for one caller.
func (a *App) advertisedModels(token *database.VoidToken, uv *core.UserView) ([]gin.H, error) {
	models, refs, err := a.loadModelsWithUpstreams()
	if err != nil {
		return nil, err
	}
	mdIndex := a.modelsDevIndex()
	cats := a.categoryLookup()

	data := make([]gin.H, 0, len(models))
	seen := make(map[string]bool, len(models))
	push := func(item gin.H) {
		id, _ := item["id"].(string)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		data = append(data, item)
	}

	// A model whose every upstream sits on a keyless provider cannot serve a
	// call, so it is not advertised: the list promises only callable ids.
	keyless := a.keylessProviderIDs()

	for i := range models {
		m := &models[i]
		if !m.Enabled || len(refs[m.ID]) == 0 {
			continue
		}
		if !a.anyUpstreamServable(m.ID, keyless) {
			continue
		}
		if !modelAllowedForToken(token, m.ModelID) {
			continue
		}
		if !uv.IsStaff() && !services.ModelAllowedForGroups(m, uv.GroupIDs, false) {
			continue
		}
		// created is 0 for every entry, matching the Python contract: the field
		// exists for OpenAI-client compatibility, not as model metadata, and a
		// per-model timestamp made clients treat the list as changing.
		push(labelledModelItem(gatewayModelItem(m.ModelID, 0, m, nil, mdIndex, ""), m, cats, ""))
	}

	// Passthrough models are callable as "<provider-slug>/<exposed-id>" but have
	// no route of their own, so they are enumerated from the providers and gated
	// exactly like a regular model.
	for _, pt := range a.visiblePassthroughModels(token, uv) {
		push(labelledModelItem(gatewayModelItem(pt.id, 0, nil, pt.row, mdIndex, pt.exposed), pt.row, cats, pt.providerName))
	}
	return data, nil
}

// labelledModelItem adds the grouping labels a picker shows next to the model:
// its category, and for a passthrough id the provider that serves it.
func labelledModelItem(item gin.H, meta *database.ExposedModel, cats map[int]database.ModelCategory, providerName string) gin.H {
	if meta != nil && meta.CategoryID != nil {
		if c, ok := cats[*meta.CategoryID]; ok {
			item["category_name"] = c.Name
		}
	}
	if providerName != "" {
		item["provider_name"] = providerName
	}
	return item
}

// anyUpstreamServable reports whether at least one of a model's enabled route
// upstreams belongs to a provider that still holds an active key. A model whose
// whole route sits on keyless providers is not advertised at all.
func (a *App) anyUpstreamServable(exposedModelID int, keyless map[int]bool) bool {
	if len(keyless) == 0 {
		return true
	}
	var route database.Route
	if err := a.GDB.Select("id").Where("exposed_model_id = ?", exposedModelID).
		First(&route).Error; err != nil {
		return true
	}
	var providerIDs []int
	a.GDB.Model(&database.RouteUpstream{}).
		Where("route_id = ? AND enabled = ? AND provider_id IS NOT NULL", route.ID, true).
		Pluck("provider_id", &providerIDs)
	for _, pid := range providerIDs {
		if !keyless[pid] {
			return true
		}
	}
	return false
}

// newGatewayDispatcher is nil in production; tests set it to stub the
// dispatcher behind the gateway relay.
var newGatewayDispatcher func(*services.DispatchRequest) gatewayDispatcher

// gatewayDispatcher is the slice of the dispatcher interface relay uses.
type gatewayDispatcher interface {
	Do() (*services.DispatchResult, error)
	Attempts() []*services.AttemptRecord
}

func gatewayDispatch(req *services.DispatchRequest) gatewayDispatcher {
	if newGatewayDispatcher != nil {
		return newGatewayDispatcher(req)
	}
	return services.NewDispatcher(req)
}

// attemptCancelSource returns the cancel attribution recorded on the final
// attempt ("client" or "server"), or "" when the failure was not a context
// cancellation.
func attemptCancelSource(attempts []*services.AttemptRecord) string {
	for i := len(attempts) - 1; i >= 0; i-- {
		if attempts[i] != nil && attempts[i].CancelSource != "" {
			return attempts[i].CancelSource
		}
	}
	return ""
}

// failureStatusCode picks the HTTP status returned to a client when dispatch
// failed. An upstream that answered (400, 429, …) keeps its status so callers
// and SDKs see what the provider actually said; a failure with no upstream
// response is a gateway error (502, or 543 for the OpenCode plugin, whose
// error panel renders that code as "Upstream Failed").
func failureStatusCode(disp gatewayDispatcher, clientType string) int {
	if status := upstreamStatusOf(disp); status >= 400 && status < 600 {
		return status
	}
	if clientType == constants.OpenCodeClientHint {
		return constants.UpstreamUnavailable
	}
	return http.StatusBadGateway
}

type upstreamStatusReporter interface {
	LastUpstreamStatus() int
}

func upstreamStatusOf(disp gatewayDispatcher) int {
	if r, ok := disp.(upstreamStatusReporter); ok {
		return r.LastUpstreamStatus()
	}
	return 0
}

func (a *App) chatCompletions(c *gin.Context) {
	a.relay(c, constants.ApiStyleOpenAI, services.KindChat)
}
func (a *App) messages(c *gin.Context) {
	a.relay(c, constants.ApiStyleAnthropic, services.KindMessages)
}
func (a *App) responses(c *gin.Context) {
	a.relay(c, constants.ApiStyleOpenAIResponses, services.KindResponses)
}

// relay is the shared gateway handler for all three inbound styles.
func (a *App) relay(c *gin.Context, inbound constants.ApiStyle, kind services.RelayKind) {
	token, user, ok := a.gatewayAuth(c)
	if !ok {
		return
	}
	a.relayFor(c, inbound, kind, token, a.gatewayUserView(user))
}

const dashboardChat = "<dashboard-chat>"

func (a *App) relayFor(c *gin.Context, inbound constants.ApiStyle, kind services.RelayKind, token *database.VoidToken, uv *core.UserView) {
	user := uv.User
	bodyBytes, err := io.ReadAll(io.LimitReader(c.Request.Body, 32<<20))
	if err != nil {
		a.fail(c, http.StatusBadRequest, "Cannot read body.")
		return
	}
	var body map[string]any
	if err := json.Unmarshal(bodyBytes, &body); err != nil {
		a.fail(c, http.StatusBadRequest, "Invalid JSON body.")
		return
	}
	modelID, _ := body["model"].(string)
	if modelID == "" {
		a.fail(c, http.StatusBadRequest, "Missing model.")
		return
	}
	// A body in the wrong shape (messages as a string, tools as an object) would
	// only fail deep inside the translator — after the upstream has been called
	// and billed. Reject it up front instead.
	for _, field := range []string{"messages", "tools", "input"} {
		v, ok := body[field]
		if !ok || v == nil {
			continue
		}
		_, isList := v.([]any)
		_, isString := v.(string)
		valid := isList || (field == "input" && isString)
		if !valid {
			a.fail(c, http.StatusBadRequest, fmt.Sprintf("'%s' must be a list.", field))
			return
		}
	}
	// Gateway access gates: token allow-list, RPM, daily quota, model resolution,
	// role-group access, per-role-group call rate limit.
	if aerr, _ := a.checkGatewayAccess(c, uv, token, modelID); aerr != nil {
		a.fail(c, aerr.Status, aerr.Msg)
		return
	}

	stream, _ := body["stream"].(bool)
	start := time.Now()
	sessionID := c.GetHeader(constants.SessionHeader)
	var tokenID *int
	var logTokenID int
	var debug bool
	clientType := dashboardChat
	sessionScope := -user.ID
	if token != nil {
		tokenID, logTokenID, sessionScope, debug = &token.ID, token.ID, token.ID, token.DebugEnabled
		clientType = c.GetHeader(constants.ClientHintHeader)
		if clientType == dashboardChat {
			clientType = ""
		}
	}
	sessionKey := services.SessionKey(sessionScope, sessionID, body)

	subPtr := user.Sub
	req := &services.DispatchRequest{
		Ctx: c.Request.Context(), DB: a.GDB, Cfg: a.Cfg, Pool: services.GetPool(),
		ExposedModel: modelID, InboundStyle: inbound, Stream: stream, Body: body,
		Kind: kind, TokenID: tokenID, UserSub: &subPtr, Debug: debug,
		Capture:       services.CapturePolicyFromSettings(),
		AnthropicBeta: c.GetHeader("anthropic-beta"),
	}
	disp := gatewayDispatch(req)
	res, err := disp.Do()
	if err != nil {
		msg := err.Error()
		status := failureStatusCode(disp, clientType)
		cancelSource := attemptCancelSource(disp.Attempts())
		a.logRequest(c, requestLogInfo{
			TokenID: logTokenID, UserSub: user.Sub, Model: modelID,
			Inbound: string(inbound), Stream: stream, Start: start, StatusCode: status,
			Success: false, Attempts: disp.Attempts(), Err: &msg, SessionKey: sessionKey,
			ClientType: clientType, Debug: debug, CancelSource: cancelSource,
		})
		if cancelSource == "client" {
			// The caller hung up: there is nobody to receive the error body.
			c.Abort()
			return
		}
		a.fail(c, status, msg)
		return
	}

	if res.Stream != nil {
		defer res.Stream.Close()
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache")
		c.Header("Connection", "keep-alive")
		c.Header("X-Accel-Buffering", "no")
		c.Status(http.StatusOK)
		if flusher, ok := c.Writer.(http.Flusher); ok {
			flusher.Flush()
		}

		// Keep the connection alive while nothing flows: intermediaries such as
		// Cloudflare return 524 when the origin sends no bytes for ~100s. An
		// idle ticker writes an SSE comment (": ping"), which every SSE client
		// ignores, and the same activity clock enforces the configured stream
		// idle timeout so a wedged upstream cannot hold the slot forever.
		idleTimeout := time.Duration(services.GetInt("stream_idle_timeout_seconds", 120)) * time.Second
		heartbeatInterval := 15 * time.Second
		if idleTimeout > 0 && idleTimeout/2 < heartbeatInterval {
			heartbeatInterval = idleTimeout / 2
		}
		if heartbeatInterval < time.Second {
			heartbeatInterval = time.Second
		}
		var wmu sync.Mutex
		lastActivity := time.Now()
		done := make(chan struct{})
		defer close(done)
		go func() {
			ticker := time.NewTicker(heartbeatInterval)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-c.Request.Context().Done():
					// The client went away while the read loop is still blocked
					// on the upstream: cut the stream so the slot frees up.
					res.Stream.Close()
					return
				case <-ticker.C:
					select {
					case <-done:
						return
					default:
					}
					wmu.Lock()
					idle := time.Since(lastActivity)
					if idle >= heartbeatInterval {
						if idleTimeout > 0 && idle >= idleTimeout {
							wmu.Unlock()
							res.Stream.Close()
							return
						}
						_, _ = fmt.Fprint(c.Writer, ": ping\n\n")
						if flusher, ok := c.Writer.(http.Flusher); ok {
							flusher.Flush()
						}
					}
					wmu.Unlock()
				}
			}
		}()

		buf := make([]byte, 32*1024)
		for {
			n, rerr := res.Stream.Read(buf)
			wmu.Lock()
			lastActivity = time.Now()
			if n > 0 {
				_, _ = c.Writer.Write(buf[:n])
				if flusher, ok := c.Writer.(http.Flusher); ok {
					flusher.Flush()
				}
			}
			wmu.Unlock()
			if rerr != nil {
				break
			}
		}
		// Wait for the usage tee to finalise, then persist the log.
		if res.UsageReady != nil {
			select {
			case <-res.UsageReady:
			case <-time.After(2 * time.Second):
			}
		}
		a.logRequest(c, requestLogInfo{
			TokenID: logTokenID, UserSub: user.Sub, Model: modelID, Upstream: upstream(res),
			Inbound: string(inbound), UpstreamStyle: res.UpstreamStyle, Stream: true, Start: start,
			FirstToken: res.Usage.FirstTokenMs, Provider: providerName(res), KeyID: keyID(res),
			StatusCode: res.StatusCode, Success: true, Attempts: disp.Attempts(), Usage: res.Usage,
			SessionKey: sessionKey, ClientType: clientType, Debug: debug,
		})
		return
	}

	c.Data(res.StatusCode, "application/json", res.Body)
	a.logRequest(c, requestLogInfo{
		TokenID: logTokenID, UserSub: user.Sub, Model: modelID, Upstream: upstream(res),
		Inbound: string(inbound), UpstreamStyle: res.UpstreamStyle, Stream: false, Start: start,
		Provider: providerName(res), KeyID: keyID(res),
		StatusCode: res.StatusCode, Success: true, Attempts: disp.Attempts(), Usage: res.Usage,
		SessionKey: sessionKey, ClientType: clientType, Debug: debug,
	})
}

func upstream(res *services.DispatchResult) string {
	if res.Upstream != "" {
		return res.Upstream
	}
	return ""
}

func providerName(res *services.DispatchResult) string {
	if res.Provider != nil {
		return res.Provider.Name
	}
	return ""
}

func keyID(res *services.DispatchResult) int {
	if res.Key != nil {
		return res.Key.ID
	}
	return 0
}

// RegisterGatewayRoutes wires the public /v1 gateway.
func RegisterGatewayRoutes(r *gin.RouterGroup, a *App) {
	r.GET("/models", a.gatewayModels)
	r.POST("/chat/completions", a.chatCompletions)
	r.POST("/messages", a.messages)
	r.POST("/responses", a.responses)
	r.POST("/models/sync", a.modelsSync)
}

// modelsSync returns the models the presenting Void-Token may call (OpenCode
// /sync-models), applying role-group access + the token allow-list.
func (a *App) modelsSync(c *gin.Context) {
	token, user, ok := a.gatewayAuth(c)
	if !ok {
		return
	}
	uv := a.gatewayUserView(user)
	// Count from the same enumeration /v1/models uses, so the picker and the
	// list can never disagree: a model with no reachable upstream is advertised
	// by neither, and passthrough ids are included by both.
	advertised, err := a.advertisedModels(token, uv)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"added":                  0,
		"total":                  len(advertised),
		"opencode_default_model": services.GetString("opencode_default_model", "claude-opus-4-8"),
		"opencode_small_model":   services.GetString("opencode_small_model", ""),
	})
}
