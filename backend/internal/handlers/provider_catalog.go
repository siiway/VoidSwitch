package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// providerCatalogGet returns the merged catalog + settings + status + anomaly.
func (a *App) providerCatalogGet(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	view, err := services.BuildCatalogView(a.GDB, p, a.Cfg.Server.SecretKey)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(http.StatusOK, view)
}

// providerCatalogSettings updates the sync configuration. Saving never depends
// on a successful sync.
func (a *App) providerCatalogSettings(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	var in struct {
		Enabled         *bool   `json:"enabled"`
		IntervalSeconds *int    `json:"interval_seconds"`
		SyncURL         *string `json:"sync_url"`
		SyncMethod      *string `json:"sync_method"`
		SyncKeyID       *int    `json:"sync_key_id"`
		ClearKey        bool    `json:"clear_key"`
		AutoPassthrough *bool   `json:"auto_passthrough"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	sync, err := services.LoadCatalogSync(a.GDB, p.ID)
	if err != nil {
		a.internal(c, err)
		return
	}

	// Any change that could redirect the source bumps config_version so an
	// in-flight sync's stale result is discarded.
	versionBumped := false
	if in.SyncURL != nil && *in.SyncURL != sync.SyncURL {
		sync.SyncURL = strings.TrimSpace(*in.SyncURL)
		versionBumped = true
	}
	if in.SyncMethod != nil && !strings.EqualFold(*in.SyncMethod, sync.SyncMethod) {
		m := strings.ToUpper(strings.TrimSpace(*in.SyncMethod))
		if m != "GET" && m != "POST" {
			a.fail(c, http.StatusUnprocessableEntity, "sync_method must be GET or POST")
			return
		}
		sync.SyncMethod = m
		versionBumped = true
	}
	if in.ClearKey {
		sync.SyncKeyID = nil
		versionBumped = true
	} else if in.SyncKeyID != nil {
		if *in.SyncKeyID > 0 {
			var key database.ApiKey
			if err := a.GDB.First(&key, *in.SyncKeyID).Error; err != nil || key.ProviderID != p.ID {
				a.fail(c, http.StatusUnprocessableEntity, "the sync credential must belong to this provider.")
				return
			}
			id := *in.SyncKeyID
			sync.SyncKeyID = &id
		} else {
			sync.SyncKeyID = nil
		}
		versionBumped = true
	}
	if in.Enabled != nil {
		sync.Enabled = *in.Enabled
	}
	if in.IntervalSeconds != nil {
		v := *in.IntervalSeconds
		if v < 0 {
			v = 0
		}
		sync.IntervalSeconds = v
	}
	if in.AutoPassthrough != nil {
		sync.AutoPassthrough = *in.AutoPassthrough
	}
	previousVersion := sync.ConfigVersion
	if versionBumped {
		// Clear a bound credential when the source origin changes so it cannot be
		// carried to a new host.
		endpoint, resolveErr := services.EffectiveCatalogURL(a.GDB, p, sync, a.Cfg.Server.SecretKey)
		if resolveErr != nil {
			a.fail(c, http.StatusUnprocessableEntity, "invalid discovery URL")
			return
		}
		if originOfURL(endpoint) != originOfURL(services.ProviderBaseURL(p)) {
			sync.SyncKeyID = nil
		}
		// A configuration change is exactly the trigger to retry after an auth
		// failure: without clearing the flag, the scheduler would skip the
		// provider forever. The next attempt re-decides.
		sync.AuthFailed = false
		sync.LastError = nil
	}
	updates := map[string]any{"enabled": sync.Enabled, "sync_url": sync.SyncURL, "interval_seconds": sync.IntervalSeconds, "sync_method": sync.SyncMethod, "sync_key_id": sync.SyncKeyID, "auto_passthrough": sync.AutoPassthrough, "config_version": previousVersion + 1}
	if versionBumped {
		updates["last_attempt_at"] = nil
		updates["auth_failed"] = false
		updates["last_error"] = nil
		updates["consecutive_failures"] = 0
		updates["empty_pending"] = false
	}
	result := a.GDB.Model(sync).Where("config_version = ?", previousVersion).Updates(updates)
	if result.Error != nil {
		a.internal(c, result.Error)
		return
	}
	if result.RowsAffected != 1 {
		a.fail(c, http.StatusConflict, "sync settings changed; reload and retry")
		return
	}

	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_settings", "provider", &tid, map[string]any{
		"enabled": sync.Enabled, "interval_seconds": sync.IntervalSeconds,
		"sync_method": sync.SyncMethod,
	})
	view, err := services.BuildCatalogView(a.GDB, p, a.Cfg.Server.SecretKey)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"settings": view.Settings, "status": view.Status})
}

// providerCatalogSync triggers an immediate sync.
func (a *App) providerCatalogSync(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	var in struct {
		AcceptEmpty bool `json:"accept_empty"`
	}
	_ = c.ShouldBindJSON(&in)

	syncStartedAt := time.Now().UTC()
	// Stamp the operator so the operator-side fetch row records who ran the
	// sync, from where and with which client.
	ctx := services.WithInternalScopeOperator(c.Request.Context(), 0, "", 0, core.GetUser(c).User.Sub, clientIP(c), c.Request.UserAgent())
	out, err := services.SyncProviderCatalog(ctx, a.GDB, a.Cfg.Server.SecretKey, p.ID, in.AcceptEmpty)
	if err != nil {
		status := http.StatusBadGateway
		var fe *services.ModelsFetchError
		if errors.As(err, &fe) {
			status = fe.ErrorStatus()
			// An upstream 401/403 is the provider rejecting the sync credential,
			// not the dashboard session ending: answering 401 would make the
			// client log the operator out. Keep the upstream's code in the body.
			if status == http.StatusUnauthorized || status == http.StatusForbidden {
				status = http.StatusBadGateway
			}
		}
		body := gin.H{"detail": err.Error()}
		if out != nil {
			body["status"] = out.State
		}
		// Point the operator at the operator-side log row the failed fetch wrote,
		// so the error toast can deep-link into its diagnostics.
		if logID := a.latestCatalogFetchLogID(syncStartedAt); logID > 0 {
			body["request_log_id"] = logID
		}
		c.AbortWithStatusJSON(status, body)
		return
	}
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_sync", "provider", &tid, map[string]any{
		"state": out.State, "added": len(out.Added), "removed": len(out.Removed),
		"metadata": len(out.Metadata),
	})
	c.JSON(http.StatusOK, gin.H{
		"state":                 out.State,
		"added":                 out.Added,
		"removed":               out.Removed,
		"metadata":              out.Metadata,
		"model_count":           out.ModelCount,
		"empty_catalog_pending": out.EmptyPending,
		"auth_failed":           out.AuthFailed,
		"message":               out.Message,
	})
}

// latestCatalogFetchLogID returns the id of the operator-side fetch-models row
// the sync attempt just wrote (0 when none is found).
func (a *App) latestCatalogFetchLogID(after time.Time) int {
	var row database.RequestLog
	if err := a.GDB.Where("model = ? AND ts >= ?", services.InternalModelFetchModels, after).
		Order("id DESC").First(&row).Error; err != nil {
		return 0
	}
	return row.ID
}

// providerCatalogPreview resolves the URL a sync would request, without doing it.
func (a *App) providerCatalogPreview(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	sync, err := services.LoadCatalogSync(a.GDB, p.ID)
	if err != nil {
		a.internal(c, err)
		return
	}
	rawURL := c.Query("url")
	method := c.DefaultQuery("method", "GET")
	_ = method
	probe := *sync
	if strings.TrimSpace(rawURL) != "" {
		probe.SyncURL = rawURL
	}
	// An explicit key_id previews the credential that would actually be used.
	if kidStr := c.Query("key_id"); kidStr != "" {
		if kid, err := strconv.Atoi(kidStr); err == nil && kid > 0 {
			probe.SyncKeyID = &kid
		}
	}
	resolved, err := services.EffectiveCatalogURL(a.GDB, p, &probe, a.Cfg.Server.SecretKey)
	if err != nil {
		a.fail(c, http.StatusUnprocessableEntity, err.Error())
		return
	}
	base := services.ProviderBaseURL(p)
	info := services.CatalogURLInfoFor(base, probe.SyncURL, resolved)
	sameOrigin := info.SameOrigin
	keyBound := probe.SyncKeyID != nil
	c.JSON(http.StatusOK, gin.H{
		"resolved_url": info.ResolvedURL,
		"origin":       info.Origin,
		"base_origin":  info.BaseOrigin,
		"same_origin":  sameOrigin,
		"anonymous":    !sameOrigin || !keyBound,
		"uses_key":     sameOrigin && keyBound,
		"warning":      nilIfEmpty(info.Warning),
	})
}

// providerCatalogChanges returns recent real changes.
func (a *App) providerCatalogChanges(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	limit := 30
	if v := c.Query("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 30 {
			limit = n
		}
	}
	var changes []database.ProviderCatalogChange
	if err := a.GDB.Where("provider_id = ?", p.ID).Order("created_at DESC, id DESC").Limit(limit).Find(&changes).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]gin.H, 0, len(changes))
	for _, ch := range changes {
		item := gin.H{
			"id": ch.ID, "created_at": ch.CreatedAt, "kind": ch.Kind,
			"upstream_model_id": ch.UpstreamModelID,
		}
		if len(ch.Before) > 0 {
			item["before"] = services.JSONValue(ch.Before)
		}
		if len(ch.After) > 0 {
			item["after"] = services.JSONValue(ch.After)
		}
		out = append(out, item)
	}
	c.JSON(http.StatusOK, gin.H{"changes": out, "diffs": a.catalogSnapshotDiffs(p.ID, limit)})
}

// catalogSnapshotDiffs renders the raw upstream model-list snapshots as
// git-style unified diffs (previous snapshot -> this one), newest first.
func (a *App) catalogSnapshotDiffs(providerID, limit int) []gin.H {
	var snaps []database.ProviderCatalogSnapshot
	if err := a.GDB.Where("provider_id = ?", providerID).
		Order("id DESC").Limit(limit + 1).Find(&snaps).Error; err != nil {
		return []gin.H{}
	}
	out := make([]gin.H, 0, len(snaps))
	for i, snap := range snaps {
		if i == len(snaps)-1 {
			// The oldest stored snapshot has no predecessor to diff against; its
			// diff is the whole payload being added.
		}
		cur := prettyJSON(snap.Payload)
		prev := ""
		if i+1 < len(snaps) {
			prev = prettyJSON(snaps[i+1].Payload)
		}
		diff := services.UnifiedDiff("models.json", "models.json", prev, cur)
		out = append(out, gin.H{
			"id": snap.ID, "created_at": snap.CreatedAt, "diff": diff,
			"is_first": i == len(snaps)-1,
		})
	}
	return out
}

// prettyJSON renders a stored raw JSON payload in a stable 2-space indented
// form (the text the diff runs on).
func prettyJSON(raw database.JSON) string {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return string(raw)
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return string(raw)
	}
	return string(b) + "\n"
}

// extraModelPayload is the shared body for create/update.
type extraModelPayload struct {
	UpstreamModelID *string        `json:"upstream_model_id"`
	DisplayName     *string        `json:"display_name"`
	Description     *string        `json:"description"`
	LimitContext    *int           `json:"limit_context"`
	LimitInput      *int           `json:"limit_input"`
	LimitOutput     *int           `json:"limit_output"`
	Modalities      map[string]any `json:"modalities"`
	Capabilities    map[string]any `json:"capabilities"`
	Extra           map[string]any `json:"extra"`
}

func (in *extraModelPayload) apply(m *database.ProviderExtraModel) {
	if in.DisplayName != nil {
		m.DisplayName = emptyToNil(*in.DisplayName)
	}
	if in.Description != nil {
		m.Description = emptyToNil(*in.Description)
	}
	if in.LimitContext != nil {
		m.LimitContext = in.LimitContext
	}
	if in.LimitInput != nil {
		m.LimitInput = in.LimitInput
	}
	if in.LimitOutput != nil {
		m.LimitOutput = in.LimitOutput
	}
	if in.Modalities != nil {
		m.Modalities = database.JSONOf(in.Modalities)
	}
	if in.Capabilities != nil {
		m.Capabilities = database.JSONOf(in.Capabilities)
	}
	if in.Extra != nil {
		m.Extra = database.JSONOf(in.Extra)
	}
}

func (a *App) providerCatalogExtraCreate(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	var in extraModelPayload
	if err := c.ShouldBindJSON(&in); err != nil || in.UpstreamModelID == nil || strings.TrimSpace(*in.UpstreamModelID) == "" {
		a.fail(c, http.StatusUnprocessableEntity, "upstream_model_id is required.")
		return
	}
	id := strings.TrimSpace(*in.UpstreamModelID)
	var existing database.ProviderExtraModel
	if a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, id).First(&existing).Error == nil {
		a.fail(c, http.StatusConflict, "That extra model already exists.")
		return
	}
	m := database.ProviderExtraModel{
		ProviderID: p.ID, UpstreamModelID: id, Source: "manual",
		Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
		Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
	}
	in.apply(&m)
	if err := a.GDB.Create(&m).Error; err != nil {
		a.internal(c, err)
		return
	}
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_extra.create", "provider", &tid, map[string]any{"model_id": id})
	a.providerCatalogGet(c)
}

func (a *App) providerCatalogExtraUpdate(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	id := strings.TrimPrefix(c.Param("modelId"), "/")
	var in extraModelPayload
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	var m database.ProviderExtraModel
	if err := a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, id).First(&m).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Extra model not found.")
		return
	}
	in.apply(&m)
	if err := a.GDB.Save(&m).Error; err != nil {
		a.internal(c, err)
		return
	}
	a.providerCatalogGet(c)
}

func (a *App) providerCatalogExtraDelete(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	id := strings.TrimPrefix(c.Param("modelId"), "/")
	res := a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, id).Delete(&database.ProviderExtraModel{})
	if res.Error != nil {
		a.internal(c, res.Error)
		return
	}
	if res.RowsAffected == 0 {
		a.fail(c, http.StatusNotFound, "Extra model not found.")
		return
	}
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_extra.delete", "provider", &tid, map[string]any{"model_id": id})
	c.Status(http.StatusNoContent)
}

// providerCatalogConvert copies discovered models into the extra set.
func (a *App) providerCatalogConvert(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	var in struct {
		ModelIDs []string `json:"model_ids"`
	}
	if err := c.ShouldBindJSON(&in); err != nil || len(in.ModelIDs) == 0 {
		a.fail(c, http.StatusUnprocessableEntity, "model_ids is required.")
		return
	}
	converted := make([]string, 0, len(in.ModelIDs))
	for _, id := range in.ModelIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		var snap database.ProviderCatalogModel
		if err := a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, id).First(&snap).Error; err != nil {
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				a.internal(c, err)
				return
			}
			view, err := services.BuildCatalogView(a.GDB, p, a.Cfg.Server.SecretKey)
			if err != nil {
				a.internal(c, err)
				return
			}
			if !slices.Contains(view.Anomaly.MissingReferenced, id) {
				continue
			}
			empty := database.JSONOf(map[string]any{})
			snap.Modalities, snap.Capabilities, snap.Extra, snap.Structured = empty, empty, empty, empty
		}
		var existing database.ProviderExtraModel
		if a.GDB.Where("provider_id = ? AND upstream_model_id = ?", p.ID, id).First(&existing).Error == nil {
			existing.Source = "converted"
			a.GDB.Save(&existing)
			converted = append(converted, id)
			continue
		}
		m := database.ProviderExtraModel{
			ProviderID: p.ID, UpstreamModelID: id, Source: "converted",
			DisplayName: snap.DisplayName, Description: snap.Description,
			LimitContext: snap.LimitContext, LimitInput: snap.LimitInput, LimitOutput: snap.LimitOutput,
			Modalities: snap.Modalities, Capabilities: snap.Capabilities,
			Extra: snap.Extra, Structured: snap.Structured,
		}
		if err := a.GDB.Create(&m).Error; err != nil {
			a.internal(c, err)
			return
		}
		converted = append(converted, id)
	}
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_convert", "provider", &tid, map[string]any{"converted": converted})
	c.JSON(http.StatusOK, gin.H{"converted": converted})
}

// providerCatalogAcceptEmpty accepts a legitimately empty catalog.
func (a *App) providerCatalogAcceptEmpty(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	syncStartedAt := time.Now().UTC()
	ctx := services.WithInternalScopeOperator(c.Request.Context(), 0, "", 0, core.GetUser(c).User.Sub, clientIP(c), c.Request.UserAgent())
	out, err := services.SyncProviderCatalog(ctx, a.GDB, a.Cfg.Server.SecretKey, p.ID, true)
	if err != nil {
		status := http.StatusBadGateway
		var fe *services.ModelsFetchError
		if errors.As(err, &fe) {
			status = fe.ErrorStatus()
			if status == http.StatusUnauthorized || status == http.StatusForbidden {
				status = http.StatusBadGateway
			}
		}
		detail := gin.H{"detail": err.Error()}
		if logID := a.latestCatalogFetchLogID(syncStartedAt); logID > 0 {
			detail["request_log_id"] = logID
		}
		c.AbortWithStatusJSON(status, detail)
		return
	}
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_accept_empty", "provider", &tid, map[string]any{"state": out.State})
	c.JSON(http.StatusOK, gin.H{"accepted": true, "model_count": out.ModelCount})
}

// providerCatalogFollowUpstream deletes the overlap extras so they follow the
// snapshot only.
func (a *App) providerCatalogFollowUpstream(c *gin.Context) {
	p, ok := a.providerFromParam(c)
	if !ok {
		return
	}
	var in struct {
		ModelIDs []string `json:"model_ids"`
	}
	if err := c.ShouldBindJSON(&in); err != nil || len(in.ModelIDs) == 0 {
		a.fail(c, http.StatusUnprocessableEntity, "model_ids is required.")
		return
	}
	removed := make([]string, 0, len(in.ModelIDs))
	for _, id := range in.ModelIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		res := a.GDB.Where("provider_id = ? AND upstream_model_id = ? AND EXISTS (SELECT 1 FROM provider_catalog_models WHERE provider_id = ? AND upstream_model_id = ?)", p.ID, id, p.ID, id).Delete(&database.ProviderExtraModel{})
		if res.Error != nil {
			a.internal(c, res.Error)
			return
		}
		if res.RowsAffected > 0 {
			removed = append(removed, id)
		}
	}
	a.GDB.Model(&database.ProviderCatalogSync{}).Where("provider_id = ?", p.ID).
		Updates(map[string]any{"overlap_prompt": database.JSONOf([]string{}), "overlap_prompted": true})
	tid := strconv.Itoa(p.ID)
	a.auditModel(c, "provider.catalog_follow_upstream", "provider", &tid, map[string]any{"removed": removed})
	c.JSON(http.StatusOK, gin.H{"removed": removed})
}

// providerCatalogBatchEnable enables/disables automatic sync for many providers.
func (a *App) providerCatalogBatchEnable(c *gin.Context) {
	var in struct {
		ProviderIDs []int `json:"provider_ids"`
		Enabled     *bool `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&in); err != nil || len(in.ProviderIDs) == 0 || in.Enabled == nil {
		a.fail(c, http.StatusUnprocessableEntity, "provider_ids and enabled are required.")
		return
	}
	updated := 0
	for _, id := range in.ProviderIDs {
		var p database.Provider
		if err := a.GDB.First(&p, id).Error; err != nil {
			continue
		}
		sync, err := services.LoadCatalogSync(a.GDB, id)
		if err != nil {
			continue
		}
		if err := a.GDB.Model(sync).Updates(map[string]any{"enabled": *in.Enabled, "config_version": gorm.Expr("config_version + 1")}).Error; err == nil {
			updated++
		}
	}
	c.JSON(http.StatusOK, gin.H{"updated": updated})
}

