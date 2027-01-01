package services

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

// CatalogModelView is one entry of the merged catalog (snapshot + extras).
type CatalogModelView struct {
	UpstreamModelID string         `json:"upstream_model_id"`
	DisplayName     *string        `json:"display_name"`
	Description     *string        `json:"description"`
	LimitContext    *int           `json:"limit_context"`
	LimitInput      *int           `json:"limit_input"`
	LimitOutput     *int           `json:"limit_output"`
	Modalities      map[string]any `json:"modalities"`
	Capabilities    map[string]any `json:"capabilities"`
	Extra           map[string]any `json:"extra"`
	Source          string         `json:"source"`
	Sources         []string       `json:"sources"`
	FirstSeenAt     *time.Time     `json:"first_seen_at"`
	LastSeenAt      *time.Time     `json:"last_seen_at"`
	Missing         bool           `json:"missing"`
	References      CatalogRefs    `json:"references"`
}

// CatalogRefs lists how a model id is referenced. A reference is a usage
// pointer only; it never means the model is enabled or callable.
type CatalogRefs struct {
	RouteUpstreams []CatalogRouteRef `json:"route_upstreams"`
	Passthrough    []CatalogPTRef    `json:"passthrough"`
}

type CatalogRouteRef struct {
	RouteID        int    `json:"route_id"`
	ExposedModelID string `json:"exposed_model_id"`
	ProviderSlug   string `json:"provider_slug"`
}

type CatalogPTRef struct {
	Exposed string `json:"exposed"`
	Pool    string `json:"pool"`
}

// CatalogSettingsView is the sync configuration surfaced to the UI.
type CatalogSettingsView struct {
	Enabled                 bool   `json:"enabled"`
	IntervalSeconds         int    `json:"interval_seconds"`
	EffectiveIntervalSecond int    `json:"effective_interval_seconds"`
	SyncURL                 string `json:"sync_url"`
	SyncMethod              string `json:"sync_method"`
	SyncKeyID               *int   `json:"sync_key_id"`
	ConfigVersion           int    `json:"config_version"`
	SourceFingerprint       string `json:"source_fingerprint"`
	ResolvedURL             string `json:"resolved_url"`
	AutoPassthrough         bool   `json:"auto_passthrough"`
}

// CatalogStatusView is the sync status surfaced to the UI.
type CatalogStatusView struct {
	State              string     `json:"state"`
	LastAttemptAt      *time.Time `json:"last_attempt_at"`
	LastSuccessAt      *time.Time `json:"last_success_at"`
	LastError          *string    `json:"last_error"`
	AuthFailed         bool       `json:"auth_failed"`
	ModelCount         int        `json:"model_count"`
	ConsecutiveFailure int        `json:"consecutive_failures"`
	EmptyPending       bool       `json:"empty_catalog_pending"`
	OverlapPrompt      []string   `json:"overlap_prompt"`
}

// CatalogAnomalyView flags conditions needing operator attention.
type CatalogAnomalyView struct {
	EmptyPending      bool     `json:"empty_catalog_pending"`
	SourceChanged     bool     `json:"source_changed"`
	MissingReferenced []string `json:"missing_referenced"`
	OverlapExtra      []string `json:"overlap_extra_models"`
}

// CatalogCounts summarizes entry totals.
type CatalogCounts struct {
	Snapshot int `json:"snapshot"`
	Extra    int `json:"extra"`
	Total    int `json:"total"`
}

// CatalogView is the GET /providers/:id/catalog payload.
type CatalogView struct {
	ProviderID      int                 `json:"provider_id"`
	ProviderSlug    string              `json:"provider_slug"`
	ProviderName    string              `json:"provider_name"`
	ProviderEnabled bool                `json:"provider_enabled"`
	Settings        CatalogSettingsView `json:"settings"`
	Status          CatalogStatusView   `json:"status"`
	Anomaly         CatalogAnomalyView  `json:"anomaly"`
	Counts          CatalogCounts       `json:"counts"`
	Models          []CatalogModelView  `json:"models"`
}

