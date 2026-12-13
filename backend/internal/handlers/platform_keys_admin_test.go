package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// platformAdminApp builds an in-memory App with an owner and an admin, plus one
// platform key owned by the admin (with an existing expiry).
func platformAdminApp(t *testing.T) (app *App, owner, admin database.User, key database.PlatformAPIKey) {
	t.Helper()
	app, _ = platformTestApp(t, "owner", []string{"read"})

	adminName := "admin-user"
	admin = database.User{Sub: "sub-admin", Username: &adminName, Role: "admin", Enabled: true,
		TeamIDs: database.JSONOf([]string{})}
	if err := app.GDB.Create(&admin).Error; err != nil {
		t.Fatalf("create admin: %v", err)
	}
	if err := app.GDB.Where("role = ?", "owner").First(&owner).Error; err != nil {
		t.Fatalf("load owner: %v", err)
	}

	future := time.Now().UTC().Add(48 * time.Hour)
	key = database.PlatformAPIKey{
		UserID: admin.ID, Name: "admin-key", KeyHash: core.HashToken("vsapi-" + adminName),
		KeyPrefix: "vsapi-abcd", Scopes: database.JSONOf([]string{"read", "model.edit"}),
		Enabled: true, ExpiresAt: &future,
	}
	if err := app.GDB.Create(&key).Error; err != nil {
		t.Fatalf("create key: %v", err)
	}
	return app, owner, admin, key
}

// callAdminKey runs one admin api-key handler for a given key id as an actor,
// bypassing the router's RequireOwner gate (which is coverage of the route
// registration, not the handler).
func callAdminKey(t *testing.T, a *App, keyID, actorID int, method, body string, fn func(*gin.Context)) *httptest.ResponseRecorder {
	t.Helper()
	var actor database.User
	if err := a.GDB.First(&actor, actorID).Error; err != nil {
		t.Fatalf("load actor: %v", err)
	}
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(method, "/api/admin/api-keys/"+strconv.Itoa(keyID), strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set(core.CtxUser, &core.UserView{User: &actor, Role: actor.Role})
	c.Params = gin.Params{{Key: "id", Value: strconv.Itoa(keyID)}}
	fn(c)
	c.Writer.WriteHeaderNow()
	return w
}

func loadKey(t *testing.T, a *App, id int) database.PlatformAPIKey {
	t.Helper()
	var got database.PlatformAPIKey
	if err := a.GDB.First(&got, id).Error; err != nil {
		t.Fatalf("reload key: %v", err)
	}
	return got
}

// TestAdminUpdateKeepsExpiryWhenOmitted: a rename alone must not clear an
// existing expiry (the absent-vs-explicit-null distinction on expires_at).
func TestAdminUpdateKeepsExpiryWhenOmitted(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch, `{"name":"renamed"}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	got := loadKey(t, app, key.ID)
	if got.Name != "renamed" {
		t.Fatalf("name = %q, want renamed", got.Name)
	}
	if got.ExpiresAt == nil {
		t.Fatal("an omitted expires_at must keep the existing expiry")
	}
}

// TestAdminUpdateClearsExpiryOnExplicitNull: an explicit null removes the expiry.
func TestAdminUpdateClearsExpiryOnExplicitNull(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch, `{"expires_at":null}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	if got := loadKey(t, app, key.ID); got.ExpiresAt != nil {
		t.Fatalf("an explicit null must clear the expiry, got %v", got.ExpiresAt)
	}
}

// TestAdminScopesCappedByTargetRole: scope edits are validated against the
// target's role, not the operator's. An owner cannot stuff an owner-only scope
// (provider.delete) into an admin's key.
func TestAdminScopesCappedByTargetRole(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch, `{"scopes":["read","provider.delete"]}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("owner stuffing provider.delete into an admin key answered %d, want 422: %s",
			w.Code, w.Body.String())
	}
}

// TestAdminScopeEditCleansStaleEntry: a demoted owner's key still stores an
// owner-only scope (provider.delete). The operator may keep it untouched (no
// scopes field) or explicitly save the remaining valid scopes; a stale entry that
// is dropped on save is cleaned, while a *new* over-broad entry is still refused.
func TestAdminScopeEditCleansStaleEntry(t *testing.T) {
	app, owner, admin, key := platformAdminApp(t)
	// Simulate the key of a user demoted to admin while still holding an
	// owner-only stored scope.
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", key.ID).
		Updates(map[string]any{"scopes": database.JSONOf([]string{"read", "provider.delete"})}).Error; err != nil {
		t.Fatalf("seed stale scope: %v", err)
	}
	// Saving with the stale entry removed must succeed (target cannot hold it,
	// but it was already stored, so it is cleaned rather than treated as a new
	// escalation).
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch, `{"scopes":["read"]}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("cleaning a stale scope answered %d, want 200: %s", w.Code, w.Body.String())
	}
	var scopes []string
	database.DecodeJSON(loadKey(t, app, key.ID).Scopes, &scopes)
	if len(scopes) != 1 || scopes[0] != "read" {
		t.Fatalf("stale scope not cleaned: %v", scopes)
	}
	_ = admin
}

// TestAdminDisableNeverEnables: the admin disable endpoint turns a key off.
func TestAdminDisableNeverEnables(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPost, ``, app.adminPlatformKeyDisable)
	if w.Code != http.StatusOK {
		t.Fatalf("disable status %d: %s", w.Code, w.Body.String())
	}
	if got := loadKey(t, app, key.ID); got.Enabled {
		t.Fatal("admin disable must leave the key disabled")
	}
}