// providerCatalogExtraClientModels returns the extra model ids the legacy
// `models` field represents: the operator-entered / migrated set. Route-,
// passthrough- and converted-derived extras are managed through their own
// surfaces and are excluded here so an old client's whole-table writeback
// cannot silently drop them.
func providerCatalogExtraClientModels(db *gorm.DB, providerID int) []string {
	var rows []database.ProviderExtraModel
	db.Where("provider_id = ? AND source IN ?", providerID, []string{"manual", "legacy"}).
		Order("upstream_model_id").Find(&rows)
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.UpstreamModelID)
	}
	return out
}

// providerCatalogReplaceClientModels replaces only the manual/legacy extra set,
// preserving route/passthrough/converted extras.
func providerCatalogReplaceClientModels(db *gorm.DB, providerID int, ids []string) error {
	return db.Transaction(func(tx *gorm.DB) error {
		pending := tx.Where("provider_id = ? AND source IN ?", providerID, []string{"manual", "legacy"})
		var retained []string
		for _, raw := range ids {
			if id := strings.TrimSpace(raw); id != "" {
				retained = append(retained, id)
			}
		}
		if len(retained) > 0 {
			pending = pending.Where("upstream_model_id NOT IN ?", retained)
		}
		if err := pending.Delete(&database.ProviderExtraModel{}).Error; err != nil {
			return err
		}
		seen := map[string]bool{}
		for _, raw := range ids {
			id := strings.TrimSpace(raw)
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			var existing database.ProviderExtraModel
			if err := tx.Where("provider_id = ? AND upstream_model_id = ?", providerID, id).First(&existing).Error; err == nil {
				// Another source already carries this id; keep it as-is.
				continue
			}
			row := database.ProviderExtraModel{
				ProviderID: providerID, UpstreamModelID: id, Source: "manual",
				Modalities: database.JSONOf(map[string]any{}), Capabilities: database.JSONOf(map[string]any{}),
				Extra: database.JSONOf(map[string]any{}), Structured: database.JSONOf(map[string]any{}),
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// providerFromParam loads the :id provider or writes a 404.
func (a *App) providerFromParam(c *gin.Context) (*database.Provider, bool) {
	id, _ := strconv.Atoi(c.Param("id"))
	var p database.Provider
	if err := a.GDB.First(&p, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Provider not found.")
		return nil, false
	}
	return &p, true
}

func emptyToNil(s string) *string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return &s
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func originOfURL(raw string) string { return services.CatalogOrigin(raw) }

// providerCatalogSummaries returns the picker projection for every provider in
// one request: provider identity, settings.enabled, status.state, anomaly and
// the slim model list. The upstream picker used to GET each provider's catalog
// separately; this collapses that fan-out.
func (a *App) providerCatalogSummaries(c *gin.Context) {
	var rows []database.Provider
	if err := a.GDB.Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"providers": services.BuildCatalogSummaries(a.GDB, rows, a.Cfg.Server.SecretKey),
	})
}

// RegisterProviderCatalogRoutes wires the catalog surface under
// /api/admin/providers/:id/catalog and the batch-enable action.
func RegisterProviderCatalogRoutes(g *gin.RouterGroup, a *App) {
	g.GET("/providers/catalog/summaries", a.providerCatalogSummaries)
	g.GET("/providers/:id/catalog", a.providerCatalogGet)
	g.PATCH("/providers/:id/catalog/settings", a.providerCatalogSettings)
	g.POST("/providers/:id/catalog/sync", a.providerCatalogSync)
	g.GET("/providers/:id/catalog/preview", a.providerCatalogPreview)
	g.GET("/providers/:id/catalog/changes", a.providerCatalogChanges)
	g.POST("/providers/:id/catalog/extra", a.providerCatalogExtraCreate)
	g.PATCH("/providers/:id/catalog/extra/*modelId", a.providerCatalogExtraUpdate)
	g.DELETE("/providers/:id/catalog/extra/*modelId", a.providerCatalogExtraDelete)
	g.POST("/providers/:id/catalog/convert", a.providerCatalogConvert)
	g.POST("/providers/:id/catalog/accept-empty", a.providerCatalogAcceptEmpty)
	g.POST("/providers/:id/catalog/follow-upstream", a.providerCatalogFollowUpstream)
	g.POST("/providers/catalog/batch-enable", a.providerCatalogBatchEnable)
}
