package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
	"github.com/siiway/voidswitch/internal/services/providers"
)

var validKeySelectModes = map[string]bool{
	"round_robin": true, "random": true, "fallback": true,
	"pinned_round_robin": true, "pinned_random": true,
}

func slugify(name string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(name) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			lastDash = false
		default:
			if !lastDash && b.Len() > 0 {
				b.WriteByte('-')
				lastDash = true
			}
		}
	}
	s := strings.Trim(b.String(), "-")
	if s == "" {
		s = "provider"
	}
	if len(s) > 64 {
		s = s[:64]
	}
	return s
}

func (a *App) uniqueSlug(base string, excludeID int) string {
	slug := slugify(base)
	candidate := slug
	n := 2
	for {
		var count int64
		q := a.GDB.Model(&database.Provider{}).Where("slug = ?", candidate)
		if excludeID > 0 {
			q = q.Where("id <> ?", excludeID)
		}
		q.Count(&count)
		if count == 0 {
			return candidate
		}
		candidate = fmt.Sprintf("%s-%d", slug, n)
		n++
	}
}

func (a *App) providersList(c *gin.Context) {
	uv := core.GetUser(c)
	var rows []database.Provider
	if err := a.GDB.Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]services.ProviderView, 0, len(rows))
	for i := range rows {
		p := &rows[i]
		var keys []database.ApiKey
		a.GDB.Where("provider_id = ?", p.ID).Find(&keys)
		v := services.BuildProviderView(p, keys)
		adapter := providers.GetAdapter(p)
		v.SupportsBalance = adapter.GetBalanceURL() != ""
		v.SupportsImport = adapter.CanImport()
		v.SupportsRefresh = adapter.CanRefresh()
		v.SupportsOAuth = adapter.CanOAuth()
		v.CatalogState, v.CatalogModelCount, v.CatalogLastSuccess, v.CatalogAnomaly =
			services.CatalogStateForProvider(a.GDB, p)
		// The legacy `models` field now reflects the operator-entered extra set.
		v.Models = providerCatalogExtraClientModels(a.GDB, p.ID)
		if !uv.IsOwner() {
			// Redact secret config from non-owners.
			for k := range v.ExtraHeaders {
				v.ExtraHeaders[k] = "***"
			}
		}
		out = append(out, v)
	}
	c.JSON(http.StatusOK, out)
}

type providerPayload struct {
	SyncEnabled                    *bool                          `json:"sync_enabled"`
	SyncInterval                   *int                           `json:"sync_interval_seconds"`
	SyncURL                        *string                        `json:"sync_url"`
	Name                           *string                        `json:"name"`
	Slug                           *string                        `json:"slug"`
	Type                           *string                        `json:"type"`
	BaseURL                        *string                        `json:"base_url"`
	Enabled                        *bool                          `json:"enabled"`
	Models                         *[]string                      `json:"models"`
	BalanceURL                     *string                        `json:"balance_url"`
	ExtraHeaders                   *map[string]any                `json:"extra_headers"`
	TimeoutSeconds                 *int                           `json:"timeout_seconds"`
	RetryOnZeroToken               *bool                          `json:"retry_on_zero_token"`
	DropOpenCodeIdentityBlock      *bool                          `json:"drop_opencode_identity_block"`
	NormalizeDeveloperRoleToSystem *bool                          `json:"normalize_developer_role_to_system"`
	NodeGroupID                    *int                           `json:"node_group_id"`
	KeySelectMode                  *string                        `json:"key_select_mode"`
	RateLimitCooldownSeconds       *int                           `json:"rate_limit_cooldown_seconds"`
	PassthroughEnabled             *bool                          `json:"passthrough_enabled"`
	PassthroughModels              *[]string                      `json:"passthrough_models"`
	PassthroughMappings            *[]services.PassthroughMapping `json:"passthrough_mappings"`
	NewAPIMode                     *string                        `json:"new_api_mode"`
	ProtectedErrorRetryEnabled     *bool                          `json:"protected_error_retry_enabled"`
	SelectiveIgnoreRules           *json.RawMessage               `json:"selective_ignore_rules"`
}