// TestAdminRenameDoesNotTouchScopesOrEnabled: a rename must rewrite only the
// name. A full Save(&row) would copy the pre-read scope/enable snapshot back,
// so this guards the targeted-column write that replaced it.
func TestAdminRenameDoesNotTouchScopesOrEnabled(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	// Simulate a disable that landed after the handler's read but before its
	// write by toggling the row in the DB right before the update runs.
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", key.ID).
		Updates(map[string]any{"enabled": false}).Error; err != nil {
		t.Fatalf("seed disable: %v", err)
	}
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch, `{"name":"renamed"}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	got := loadKey(t, app, key.ID)
	if got.Name != "renamed" {
		t.Fatalf("name = %q, want renamed", got.Name)
	}
	// The stale read had enabled=true; the rename must not resurrect it.
	if got.Enabled {
		t.Fatal("renaming a key must not re-enable a key disabled out-of-band")
	}
	var scopes []string
	database.DecodeJSON(got.Scopes, &scopes)
	if len(scopes) != 2 || scopes[0] != "read" || scopes[1] != "model.edit" {
		t.Fatalf("rename changed stored scopes: %v", scopes)
	}
}

// TestAdminRenewsExpiredKey: an expired-but-enabled key stays enabled through a
// renewal, and the new expiry is stored. Renewal does not flip enable state.
func TestAdminRenewsExpiredKey(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	past := time.Now().UTC().Add(-24 * time.Hour)
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", key.ID).
		Updates(map[string]any{"expires_at": past}).Error; err != nil {
		t.Fatalf("seed expiry: %v", err)
	}
	future := time.Now().UTC().Add(72 * time.Hour).Format(time.RFC3339)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch,
		`{"expires_at":"`+future+`"}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	got := loadKey(t, app, key.ID)
	if got.ExpiresAt == nil || !got.ExpiresAt.After(time.Now().UTC()) {
		t.Fatalf("renewal did not store a future expiry: %v", got.ExpiresAt)
	}
	if !got.Enabled {
		t.Fatal("renewing an expired key must not disable it")
	}
}

// TestAdminRenewalDoesNotLiftSeparateDisable: a renewal updates only the expiry;
// a key disabled for losing staff stays disabled even if re-dated.
func TestAdminRenewalDoesNotLiftSeparateDisable(t *testing.T) {
	app, owner, _, key := platformAdminApp(t)
	reason := database.PlatformAPIKeyDisabledLostStaff
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", key.ID).
		Updates(map[string]any{"enabled": false, "disabled_reason": reason}).Error; err != nil {
		t.Fatalf("seed disable: %v", err)
	}
	future := time.Now().UTC().Add(72 * time.Hour).Format(time.RFC3339)
	w := callAdminKey(t, app, key.ID, owner.ID, http.MethodPatch,
		`{"expires_at":"`+future+`"}`, app.adminPlatformKeyUpdate)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	got := loadKey(t, app, key.ID)
	if got.Enabled {
		t.Fatal("renewal must not re-enable a key disabled for another reason")
	}
	if got.DisabledReason == nil || *got.DisabledReason != reason {
		t.Fatalf("renewal cleared the disable reason: %v", got.DisabledReason)
	}
}

// callScopesAs runs mePlatformKeyScopes as actorID with an optional user_id query.
func callScopesAs(t *testing.T, a *App, actorID int, userID string) *httptest.ResponseRecorder {
	t.Helper()
	var actor database.User
	if err := a.GDB.First(&actor, actorID).Error; err != nil {
		t.Fatalf("load actor: %v", err)
	}
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	url := "/api/me/api-keys/scopes"
	if userID != "" {
		url += "?user_id=" + userID
	}
	c.Request = httptest.NewRequest(http.MethodGet, url, nil)
	c.Set(core.CtxUser, &core.UserView{User: &actor, Role: actor.Role})
	a.mePlatformKeyScopes(c)
	c.Writer.WriteHeaderNow()
	return w
}

// TestScopesCatalogueCappedForTargetRole: an owner asking for another user's
// catalogue gets it capped to the *target's* role — no owner-only actions, and
// provider-key management is withheld — matching the update endpoint's cap.
func TestScopesCatalogueCappedForTargetRole(t *testing.T) {
	app, owner, admin, _ := platformAdminApp(t)
	w := callScopesAs(t, app, owner.ID, strconv.Itoa(admin.ID))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		Role       string `json:"role"`
		Categories []struct {
			Category string `json:"category"`
			Actions  []struct {
				Scope string `json:"scope"`
			} `json:"actions"`
		} `json:"categories"`
		CanManageProviderKeys bool `json:"can_manage_provider_keys"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Role != "admin" {
		t.Fatalf("role = %q, want admin (target's role, not the caller's)", body.Role)
	}
	if body.CanManageProviderKeys {
		t.Fatal("an admin target must not expose provider-key management")
	}
	for _, cat := range body.Categories {
		for _, act := range cat.Actions {
			if act.Scope == "provider.delete" || act.Scope == "user.edit" || act.Scope == "setting.edit" {
				t.Fatalf("owner-only scope %q leaked into an admin's catalogue", act.Scope)
			}
		}
	}
}

// TestScopesCatalogueTargetForbiddenForNonOwner: only owners may inspect another
// user's catalogue; an admin asking for someone else is refused.
func TestScopesCatalogueTargetForbiddenForNonOwner(t *testing.T) {
	app, _, admin, _ := platformAdminApp(t)
	w := callScopesAs(t, app, admin.ID, strconv.Itoa(admin.ID+999))
	if w.Code != http.StatusForbidden {
		t.Fatalf("an admin inspecting another user's catalogue answered %d, want 403: %s",
			w.Code, w.Body.String())
	}
}
