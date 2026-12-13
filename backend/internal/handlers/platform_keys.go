package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

const platformKeyPrefix = "vsapi-"

// platformKeyView is the dashboard/API projection of a platform API key. The
// secret is never part of it: it exists only in the create/rotate response.
type platformKeyView struct {
	ID           int      `json:"id"`
	UserID       int      `json:"user_id"`
	UserName     *string  `json:"user_name"`
	UserNickname *string  `json:"user_nickname"`
	Name         string   `json:"name"`
	KeyPrefix    string   `json:"key_prefix"`
	Scopes       []string `json:"scopes"`
	// EffectiveScopes is what the key can actually do right now: its stored
	// scopes intersected with the owner's current role. It differs after a
	// demotion, and is what /whoami reports.
	EffectiveScopes []string   `json:"effective_scopes"`
	Enabled         bool       `json:"enabled"`
	DisabledReason  *string    `json:"disabled_reason"`
	ExpiresAt       *time.Time `json:"expires_at"`
	LastUsedAt      *time.Time `json:"last_used_at"`
	CreatedAt       time.Time  `json:"created_at"`
}

func toPlatformKeyView(k *database.PlatformAPIKey, role string) platformKeyView {
	var scopes []string
	database.DecodeJSON(k.Scopes, &scopes)
	if scopes == nil {
		scopes = []string{}
	}
	effective := core.EffectiveScopes(scopes, role)
	if effective == nil {
		effective = []string{}
	}
	return platformKeyView{
		ID: k.ID, UserID: k.UserID, Name: k.Name, KeyPrefix: k.KeyPrefix,
		Scopes: scopes, EffectiveScopes: effective, Enabled: k.Enabled,
		DisabledReason: k.DisabledReason, ExpiresAt: k.ExpiresAt,
		LastUsedAt: k.LastUsedAt, CreatedAt: k.CreatedAt,
	}
}

// normaliseScopes trims, de-duplicates and validates a requested scope list
// against what the calling session may grant. Unknown or over-broad entries are
// rejected rather than silently dropped, so a client never believes it got a
// scope it did not.
func normaliseScopes(raw []string, role string) ([]string, string) {
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, s := range raw {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if !core.ScopeGrantableBy(role, s) {
			return nil, "Scope not permitted for your role: " + s
		}
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	sort.Strings(out)
	return out, ""
}

// nullableTime distinguishes an omitted "expires_at" (field absent or null → the
// caller said nothing) from an explicit clear (the caller sent JSON null). A
// plain *time.Time cannot tell them apart: both bind to nil, so a request that
// only renamed a key could never drop its expiry while a request that meant to
// keep it could never avoid rewriting it.
type nullableTime struct {
	Set   bool
	Value *time.Time
}

func (n *nullableTime) UnmarshalJSON(data []byte) error {
	n.Set = true
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		n.Value = nil
		return nil
	}
	var t time.Time
	if err := json.Unmarshal(trimmed, &t); err != nil {
		return err
	}
	n.Value = &t
	return nil
}

// normaliseAdminScopes is normaliseScopes for an operator editing *another*
// user's key. Scope escalation is still refused: an entry the target's role may
// not hold is rejected when it is a new grant. But an entry that is no longer
// grantable yet is already stored (e.g. a demoted owner's leftover owner-only
// scope) is simply dropped, because a demotion has already made it dead — and
// demanding the operator remove every stale entry in one save would make a
// partial cleanup impossible (the untouched stale entries would 422 the write).
func normaliseAdminScopes(raw []string, role string, stored []string) (scopes, dropped []string, msg string) {
	storedSet := make(map[string]bool, len(stored))
	for _, s := range stored {
		storedSet[strings.TrimSpace(s)] = true
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(raw))
	for _, s := range raw {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if !core.ScopeGrantableBy(role, s) {
			if storedSet[s] {
				dropped = append(dropped, s)
				continue
			}
			return nil, nil, "Scope not permitted for your role: " + s
		}
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	sort.Strings(out)
	sort.Strings(dropped)
	return out, dropped, ""
}

func (a *App) mePlatformKeys(c *gin.Context) {
	uv := core.GetUser(c)
	var rows []database.PlatformAPIKey
	if err := a.GDB.Where("user_id = ?", uv.User.ID).Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]platformKeyView, 0, len(rows))
	for i := range rows {
		v := toPlatformKeyView(&rows[i], uv.Role)
		v.UserName = uv.User.Username
		v.UserNickname = uv.User.Name
		out = append(out, v)
	}
	c.JSON(http.StatusOK, out)
}