// BuildCatalogView assembles the merged catalog for a provider.
func BuildCatalogView(db *gorm.DB, p *database.Provider, secretKey string) (*CatalogView, error) {
	sync, err := LoadCatalogSync(db, p.ID)
	if err != nil {
		return nil, err
	}
	var snapshot []database.ProviderCatalogModel
	db.Where("provider_id = ?", p.ID).Find(&snapshot)
	var extras []database.ProviderExtraModel
	db.Where("provider_id = ?", p.ID).Find(&extras)

	refs := catalogReferences(db, p)

	merged := make(map[string]*CatalogModelView)
	for i := range snapshot {
		r := &snapshot[i]
		fs, ls := r.FirstSeenAt, r.LastSeenAt
		merged[r.UpstreamModelID] = &CatalogModelView{
			UpstreamModelID: r.UpstreamModelID,
			DisplayName:     r.DisplayName,
			Description:     r.Description,
			LimitContext:    r.LimitContext,
			LimitInput:      r.LimitInput,
			LimitOutput:     r.LimitOutput,
			Modalities:      decodeJSONMap(r.Modalities),
			Capabilities:    decodeJSONMap(r.Capabilities),
			Extra:           decodeJSONMap(r.Extra),
			Source:          "sync",
			Sources:         []string{"sync"},
			FirstSeenAt:     &fs,
			LastSeenAt:      &ls,
			References:      refs[r.UpstreamModelID],
		}
	}
	for i := range extras {
		e := &extras[i]
		if existing, ok := merged[e.UpstreamModelID]; ok {
			// A manual extra row wins when it carries non-empty metadata.
			mergeExtraMetadata(existing, e)
			existing.Sources = append(existing.Sources, "extra")
			continue
		}
		merged[e.UpstreamModelID] = &CatalogModelView{
			UpstreamModelID: e.UpstreamModelID,
			DisplayName:     e.DisplayName,
			Description:     e.Description,
			LimitContext:    e.LimitContext,
			LimitInput:      e.LimitInput,
			LimitOutput:     e.LimitOutput,
			Modalities:      decodeJSONMap(e.Modalities),
			Capabilities:    decodeJSONMap(e.Capabilities),
			Extra:           decodeJSONMap(e.Extra),
			Source:          "extra",
			Sources:         []string{"extra"},
			References:      refs[e.UpstreamModelID],
		}
	}

	// A referenced id that is not in the snapshot is flagged missing.
	missingReferenced := []string{}
	for id, r := range refs {
		if _, ok := merged[id]; ok {
			continue
		}
		if len(r.RouteUpstreams) == 0 && len(r.Passthrough) == 0 {
			continue
		}
		missingReferenced = append(missingReferenced, id)
		merged[id] = &CatalogModelView{UpstreamModelID: id, Missing: true, References: r, Sources: []string{}}
	}
	sort.Strings(missingReferenced)

	models := make([]CatalogModelView, 0, len(merged))
	for _, m := range merged {
		if m.References.Passthrough == nil {
			m.References.Passthrough = []CatalogPTRef{}
		}
		if m.References.RouteUpstreams == nil {
			m.References.RouteUpstreams = []CatalogRouteRef{}
		}
		models = append(models, *m)
	}
	sort.Slice(models, func(i, j int) bool { return models[i].UpstreamModelID < models[j].UpstreamModelID })

	resolvedURL, _ := EffectiveCatalogURL(db, p, sync, secretKey)
	var overlap []string
	database.DecodeJSON(sync.OverlapPrompt, &overlap)
	if overlap == nil {
		overlap = []string{}
	}

	view := &CatalogView{
		ProviderID:      p.ID,
		ProviderSlug:    p.Slug,
		ProviderName:    p.Name,
		ProviderEnabled: p.Enabled,
		Settings: CatalogSettingsView{
			Enabled:                 sync.Enabled,
			IntervalSeconds:         sync.IntervalSeconds,
			EffectiveIntervalSecond: effectiveInterval(sync.IntervalSeconds),
			SyncURL:                 sync.SyncURL,
			SyncMethod:              sync.SyncMethod,
			SyncKeyID:               sync.SyncKeyID,
			ConfigVersion:           sync.ConfigVersion,
			SourceFingerprint:       sync.SourceFingerprint,
			ResolvedURL:             resolvedURL,
			AutoPassthrough:         sync.AutoPassthrough,
		},
		Status: CatalogStatusView{
			State:              catalogState(p, sync),
			LastAttemptAt:      sync.LastAttemptAt,
			LastSuccessAt:      sync.LastSuccessAt,
			LastError:          sync.LastError,
			AuthFailed:         sync.AuthFailed,
			ModelCount:         len(snapshot),
			ConsecutiveFailure: sync.ConsecutiveFailure,
			EmptyPending:       sync.EmptyPending,
			OverlapPrompt:      overlap,
		},
		Anomaly: CatalogAnomalyView{
			SourceChanged:     sync.SourceFingerprint != "" && sync.SourceFingerprint != resolvedURL,
			EmptyPending:      sync.EmptyPending,
			MissingReferenced: missingReferenced,
			OverlapExtra:      overlap,
		},
		Counts: CatalogCounts{Snapshot: len(snapshot), Extra: len(extras), Total: len(models)},
		Models: models,
	}
	return view, nil
}

