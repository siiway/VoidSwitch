package services

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/redisx"
	"github.com/siiway/voidswitch/internal/services/providers"
)

// CatalogSyncOutcome is the result of one sync attempt.
type CatalogSyncOutcome struct {
	State        string
	Added        []string
	Removed      []string
	Metadata     []string
	ModelCount   int
	EmptyPending bool
	AuthFailed   bool
	Message      string
	StatusCode   int
}

var catalogRedis *redisx.Service

// SetCatalogRedis wires the Redis service used for cross-instance sync leases.
func SetCatalogRedis(r *redisx.Service) { catalogRedis = r }

// syncKeyID dereferences an optional sync key id (0 when anonymous).
func syncKeyID(id *int) int {
	if id == nil {
		return 0
	}
	return *id
}

// CatalogLeaseName is the per-provider mutual-exclusion key manual and scheduled
// syncs share.
func CatalogLeaseName(providerID int) string {
	return fmt.Sprintf("catalog:sync:%d", providerID)
}

// LoadCatalogSync returns the provider's sync row, creating a default (automatic
// sync on) when absent. It never depends on a successful sync.
func LoadCatalogSync(db *gorm.DB, providerID int) (*database.ProviderCatalogSync, error) {
	var row database.ProviderCatalogSync
	err := db.Where("provider_id = ?", providerID).First(&row).Error
	if err == nil {
		return &row, nil
	}
	if err != gorm.ErrRecordNotFound {
		return nil, err
	}
	row = database.ProviderCatalogSync{
		ProviderID: providerID, Enabled: true, IntervalSeconds: 0,
		SyncMethod: "GET", ConfigVersion: 1,
		OverlapPrompt: database.JSONOf([]string{}),
	}
	if err := db.Create(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

// catalogCredential resolves the credential for a sync. Cross-origin sources are
// always anonymous, so the key is ignored there rather than leaked.
func catalogCredential(db *gorm.DB, p *database.Provider, sync *database.ProviderCatalogSync, secretKey, effectiveURL string) (string, error) {
	baseOrigin := originOf(providers.GetAdapter(p).BaseURL())
	endpointOrigin := originOf(effectiveURL)
	if baseOrigin == "" || endpointOrigin == "" || baseOrigin != endpointOrigin {
		return "", nil
	}
	if sync.SyncKeyID == nil {
		return "", nil
	}
	var key database.ApiKey
	if err := db.First(&key, *sync.SyncKeyID).Error; err != nil {
		return "", fmt.Errorf("sync credential not found")
	}
	if key.Status != "active" {
		return "", fmt.Errorf("sync credential is inactive")
	}
	if key.ProviderID != p.ID {
		return "", fmt.Errorf("the sync credential does not belong to this provider")
	}
	plain, err := cryptoutil.DecryptSecret(key.KeyCiphertext, secretKey)
	if err != nil {
		return "", fmt.Errorf("the stored credential could not be decrypted")
	}
	return plain, nil
}

// EffectiveCatalogURL resolves the URL a sync would request, without fetching.
func EffectiveCatalogURL(db *gorm.DB, p *database.Provider, sync *database.ProviderCatalogSync, secretKey string) (string, error) {
	adapter := providers.GetAdapter(p)
	base := adapter.BaseURL()
	if strings.TrimSpace(sync.SyncURL) == "" {
		// Built-in endpoint. Cloudflare needs the account id from its key, so try
		// the bound credential when one exists.
		var apiKey string
		if sync.SyncKeyID != nil {
			if k, err := catalogCredential(db, p, sync, secretKey, base); err == nil {
				apiKey = k
			}
		}
		return DefaultCatalogURL(adapter, apiKey)
	}
	return ResolveCatalogURL(base, sync.SyncURL)
}

// SyncProviderCatalog runs one discovery sync for a provider. It writes only on
// a complete success and never lets a stale result (a changed config or a lost
// lease) overwrite a newer one.
func SyncProviderCatalog(ctx context.Context, db *gorm.DB, secretKey string, providerID int, acceptEmpty bool) (*CatalogSyncOutcome, error) {
	var p database.Provider
	if err := db.First(&p, providerID).Error; err != nil {
		return nil, fmt.Errorf("provider not found")
	}
	sync, err := LoadCatalogSync(db, providerID)
	if err != nil {
		return nil, err
	}
	effectiveURL, err := EffectiveCatalogURL(db, &p, sync, secretKey)
	if err != nil {
		return nil, err
	}
	token, err := catalogCredential(db, &p, sync, secretKey, effectiveURL)
	if err != nil {
		return nil, err
	}

	// Attribute the operator-side fetch-models row this sync writes: the
	// provider always, plus the triggering user's IP/UA when a dashboard user
	// started it (scheduled syncs carry none of those).
	if prev := scopeFrom(ctx); prev.providerID == 0 {
		if prev.ip != "" || prev.userAgent != "" || prev.userSub != "" {
			ctx = WithInternalScopeOperator(ctx, p.ID, p.Name, syncKeyID(sync.SyncKeyID), prev.userSub, prev.ip, prev.userAgent)
		} else {
			ctx = WithInternalScope(ctx, p.ID, p.Name, syncKeyID(sync.SyncKeyID), "")
		}
	}

	// One sync at a time per provider across instances.
	var release func()
	owned := func() bool { return ctx.Err() == nil }
	if catalogRedis != nil {
		var ok bool
		release, owned, ok = catalogRedis.AcquireCheckedLease(ctx, CatalogLeaseName(providerID), 5*time.Minute)
		if !ok {
			return &CatalogSyncOutcome{State: "syncing", Message: "a sync is already running"}, nil
		}
		defer release()
	}

	startVersion := sync.ConfigVersion
	startedAt := time.Now().UTC().Truncate(time.Microsecond)
	claim := db.WithContext(ctx).Model(&database.ProviderCatalogSync{}).Where("provider_id = ? AND config_version = ? AND (last_attempt_at IS NULL OR last_attempt_at < ?)", providerID, startVersion, startedAt).Update("last_attempt_at", startedAt)
	if claim.Error != nil {
		return nil, claim.Error
	}
	if claim.RowsAffected != 1 {
		return &CatalogSyncOutcome{State: "stale"}, nil
	}

	adapter := providers.GetAdapter(&p)
	if cf, ok := adapter.(*providers.CloudflareProvider); ok {
		token = cf.CatalogToken(token)
	}
	client, fetchErr := catalogClient(db, &p, secretKey)
	var res *CatalogFetchResult
	if fetchErr == nil {
		res, fetchErr = FetchCatalog(ctx, client, http.MethodGet, effectiveURL, token, adapter.GetStyle())
	}

	// Reload the row: if the configuration changed while we fetched, its results
	// belong to the old version and must not overwrite the new one.
	var fresh database.ProviderCatalogSync
	if err := db.Where("provider_id = ?", providerID).First(&fresh).Error; err != nil {
		return nil, err
	}
	if !owned() || fresh.ConfigVersion != startVersion || fresh.LastAttemptAt == nil || !fresh.LastAttemptAt.Equal(startedAt) {
		return &CatalogSyncOutcome{State: "stale"}, nil
	}
	if fetchErr != nil {
		authFailed := catalogAuthFailed(fetchErr)
		fetchErr = safeCatalogError(fetchErr)
		applyCatalogFailure(db.WithContext(ctx).Where("config_version = ? AND last_attempt_at = ?", startVersion, startedAt), providerID, fetchErr, authFailed, startedAt)
		out := &CatalogSyncOutcome{State: "failed", AuthFailed: authFailed, Message: fetchErr.Error()}
		if fe, ok := fetchErr.(*ModelsFetchError); ok {
			out.StatusCode = fe.ErrorStatus()
		}
		return out, fetchErr
	}

	newRows := buildCatalogRows(res.Items, startedAt)
	out := &CatalogSyncOutcome{}
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("provider_id = ?", providerID).First(&fresh).Error; err != nil {
			return err
		}
		if !owned() || fresh.ConfigVersion != startVersion || fresh.LastAttemptAt == nil || !fresh.LastAttemptAt.Equal(startedAt) {
			out.State = "stale"
			return nil
		}
		var oldRows []database.ProviderCatalogModel
		if err := tx.Where("provider_id = ?", providerID).Find(&oldRows).Error; err != nil {
			return err
		}
		oldByID := map[string]database.ProviderCatalogModel{}
		for _, r := range oldRows {
			oldByID[r.UpstreamModelID] = r
		}
		newByID := map[string]database.ProviderCatalogModel{}
		for _, r := range newRows {
			newByID[r.UpstreamModelID] = r
		}

		// Empty-catalog protection: a non-empty snapshot is never replaced by a
		// legitimate empty one without explicit confirmation.
		if len(newRows) == 0 && len(oldRows) > 0 && !acceptEmpty {
			if err := tx.Model(&database.ProviderCatalogSync{}).
				Where("provider_id = ?", providerID).
				Updates(map[string]any{
					"empty_pending": true, "last_attempt_at": startedAt,
					"last_error": nil, "auth_failed": false, "consecutive_failures": 0,
					"updated_at": time.Now().UTC(),
				}).Error; err != nil {
				return err
			}
			out.State = "anomaly"
			out.EmptyPending = true
			out.Message = "the upstream returned an empty catalog; the last snapshot was kept"
			return nil
		}

		// Diff against the previous snapshot and record actual changes only.
		var changes []database.ProviderCatalogChange
		for id, nr := range newByID {
			old, existed := oldByID[id]
			if !existed {
				changes = append(changes, database.ProviderCatalogChange{
					ProviderID: providerID, CreatedAt: startedAt, Kind: "added",
					UpstreamModelID: id, After: database.JSONOf(catalogRowPublic(nr)),
				})
				out.Added = append(out.Added, id)
				continue
			}
			if diff := catalogMetadataDiff(old, nr); diff != nil {
				changes = append(changes, database.ProviderCatalogChange{
					ProviderID: providerID, CreatedAt: startedAt, Kind: "metadata",
					UpstreamModelID: id,
					Before:          database.JSONOf(diff["before"]),
					After:           database.JSONOf(diff["after"]),
				})
				out.Metadata = append(out.Metadata, id)
			}
		}
		for id, old := range oldByID {
			if _, ok := newByID[id]; !ok {
				changes = append(changes, database.ProviderCatalogChange{
					ProviderID: providerID, CreatedAt: startedAt, Kind: "removed",
					UpstreamModelID: id, Before: database.JSONOf(catalogRowPublic(old)),
				})
				out.Removed = append(out.Removed, id)
			}
		}

		// Replace the snapshot wholesale.
		if err := tx.Where("provider_id = ?", providerID).Delete(&database.ProviderCatalogModel{}).Error; err != nil {
			return err
		}
		// Preserve first_seen_at for models that already existed.
		for i := range newRows {
			if old, ok := oldByID[newRows[i].UpstreamModelID]; ok {
				newRows[i].FirstSeenAt = old.FirstSeenAt
			}
			newRows[i].ProviderID = providerID
		}
		if len(newRows) > 0 {
			if err := tx.CreateInBatches(&newRows, 200).Error; err != nil {
				return err
			}
		}

		// Capture the raw upstream model-list payload for the git-style change
		// history, pruning to the last 30 snapshots.
		rawPayload, marshalErr := json.Marshal(res.Items)
		if marshalErr != nil {
			return marshalErr
		}
		if err := tx.Create(&database.ProviderCatalogSnapshot{
			ProviderID: providerID, CreatedAt: startedAt, Payload: database.JSON(rawPayload),
		}).Error; err != nil {
			return err
		}
		if err := tx.Exec(`DELETE FROM provider_catalog_snapshots WHERE provider_id = ? AND id NOT IN (SELECT id FROM provider_catalog_snapshots WHERE provider_id = ? ORDER BY id DESC LIMIT 30)`, providerID, providerID).Error; err != nil {
			return err
		}

		// Auto-passthrough: when enabled on the sync settings, every newly
		// discovered model is added to the provider's passthrough whitelist so
		// it is callable immediately without manual editing.
		if fresh.AutoPassthrough && len(out.Added) > 0 {
			var prov database.Provider
			if err := tx.Where("id = ?", providerID).First(&prov).Error; err != nil {
				return err
			}
			mappings := ReadMappings(prov.PassthroughModels)
			have := map[string]bool{}
			for _, m := range mappings {
				have[m.Exposed] = true
			}
			for _, id := range out.Added {
				if have[id] {
					continue
				}
				mappings = append(mappings, PassthroughMapping{Exposed: id, Upstream: id})
				have[id] = true
			}
			encoded, err := json.Marshal(mappings)
			if err != nil {
				return err
			}
			if err := tx.Model(&database.Provider{}).Where("id = ?", providerID).Update("passthrough_models", database.JSON(encoded)).Error; err != nil {
				return err
			}
		}

		if len(changes) > 0 {
			if err := tx.CreateInBatches(&changes, 200).Error; err != nil {
				return err
			}
			if err := tx.Exec(`DELETE FROM provider_catalog_changes WHERE provider_id = ? AND created_at NOT IN (SELECT DISTINCT created_at FROM provider_catalog_changes WHERE provider_id = ? ORDER BY created_at DESC LIMIT 30)`, providerID, providerID).Error; err != nil {
				return err
			}
		}

		// First-success overlap prompt: extra models that also exist in the fresh
		// snapshot are candidates to switch to "follow upstream only".
		updates := map[string]any{
			"last_attempt_at":      startedAt,
			"last_success_at":      startedAt,
			"last_error":           nil,
			"auth_failed":          false,
			"consecutive_failures": 0,
			"model_count":          len(newRows),
			"empty_pending":        false,
			"source_fingerprint":   effectiveURL,
			"updated_at":           time.Now().UTC(),
		}
		if fresh.LastSuccessAt == nil && !fresh.OverlapPrompted {
			overlap := overlapExtraModels(tx, providerID, newByID)
			if len(overlap) > 0 {
				updates["overlap_prompt"] = database.JSONOf(overlap)
				updates["overlap_prompted"] = true
			}
		}
		if err := tx.Model(&database.ProviderCatalogSync{}).Where("provider_id = ?", providerID).Updates(updates).Error; err != nil {
			return err
		}
		out.State = "ok"
		out.ModelCount = len(newRows)
		out.Message = fmt.Sprintf("synced %d model(s)", len(newRows))
		if !owned() {
			return fmt.Errorf("catalog sync lease lost")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if out.Added == nil {
		out.Added = []string{}
	}
	if out.Removed == nil {
		out.Removed = []string{}
	}
	if out.Metadata == nil {
		out.Metadata = []string{}
	}
	sort.Strings(out.Added)
	sort.Strings(out.Removed)
	sort.Strings(out.Metadata)
	return out, nil
}

func safeCatalogError(err error) error {
	var fe *ModelsFetchError
	if asModelsFetchError(err, &fe) && fe.Status > 0 {
		// Keep the full diagnostic (endpoint, upstream status, redacted headers
		// and body preview) so the operator sees why the upstream refused the
		// sync. The body/headers were already redacted where they were read.
		return &ModelsFetchError{
			Endpoint:   fe.Endpoint,
			Method:     fe.Method,
			Status:     fe.Status,
			StatusText: fe.StatusText,
			Headers:    fe.Headers,
			Body:       fe.Body,
			Reason:     fmt.Sprintf("catalog request failed (HTTP %d)", fe.Status),
			Err:        fe.Err,
		}
	}
	return fmt.Errorf("catalog request failed or returned incomplete data")
}

func catalogAuthFailed(err error) bool {
	var fe *ModelsFetchError
	if ok := asModelsFetchError(err, &fe); ok {
		return fe.Status == 401 || fe.Status == 403
	}
	return false
}

func asModelsFetchError(err error, target **ModelsFetchError) bool {
	for err != nil {
		if fe, ok := err.(*ModelsFetchError); ok {
			*target = fe
			return true
		}
		type unwrapper interface{ Unwrap() error }
		u, ok := err.(unwrapper)
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

func applyCatalogFailure(db *gorm.DB, providerID int, fetchErr error, authFailed bool, at time.Time) {
	msg := fetchErr.Error()
	if len(msg) > 4000 {
		msg = msg[:4000]
	}
	db.Model(&database.ProviderCatalogSync{}).Where("provider_id = ?", providerID).
		Updates(map[string]any{
			"last_attempt_at":      at,
			"last_error":           msg,
			"auth_failed":          authFailed,
			"consecutive_failures": gorm.Expr("consecutive_failures + 1"),
			"updated_at":           time.Now().UTC(),
		})
}

func buildCatalogRows(items []any, now time.Time) []database.ProviderCatalogModel {
	rows := make([]database.ProviderCatalogModel, 0, len(items))
	seen := map[string]bool{}
	for _, it := range items {
		id := modelItemID(it)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		md := extractCatalogMetadata(it)
		rows = append(rows, database.ProviderCatalogModel{
			UpstreamModelID: id,
			DisplayName:     md.DisplayName,
			Description:     md.Description,
			LimitContext:    md.LimitContext,
			LimitInput:      md.LimitInput,
			LimitOutput:     md.LimitOutput,
			Modalities:      database.JSONOf(md.Modalities),
			Capabilities:    database.JSONOf(md.Capabilities),
			Extra:           database.JSONOf(md.Extra),
			Structured:      database.JSONOf(md.Structured),
			FirstSeenAt:     now,
			LastSeenAt:      now,
		})
	}
	return rows
}

// catalogRowPublic is the JSON snapshot of a catalog row for the change history.
func catalogRowPublic(r database.ProviderCatalogModel) map[string]any {
	out := map[string]any{
		"upstream_model_id": r.UpstreamModelID,
		"display_name":      r.DisplayName,
		"description":       r.Description,
		"limit_context":     r.LimitContext,
		"limit_input":       r.LimitInput,
		"limit_output":      r.LimitOutput,
	}
	return out
}

// catalogMetadataDiff returns before/after maps when user-relevant metadata
// changed, or nil when the two rows are equivalent. Order/timestamp noise never
// counts as a change.
func catalogMetadataDiff(old, cur database.ProviderCatalogModel) map[string]map[string]any {
	before := map[string]any{}
	after := map[string]any{}
	cmpPtrStr := func(key string, a, b *string) {
		av, bv := derefStr(a), derefStr(b)
		if av != bv {
			before[key] = av
			after[key] = bv
		}
	}
	cmpPtrInt := func(key string, a, b *int) {
		if derefInt(a) != derefInt(b) {
			before[key] = a
			after[key] = b
		}
	}
	cmpPtrStr("display_name", old.DisplayName, cur.DisplayName)
	cmpPtrStr("description", old.Description, cur.Description)
	cmpPtrInt("limit_context", old.LimitContext, cur.LimitContext)
	cmpPtrInt("limit_input", old.LimitInput, cur.LimitInput)
	cmpPtrInt("limit_output", old.LimitOutput, cur.LimitOutput)
	for name, pair := range map[string][2]database.JSON{"modalities": {old.Modalities, cur.Modalities}, "capabilities": {old.Capabilities, cur.Capabilities}, "extra": {old.Extra, cur.Extra}} {
		a, b := JSONValue(pair[0]), JSONValue(pair[1])
		if !reflect.DeepEqual(a, b) {
			before[name] = a
			after[name] = b
		}
	}
	if len(before) == 0 {
		return nil
	}
	return map[string]map[string]any{"before": before, "after": after}
}

// overlapExtraModels returns extra model ids that also appear in the snapshot.
func overlapExtraModels(tx *gorm.DB, providerID int, snapshot map[string]database.ProviderCatalogModel) []string {
	var extras []database.ProviderExtraModel
	tx.Where("provider_id = ?", providerID).Find(&extras)
	var out []string
	for _, e := range extras {
		if _, ok := snapshot[e.UpstreamModelID]; ok {
			out = append(out, e.UpstreamModelID)
		}
	}
	sort.Strings(out)
	return out
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func derefInt(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

// JSONValue decodes a JSON column into a generic value for API output.
func JSONValue(j database.JSON) any {
	if len(j) == 0 {
		return nil
	}
	var v any
	if err := json.Unmarshal([]byte(j), &v); err != nil {
		return nil
	}
	return v
}

// ProviderBaseURL is the adapter's effective base URL for a provider record.
func ProviderBaseURL(p *database.Provider) string {
	return providers.GetAdapter(p).BaseURL()
}

// CatalogOrigin returns the normalised origin of a URL.
func CatalogOrigin(raw string) string { return originOf(raw) }