func (a *App) providerCreate(c *gin.Context) {
	uv := core.GetUser(c)
	var in providerPayload
	if err := c.ShouldBindJSON(&in); err != nil || in.Name == nil || in.Type == nil {
		a.fail(c, http.StatusUnprocessableEntity, "name and type are required.")
		return
	}
	if in.KeySelectMode != nil && !validKeySelectModes[*in.KeySelectMode] {
		a.fail(c, http.StatusUnprocessableEntity, "invalid key_select_mode.")
		return
	}
	var clash int64
	a.GDB.Model(&database.Provider{}).Where("name = ?", *in.Name).Count(&clash)
	if clash > 0 {
		a.fail(c, http.StatusConflict, "Provider name already exists.")
		return
	}

	p := database.Provider{
		UUID: newUUID(), Name: *in.Name, Type: *in.Type,
		Slug:    a.uniqueSlug(orEmpty(in.Slug, *in.Name), 0),
		Enabled: true, Priority: 100, Weight: 1,
		Models: database.JSONOf([]string{}), ModelMap: database.JSONOf(map[string]any{}),
		ModelRoutes: database.JSONOf([]any{}), ExtraHeaders: database.JSONOf(map[string]any{}),
		PassthroughModels:              database.JSONOf([]string{}),
		UpstreamCooldownStatusCodes:    database.JSONOf([]int{}),
		UpstreamRetryAfterHeaders:      database.JSONOf([]string{}),
		SelectiveIgnoreRules:           database.JSONOf([]any{}),
		NormalizeDeveloperRoleToSystem: true,
		KeySelectMode:                  "round_robin", NewAPIMode: "auto",
		// Record who created the provider: providerUpdate lets a non-staff
		// editor in only when they own it, and the dashboard shows the name.
		AddedBy:     &uv.User.ID,
		AddedByName: services.BuildUserView(uv.User).Username,
	}
	// Adapter defaults.
	adapter := providers.GetAdapter(&p)
	if in.BaseURL != nil && *in.BaseURL != "" {
		p.BaseURL = *in.BaseURL
	} else {
		p.BaseURL = adapter.BaseURL()
	}
	if in.Models != nil {
		p.Models = database.JSONOf(*in.Models)
	}
	if err := applyProviderPatch(&p, &in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, err.Error())
		return
	}

	var auto bool
	if err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&p).Error; err != nil {
			return err
		}
		row, err := services.LoadCatalogSync(tx, p.ID)
		if err != nil {
			return err
		}
		if in.SyncEnabled != nil {
			row.Enabled = *in.SyncEnabled
		}
		if in.SyncInterval != nil {
			row.IntervalSeconds = max(0, *in.SyncInterval)
		}
		if in.SyncURL != nil {
			row.SyncURL = strings.TrimSpace(*in.SyncURL)
		}
		auto = p.Enabled && row.Enabled
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		if in.Models != nil {
			return providerCatalogReplaceClientModels(tx, p.ID, *in.Models)
		}
		return nil
	}); err != nil {
		a.internal(c, err)
		return
	}
	if auto && a.QueueCatalog != nil {
		a.QueueCatalog(p.ID)
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	var sensitive map[string]any
	if len(p.ExtraHeaders) > 2 && string(p.ExtraHeaders) != "{}" {
		sensitive = map[string]any{"extra_headers": json.RawMessage(p.ExtraHeaders)}
	}
	tid := strconv.Itoa(p.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "provider.create", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("provider"), TargetID: &tid,
		Detail:    map[string]any{"name": p.Name, "type": p.Type, "base_url": p.BaseURL},
		Sensitive: sensitive, SecretKey: a.Cfg.Server.SecretKey, IP: strPtr(clientIP(c)),
	})
	var keys []database.ApiKey
	v := services.BuildProviderView(&p, keys)
	ad := providers.GetAdapter(&p)
	v.SupportsBalance = ad.GetBalanceURL() != ""
	v.SupportsImport, v.SupportsRefresh, v.SupportsOAuth = ad.CanImport(), ad.CanRefresh(), ad.CanOAuth()
	c.JSON(http.StatusCreated, v)
}