func (a *App) mePlatformKeyCreate(c *gin.Context) {
	uv := core.GetUser(c)
	if !uv.IsStaff() {
		a.fail(c, http.StatusForbidden, "Platform API keys require staff privileges.")
		return
	}
	var in struct {
		Name      *string      `json:"name"`
		Scopes    []string     `json:"scopes"`
		ExpiresAt nullableTime `json:"expires_at"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	scopes, msg := normaliseScopes(in.Scopes, uv.Role)
	if msg != "" {
		a.fail(c, http.StatusUnprocessableEntity, msg)
		return
	}
	if len(scopes) == 0 {
		a.fail(c, http.StatusUnprocessableEntity, "at least one scope is required.")
		return
	}
	raw, err := core.GenerateToken(platformKeyPrefix)
	if err != nil {
		a.internal(c, err)
		return
	}
	name := "default"
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		name = strings.TrimSpace(*in.Name)
	}
	row := database.PlatformAPIKey{
		UserID: uv.User.ID, Name: name, KeyHash: core.HashToken(raw),
		KeyPrefix: core.PlatformKeyFingerprint(raw), Scopes: database.JSONOf(scopes),
		Enabled: true, ExpiresAt: in.ExpiresAt.Value,
	}
	if err := a.GDB.Create(&row).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.create", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeSelf, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: map[string]any{"name": row.Name, "scopes": scopes, "prefix": row.KeyPrefix},
		IP:     strPtr(clientIP(c)),
	})
	c.JSON(http.StatusCreated, gin.H{
		"id": row.ID, "user_id": row.UserID, "name": row.Name, "key_prefix": row.KeyPrefix,
		"scopes": scopes, "enabled": row.Enabled, "expires_at": row.ExpiresAt,
		"created_at": row.CreatedAt, "key": raw,
	})
}

// platformKeyForCaller loads one of the caller's own keys. A platform API key is
// scoped to its owner: api-key.* governs that owner's keys, never another staff
// member's, so automation cannot take over someone else's credential.
func (a *App) platformKeyForCaller(c *gin.Context, id int) (*database.PlatformAPIKey, bool) {
	uv := core.GetUser(c)
	var row database.PlatformAPIKey
	if err := a.GDB.Where("id = ? AND user_id = ?", id, uv.User.ID).First(&row).Error; err != nil {
		a.fail(c, http.StatusNotFound, "API key not found.")
		return nil, false
	}
	return &row, true
}

func (a *App) mePlatformKeyUpdate(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	rowPtr, ok := a.platformKeyForCaller(c, id)
	if !ok {
		return
	}
	row := *rowPtr
	var in struct {
		Name      *string      `json:"name"`
		Enabled   *bool        `json:"enabled"`
		Scopes    *[]string    `json:"scopes"`
		ExpiresAt nullableTime `json:"expires_at"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	// Track only the columns this request changes. A full Save(&row) would copy
	// a stale `enabled`/`disabled_reason` snapshot back, undoing a staff-loss
	// disable that landed between our read and write.
	updates := map[string]any{}
	if in.Name != nil {
		name := strings.TrimSpace(*in.Name)
		if name == "" {
			a.fail(c, http.StatusUnprocessableEntity, "name cannot be empty.")
			return
		}
		updates["name"] = name
	}
	if in.Enabled != nil {
		updates["enabled"] = *in.Enabled
		if *in.Enabled {
			updates["disabled_reason"] = nil
		}
	}
	if in.Scopes != nil {
		scopes, msg := normaliseScopes(*in.Scopes, uv.Role)
		if msg != "" {
			a.fail(c, http.StatusUnprocessableEntity, msg)
			return
		}
		if len(scopes) == 0 {
			a.fail(c, http.StatusUnprocessableEntity, "at least one scope is required.")
			return
		}
		updates["scopes"] = database.JSONOf(scopes)
	}
	if in.ExpiresAt.Set {
		updates["expires_at"] = in.ExpiresAt.Value
	}
	if len(updates) > 0 {
		if err := a.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", row.ID).
			Updates(updates).Error; err != nil {
			a.internal(c, err)
			return
		}
	}
	if err := a.GDB.First(&row, row.ID).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	detail := map[string]any{}
	if in.Name != nil {
		detail["name"] = row.Name
	}
	if in.Enabled != nil {
		detail["enabled"] = row.Enabled
	}
	if in.Scopes != nil {
		detail["scopes"] = row.Scopes
	}
	if in.ExpiresAt.Set {
		detail["expires_at"] = row.ExpiresAt
	}
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.update", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeSelf, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: detail, IP: strPtr(clientIP(c)),
	})
	c.JSON(http.StatusOK, toPlatformKeyView(&row, uv.Role))
}

func (a *App) mePlatformKeyDelete(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	res := a.GDB.Where("id = ? AND user_id = ?", id, uv.User.ID).
		Delete(&database.PlatformAPIKey{})
	if res.Error != nil {
		a.internal(c, res.Error)
		return
	}
	if res.RowsAffected == 0 {
		a.fail(c, http.StatusNotFound, "API key not found.")
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(id)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.delete", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeSelf, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		IP: strPtr(clientIP(c)),
	})
	c.Status(http.StatusNoContent)
}