// catalogState derives the display state.
func catalogState(p *database.Provider, sync *database.ProviderCatalogSync) string {
	if !p.Enabled {
		return "disabled"
	}
	if sync.AuthFailed {
		return "auth_failed"
	}
	if sync.EmptyPending {
		return "anomaly"
	}
	if sync.LastError != nil && *sync.LastError != "" {
		return "failed"
	}
	if !sync.Enabled {
		return "disabled"
	}
	if sync.LastSuccessAt != nil {
		return "ok"
	}
	return "idle"
}

func effectiveInterval(sync int) int {
	if sync > 0 {
		return sync
	}
	return GetInt("provider_catalog_sync_interval_seconds", 21600)
}

func decodeJSONMap(j database.JSON) map[string]any {
	out := map[string]any{}
	if len(j) == 0 {
		return out
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(j), &m); err == nil && m != nil {
		return m
	}
	return out
}

func mergeExtraMetadata(dst *CatalogModelView, e *database.ProviderExtraModel) {
	if e.DisplayName != nil && *e.DisplayName != "" {
		dst.DisplayName = e.DisplayName
	}
	if e.Description != nil && *e.Description != "" {
		dst.Description = e.Description
	}
	if e.LimitContext != nil {
		dst.LimitContext = e.LimitContext
	}
	if e.LimitInput != nil {
		dst.LimitInput = e.LimitInput
	}
	if e.LimitOutput != nil {
		dst.LimitOutput = e.LimitOutput
	}
	if m := decodeJSONMap(e.Modalities); len(m) > 0 {
		dst.Modalities = m
	}
	if m := decodeJSONMap(e.Capabilities); len(m) > 0 {
		dst.Capabilities = m
	}
	if m := decodeJSONMap(e.Extra); len(m) > 0 {
		dst.Extra = m
	}
}

// catalogReferences maps each upstream model id to the route/passthrough refs
// that use it for this provider.
func catalogReferences(db *gorm.DB, p *database.Provider) map[string]CatalogRefs {
	out := map[string]CatalogRefs{}
	var ups []database.RouteUpstream
	db.Where("provider_id = ?", p.ID).Find(&ups)
	routeIDs := make([]int, 0, len(ups))
	for _, u := range ups {
		routeIDs = append(routeIDs, u.RouteID)
	}
	exposedByRoute := map[int]string{}
	if len(routeIDs) > 0 {
		var routes []database.Route
		db.Where("id IN ?", routeIDs).Find(&routes)
		mIDs := make([]int, 0, len(routes))
		for _, r := range routes {
			mIDs = append(mIDs, r.ExposedModelID)
		}
		exposedByID := map[int]string{}
		if len(mIDs) > 0 {
			var models []database.ExposedModel
			db.Select("id, model_id").Where("id IN ?", mIDs).Find(&models)
			for _, m := range models {
				exposedByID[m.ID] = m.ModelID
			}
		}
		for _, r := range routes {
			exposedByRoute[r.ID] = exposedByID[r.ExposedModelID]
		}
	}
	for _, u := range ups {
		ref := out[u.UpstreamModel]
		ref.RouteUpstreams = append(ref.RouteUpstreams, CatalogRouteRef{
			RouteID: u.RouteID, ExposedModelID: exposedByRoute[u.RouteID], ProviderSlug: p.Slug,
		})
		out[u.UpstreamModel] = ref
	}

	if len(p.PassthroughModels) > 0 {
		for _, entry := range ReadMappings(p.PassthroughModels) {
			exposed, upstream, pool := entry.Exposed, entry.Upstream, entry.Pool
			id := upstream
			if id == "" {
				id = exposed
			}
			ref := out[id]
			ref.Passthrough = append(ref.Passthrough, CatalogPTRef{Exposed: exposed, Pool: pool})
			out[id] = ref
		}
	}
	return out
}