func (a *App) providerUpdate(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	var p database.Provider
	if err := a.GDB.First(&p, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Provider not found.")
		return
	}
	if !uv.IsStaff() && (p.AddedBy == nil || *p.AddedBy != uv.User.ID) {
		a.fail(c, http.StatusForbidden, "You can only modify providers you added.")
		return
	}
	var in providerPayload
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	oldBase := services.ProviderBaseURL(&p)
	oldType, oldEnabled := p.Type, p.Enabled
	oldSlug, wasPassthrough := p.Slug, p.PassthroughEnabled
	if in.Name != nil && *in.Name != p.Name {
		var clash int64
		a.GDB.Model(&database.Provider{}).Where("name = ? AND id <> ?", *in.Name, p.ID).Count(&clash)
		if clash > 0 {
			a.fail(c, http.StatusConflict, "Provider name already exists.")
			return
		}
	}
	if in.Slug != nil && strings.TrimSpace(*in.Slug) != "" {
		s := a.uniqueSlug(*in.Slug, p.ID)
		p.Slug = s
	}
	if err := applyProviderPatch(&p, &in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, err.Error())
		return
	}
	if err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Save(&p).Error; err != nil {
			return err
		}
		base := services.ProviderBaseURL(&p)
		if base != oldBase || p.Type != oldType || p.Enabled != oldEnabled {
			updates := map[string]any{"config_version": gorm.Expr("config_version + 1")}
			if base != oldBase || p.Type != oldType {
				updates["auth_failed"] = false
				updates["last_attempt_at"] = nil
				updates["empty_pending"] = false
			}
			if services.CatalogOrigin(base) != services.CatalogOrigin(oldBase) || p.Type != oldType {
				updates["sync_key_id"] = nil
			}
			if err := tx.Model(&database.ProviderCatalogSync{}).Where("provider_id = ?", p.ID).Updates(updates).Error; err != nil {
				return err
			}
		}
		// Turning passthrough off removes its provider group: any metadata rows
		// created for "slug/exposed" passthrough ids are deleted and the
		// whitelist is cleared, so the group disappears regardless of whether
		// any models were listed.
		if wasPassthrough && !p.PassthroughEnabled {
			like := oldSlug + "/%"
			if err := tx.Where("model_id LIKE ?", like).Delete(&database.ExposedModel{}).Error; err != nil {
				return err
			}
			p.PassthroughModels = database.JSONOf([]string{})
			if err := tx.Model(&database.Provider{}).Where("id = ?", p.ID).
				Update("passthrough_models", p.PassthroughModels).Error; err != nil {
				return err
			}
		}
		if in.Models != nil {
			return providerCatalogReplaceClientModels(tx, p.ID, *in.Models)
		}
		return nil
	}); err != nil {
		a.internal(c, err)
		return
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(p.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "provider.update", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("provider"), TargetID: &tid, Detail: map[string]any{"name": p.Name},
		SecretKey: a.Cfg.Server.SecretKey, IP: strPtr(clientIP(c)),
	})
	a.providerOut(c, &p)
}

func (a *App) providerOut(c *gin.Context, p *database.Provider) {
	var keys []database.ApiKey
	a.GDB.Where("provider_id = ?", p.ID).Find(&keys)
	v := services.BuildProviderView(p, keys)
	ad := providers.GetAdapter(p)
	v.SupportsBalance = ad.GetBalanceURL() != ""
	v.SupportsImport, v.SupportsRefresh, v.SupportsOAuth = ad.CanImport(), ad.CanRefresh(), ad.CanOAuth()
	v.CatalogState, v.CatalogModelCount, v.CatalogLastSuccess, v.CatalogAnomaly =
		services.CatalogStateForProvider(a.GDB, p)
	v.Models = providerCatalogExtraClientModels(a.GDB, p.ID)
	c.JSON(http.StatusOK, v)
}