// mePlatformKeyRotate mints a fresh secret for an existing key, keeping its
// scopes and settings. The old secret stops working immediately.
func (a *App) mePlatformKeyRotate(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	rowPtr, ok := a.platformKeyForCaller(c, id)
	if !ok {
		return
	}
	row := *rowPtr
	raw, err := core.GenerateToken(platformKeyPrefix)
	if err != nil {
		a.internal(c, err)
		return
	}
	row.KeyHash = core.HashToken(raw)
	row.KeyPrefix = core.PlatformKeyFingerprint(raw)
	if err := a.GDB.Save(&row).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.rotate", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeSelf, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: map[string]any{"prefix": row.KeyPrefix}, IP: strPtr(clientIP(c)),
	})
	var scopes []string
	database.DecodeJSON(row.Scopes, &scopes)
	c.JSON(http.StatusOK, gin.H{
		"id": row.ID, "user_id": row.UserID, "name": row.Name, "key_prefix": row.KeyPrefix,
		"scopes": scopes, "enabled": row.Enabled, "expires_at": row.ExpiresAt,
		"created_at": row.CreatedAt, "key": raw,
	})
}

// mePlatformKeyScopes reports the scope catalogue, marking which entries the
// caller may grant. The dashboard renders only the grantable ones.
//
// An owner editing another user's key may pass ?user_id=<id> to get the
// catalogue capped to that user's *current* role — the same cap the update
// endpoint enforces — so the picker never offers a scope the save would reject.
func (a *App) mePlatformKeyScopes(c *gin.Context) {
	uv := core.GetUser(c)
	role := uv.Role
	if raw := strings.TrimSpace(c.Query("user_id")); raw != "" {
		targetID, err := strconv.Atoi(raw)
		if err != nil {
			a.fail(c, http.StatusUnprocessableEntity, "invalid user_id.")
			return
		}
		if targetID != uv.User.ID {
			if !uv.IsOwner() {
				a.fail(c, http.StatusForbidden, "Only owners may inspect another user's scope catalogue.")
				return
			}
			var target database.User
			if err := a.GDB.Select("id", "role").First(&target, targetID).Error; err != nil {
				a.fail(c, http.StatusNotFound, "User not found.")
				return
			}
			role = target.Role
		}
	}
	actions := core.Actions()

	// The picker works in categories: every action is grouped under its category
	// so the dashboard can offer a per-category select-all, and only "read" is
	// offered as a broad shorthand.
	byCategory := make(map[string][]core.Action, 12)
	order := make([]string, 0, 12)
	for _, act := range actions {
		// Provider key actions need a provider slug, so they are offered per
		// provider below rather than as a bare category.
		if act.Tier == core.TierProviderKey {
			continue
		}
		if !core.ScopeGrantableBy(role, act.Name) {
			continue
		}
		if _, seen := byCategory[act.Category]; !seen {
			order = append(order, act.Category)
		}
		byCategory[act.Category] = append(byCategory[act.Category], act)
	}

	categories := make([]gin.H, 0, len(order))
	for _, cat := range order {
		acts := byCategory[cat]
		items := make([]gin.H, 0, len(acts))
		for _, act := range acts {
			items = append(items, gin.H{
				"scope": act.Name, "summary": act.Summary, "grantable": true,
			})
		}
		categories = append(categories, gin.H{"category": cat, "actions": items})
	}

	var broad []gin.H
	if core.ScopeGrantableBy(role, core.ScopeRead) {
		broad = append(broad, gin.H{
			"scope": core.ScopeRead, "summary": wildcardScopeSummary(core.ScopeRead),
		})
	}

	var providers []providerScopeRef
	if core.IsOwner(role) {
		a.GDB.Model(&database.Provider{}).Select("id", "slug", "name").
			Order("slug").Find(&providers)
	}
	if providers == nil {
		providers = []providerScopeRef{}
	}
	c.JSON(http.StatusOK, gin.H{
		"broad": broad, "categories": categories, "role": role,
		"can_manage_provider_keys": core.IsOwner(role),
		"providers":                providers,
	})
}

// providerScopeRef is the provider entry the scope picker renders. It carries
// json tags because database.Provider has none, so returning the row directly
// serialised "Slug"/"Name" and the dashboard rendered "undefined (undefined)".
type providerScopeRef struct {
	ID   int    `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// wildcardScopeSummary describes the one broad scope the picker offers.
func wildcardScopeSummary(scope string) string {
	if scope == core.ScopeRead {
		return "Every read-only action."
	}
	if category, ok := strings.CutSuffix(scope, ".*"); ok {
		return "Every " + category + " action."
	}
	return ""
}

// RegisterMePlatformKeyRoutes wires /api/me/api-keys.
func RegisterMePlatformKeyRoutes(r *gin.RouterGroup, a *App) {
	g := r.Group("/api-keys", core.RequireUser(), core.RequireStaff())
	g.GET("", a.mePlatformKeys)
	g.GET("/scopes", a.mePlatformKeyScopes)
	g.POST("", a.mePlatformKeyCreate)
	g.PATCH("/:id", a.mePlatformKeyUpdate)
	g.DELETE("/:id", a.mePlatformKeyDelete)
	g.POST("/:id/rotate", a.mePlatformKeyRotate)
}