// parseCatalogPassthrough splits a passthrough entry into exposed / upstream /
// pool. The documented grammar is "exposed [=> upstream] [@ pool]". The known
// ambiguity is a Cloudflare upstream id that itself begins with "@"
// ("@cf/meta/…"): treating that leading "@" as a pool separator would silently
// truncate the id, so the catalog keeps the whole value and flags the entry
// instead of guessing. A pool is only recognised when it follows a non-leading
// "@" AND the upstream part does not itself start with "@".
func parseCatalogPassthrough(entry string) (exposed, upstream, pool string) {
	e := strings.TrimSpace(entry)
	exposed, upstream = e, e
	if i := strings.Index(e, "=>"); i >= 0 {
		exposed = strings.TrimSpace(e[:i])
		rest := strings.TrimSpace(e[i+2:])
		upstream = rest
		if !strings.HasPrefix(rest, "@") {
			if j := strings.Index(rest, "@"); j > 0 {
				upstream = strings.TrimSpace(rest[:j])
				pool = strings.TrimSpace(rest[j+1:])
			}
		}
	} else if !strings.HasPrefix(e, "@") {
		if j := strings.Index(e, "@"); j > 0 {
			exposed = strings.TrimSpace(e[:j])
			upstream = exposed
			pool = strings.TrimSpace(e[j+1:])
		}
	}
	return exposed, upstream, pool
}

// CatalogStateForProvider is the compact state used by the provider list.
func CatalogStateForProvider(db *gorm.DB, p *database.Provider) (state string, count int, lastSuccess *time.Time, anomaly bool) {
	var sync database.ProviderCatalogSync
	if err := db.Where("provider_id = ?", p.ID).First(&sync).Error; err == nil {
		state = catalogState(p, &sync)
		count = sync.ModelCount
		lastSuccess = sync.LastSuccessAt
		anomaly = sync.EmptyPending
	} else {
		state = catalogState(p, &database.ProviderCatalogSync{Enabled: false})
	}
	// A referenced id missing from the snapshot is an anomaly too.
	refs := catalogReferences(db, p)
	var snapIDs []string
	db.Model(&database.ProviderCatalogModel{}).Where("provider_id = ?", p.ID).Pluck("upstream_model_id", &snapIDs)
	snapSet := make(map[string]bool, len(snapIDs))
	var extraIDs []string
	db.Model(&database.ProviderExtraModel{}).Where("provider_id = ?", p.ID).Pluck("upstream_model_id", &extraIDs)
	for _, id := range extraIDs {
		snapSet[id] = true
	}
	for _, id := range snapIDs {
		snapSet[id] = true
	}
	for id, r := range refs {
		if (len(r.RouteUpstreams) > 0 || len(r.Passthrough) > 0) && !snapSet[id] {
			anomaly = true
			break
		}
	}
	return
}

// CatalogSummaryModel is the lightweight model entry the upstream picker needs:
// identity, display metadata, missing flag and sources — the full view carries
// limits/modalities/extra maps that the picker never reads.
type CatalogSummaryModel struct {
	UpstreamModelID string   `json:"upstream_model_id"`
	DisplayName     *string  `json:"display_name"`
	Description     *string  `json:"description"`
	Missing         bool     `json:"missing"`
	Sources         []string `json:"sources"`
}

// CatalogSummary is one provider's catalog projection in the batch response.
type CatalogSummary struct {
	ProviderID      int                   `json:"provider_id"`
	ProviderSlug    string                `json:"provider_slug"`
	ProviderName    string                `json:"provider_name"`
	ProviderEnabled bool                  `json:"provider_enabled"`
	Settings        CatalogSettingsView   `json:"settings"`
	Status          CatalogStatusView     `json:"status"`
	Anomaly         CatalogAnomalyView    `json:"anomaly"`
	Models          []CatalogSummaryModel `json:"models"`
}

// BuildCatalogSummaries assembles the summary projection for every provider in
// one pass. The upstream picker used to issue one GET per provider; this keeps
// the same data shape with a single query per table.
func BuildCatalogSummaries(db *gorm.DB, providers []database.Provider, secretKey string) []CatalogSummary {
	if len(providers) == 0 {
		return []CatalogSummary{}
	}
	ids := make([]int, 0, len(providers))
	for i := range providers {
		ids = append(ids, providers[i].ID)
	}
	out := make([]CatalogSummary, 0, len(providers))
	for i := range providers {
		p := &providers[i]
		view, err := BuildCatalogView(db, p, secretKey)
		if err != nil {
			continue
		}
		models := make([]CatalogSummaryModel, 0, len(view.Models))
		for _, m := range view.Models {
			models = append(models, CatalogSummaryModel{
				UpstreamModelID: m.UpstreamModelID,
				DisplayName:     m.DisplayName,
				Description:     m.Description,
				Missing:         m.Missing,
				Sources:         m.Sources,
			})
		}
		out = append(out, CatalogSummary{
			ProviderID:      view.ProviderID,
			ProviderSlug:    view.ProviderSlug,
			ProviderName:    view.ProviderName,
			ProviderEnabled: view.ProviderEnabled,
			Settings:        view.Settings,
			Status:          view.Status,
			Anomaly:         view.Anomaly,
			Models:          models,
		})
	}
	return out
}