func (a *App) providerDelete(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	var p database.Provider
	if err := a.GDB.First(&p, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Provider not found.")
		return
	}
	// The route_upstreams FK only nulls provider_id, which would leave blank
	// upstreams (and upstream groups) behind on every model that used it.
	err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("provider_id = ?", p.ID).Delete(&database.RouteUpstream{}).Error; err != nil {
			return err
		}
		return tx.Delete(&p).Error
	})
	if err != nil {
		a.internal(c, err)
		return
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(id)
	_ = a.audit(c, core.AuditInput{
		Action: "provider.delete", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("provider"), TargetID: &tid, Detail: map[string]any{"name": p.Name},
	})
	c.Status(http.StatusNoContent)
}

var statusRangeRe = regexp.MustCompile(`^\s*(\d{3})\s*(-\s*(\d{3}))?\s*$`)

func (a *App) catalogTypes(c *gin.Context) {
	c.JSON(http.StatusOK, providers.AdapterCatalog())
}

// pickKeyID returns the selected key when the request targets key_id:<id>.
func parseKeyPicker(token string) (int, bool) {
	if strings.HasPrefix(token, "key_id:") {
		if id, err := strconv.Atoi(strings.TrimPrefix(token, "key_id:")); err == nil {
			return id, true
		}
	}
	return 0, false
}

func (a *App) providerFetchModels(c *gin.Context) {
	var in struct {
		BaseURL string `json:"base_url"`
		Method  string `json:"method"`
		Path    string `json:"path"`
		Token   string `json:"token"`
		KeyID   *int   `json:"key_id"`
		Type    string `json:"type"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	adapterType := in.Type
	// Attribution for the request-log row FetchUpstreamModels writes: a saved key
	// names its provider, a bare token only names a base URL.
	providerID, providerName := 0, ""
	baseURL, token := in.BaseURL, in.Token
	if in.KeyID != nil {
		// A saved key is decrypted server-side so the plaintext never travels to
		// the browser. The request is pinned to the key's own provider base URL:
		// letting the caller pair a decrypted credential with an arbitrary base
		// URL would exfiltrate it.
		var k database.ApiKey
		if err := a.GDB.First(&k, *in.KeyID).Error; err != nil {
			a.fail(c, http.StatusNotFound, "Key not found.")
			return
		}
		var p database.Provider
		if err := a.GDB.First(&p, k.ProviderID).Error; err != nil || strings.TrimSpace(p.BaseURL) == "" {
			a.fail(c, http.StatusBadRequest, "The selected key must belong to a provider with a configured base URL.")
			return
		}
		raw, err := cryptoutil.DecryptSecret(k.KeyCiphertext, a.Cfg.Server.SecretKey)
		if err != nil {
			a.fail(c, http.StatusBadRequest, "The stored credential could not be decrypted (has the secret key changed?).")
			return
		}
		baseURL, token = p.BaseURL, raw
		providerID, providerName = p.ID, p.Name
		adapterType = p.Type
	}
	if token == "" {
		a.fail(c, http.StatusBadRequest, "Either token or key_id is required.")
		return
	}
	if in.Method != "" && !strings.EqualFold(in.Method, http.MethodGet) && !strings.EqualFold(in.Method, http.MethodPost) {
		a.fail(c, http.StatusBadRequest, "method must be GET or POST")
		return
	}

	ctx := services.WithInternalScopeOperator(c.Request.Context(), providerID, providerName, keyIDOf(in.KeyID), core.GetUser(c).User.Sub, clientIP(c), c.Request.UserAgent())
	models, err := services.FetchUpstreamModels(ctx, baseURL, in.Method, in.Path, token, "",
		providers.GetAdapter(&database.Provider{Type: adapterType}).GetStyle())
	if err != nil {
		// Surface the upstream's own status (it is the actionable part) and the
		// full diagnostic, rather than flattening everything into a bare 502.
		status := http.StatusBadGateway
		var fe *services.ModelsFetchError
		if errors.As(err, &fe) {
			status = fe.ErrorStatus()
			// An upstream 401/403 is the provider rejecting the credential, not
			// the dashboard session ending: answering 401 would sign the
			// operator out. Keep the upstream's own code in the message.
			if status == http.StatusUnauthorized || status == http.StatusForbidden {
				status = http.StatusBadGateway
			}
		}
		a.fail(c, status, err.Error())
		return
	}
	c.JSON(http.StatusOK, gin.H{"models": models})
}

func (a *App) providerFetchModelKeys(c *gin.Context) {
	id, _ := strconv.Atoi(c.Param("id"))
	var keys []database.ApiKey
	if err := a.GDB.Where("provider_id = ?", id).Order("sort_order, id").Find(&keys).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]gin.H, 0, len(keys))
	for i := range keys {
		out = append(out, gin.H{
			"id": keys[i].ID, "index": i, "note": deref(keys[i].Note),
			"pool": keys[i].Pool, "status": keys[i].Status,
		})
	}
	c.JSON(http.StatusOK, out)
}

// applyProviderPatch applies non-nil payload fields to the provider row.
func applyProviderPatch(p *database.Provider, in *providerPayload) error {
	if in.Name != nil {
		p.Name = *in.Name
	}
	if in.Type != nil {
		p.Type = *in.Type
	}
	if in.BaseURL != nil {
		p.BaseURL = *in.BaseURL
	}
	if in.Enabled != nil {
		p.Enabled = *in.Enabled
	}
	if in.BalanceURL != nil {
		v := *in.BalanceURL
		p.BalanceURL = &v
	}
	if in.ExtraHeaders != nil {
		p.ExtraHeaders = database.JSONOf(*in.ExtraHeaders)
	}
	if in.TimeoutSeconds != nil {
		p.TimeoutSeconds = *in.TimeoutSeconds
	}
	if in.RetryOnZeroToken != nil {
		p.RetryOnZeroToken = *in.RetryOnZeroToken
	}
	if in.DropOpenCodeIdentityBlock != nil {
		p.DropOpenCodeIdentityBlock = *in.DropOpenCodeIdentityBlock
	}
	if in.NormalizeDeveloperRoleToSystem != nil {
		p.NormalizeDeveloperRoleToSystem = *in.NormalizeDeveloperRoleToSystem
	}
	if in.NodeGroupID != nil {
		p.NodeGroupID = in.NodeGroupID
	}
	if in.KeySelectMode != nil {
		p.KeySelectMode = *in.KeySelectMode
	}
	if in.RateLimitCooldownSeconds != nil {
		v := *in.RateLimitCooldownSeconds
		if v < 0 {
			v = 0
		}
		p.RateLimitCooldownSeconds = v
	}
	if in.PassthroughEnabled != nil {
		p.PassthroughEnabled = *in.PassthroughEnabled
	}
	mappings, err := services.EncodeMappings(p.PassthroughModels, in.PassthroughModels, in.PassthroughMappings)
	if err != nil {
		return err
	}
	p.PassthroughModels = mappings
	if in.NewAPIMode != nil {
		p.NewAPIMode = *in.NewAPIMode
	}
	if in.ProtectedErrorRetryEnabled != nil {
		p.ProtectedErrorRetryEnabled = *in.ProtectedErrorRetryEnabled
	}
	if in.SelectiveIgnoreRules != nil {
		p.SelectiveIgnoreRules = database.JSON(*in.SelectiveIgnoreRules)
	}
	return nil
}

// RegisterProviderRoutes wires /api/admin/providers.
func RegisterProviderRoutes(g *gin.RouterGroup, a *App) {
	g.GET("/providers", a.providersList)
	g.POST("/providers", a.providerCreate)
	g.GET("/providers/catalog/types", a.catalogTypes)
	g.POST("/providers/fetch-models", a.providerFetchModels)
	g.PATCH("/providers/:id", a.providerUpdate)
	g.DELETE("/providers/:id", core.RequireOwner(), a.providerDelete)
	g.GET("/providers/:id/fetch-models/keys", a.providerFetchModelKeys)
}

var _ = gorm.ErrRecordNotFound

func orEmpty(p *string, def string) string {
	if p != nil && strings.TrimSpace(*p) != "" {
		return *p
	}
	return def
}
