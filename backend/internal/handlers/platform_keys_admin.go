package handlers

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// The admin surface for platform API keys. It is deliberately narrow: an
// owner/co-owner may inspect another user's keys' metadata and edit their
// non-secret configuration (rename, scopes, expiry), disable them or delete
// them — but never create one on someone's behalf, read a plaintext secret,
// re-enable one, or rotate one. The secret belongs to its owner alone.
//
// Scope edits are validated against the *target* user's current role, not the
// operator's: an owner editing an admin's key still cannot grant a scope the
// admin could not hold, so a demoted admin's key can never carry owner-only
// power.

// adminPlatformKeysList returns every platform API key with its owner metadata.
// Owner/co-owner only.
func (a *App) adminPlatformKeysList(c *gin.Context) {
	var rows []database.PlatformAPIKey
	if err := a.GDB.Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	users := map[int]*database.User{}
	out := make([]platformKeyView, 0, len(rows))
	for i := range rows {
		row := &rows[i]
		owner, ok := users[row.UserID]
		if !ok {
			var found database.User
			if err := a.GDB.First(&found, row.UserID).Error; err == nil {
				owner = &found
			}
			users[row.UserID] = owner
		}
		role := ""
		if owner != nil {
			role = owner.Role
		}
		v := toPlatformKeyView(row, role)
		if owner != nil {
			v.UserName = owner.Username
			v.UserNickname = owner.Name
		}
		out = append(out, v)
	}
	c.JSON(http.StatusOK, out)
}

// adminPlatformKeyForTarget loads one key plus its owner. Missing key or owner
// is a 404.
func (a *App) adminPlatformKeyForTarget(c *gin.Context, id int) (*database.PlatformAPIKey, *database.User, bool) {
	var row database.PlatformAPIKey
	if err := a.GDB.First(&row, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "API key not found.")
		return nil, nil, false
	}
	var owner database.User
	if err := a.GDB.First(&owner, row.UserID).Error; err != nil {
		a.fail(c, http.StatusNotFound, "API key owner not found.")
		return nil, nil, false
	}
	return &row, &owner, true
}

// adminPlatformKeyUpdate renames, re-scopes or re-dates another user's key. It
// cannot enable, disable or rotate: those stay with the owner (disable is its
// own endpoint because it is a security action an owner may take on anyone).
func (a *App) adminPlatformKeyUpdate(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	rowPtr, owner, ok := a.adminPlatformKeyForTarget(c, id)
	if !ok {
		return
	}
	row := *rowPtr
	var in struct {
		Name      *string      `json:"name"`
		Scopes    *[]string    `json:"scopes"`
		ExpiresAt nullableTime `json:"expires_at"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}

	var beforeScopes []string
	database.DecodeJSON(row.Scopes, &beforeScopes)
	beforeExpires := row.ExpiresAt

	// Write only the columns this request actually changes. A full Save(&row)
	// would rewrite `enabled` and `disabled_reason` from the pre-transaction
	// read, so an update racing a disable could silently re-enable someone
	// else's key (or roll back a staff-loss disable). Targeted column updates
	// leave every untouched field — including the enable state — alone.
	updates := map[string]any{}
	detail := map[string]any{"target_user_id": owner.ID}
	if in.Name != nil {
		name := strings.TrimSpace(*in.Name)
		if name == "" {
			a.fail(c, http.StatusUnprocessableEntity, "name cannot be empty.")
			return
		}
		updates["name"] = name
		detail["name"] = name
	}
	if in.Scopes != nil {
		// Cap by the target's current role, never the operator's. Stale entries
		// the role can no longer hold are cleaned; a genuinely new over-broad
		// entry is still refused.
		scopes, dropped, msg := normaliseAdminScopes(*in.Scopes, owner.Role, beforeScopes)
		if msg != "" {
			a.fail(c, http.StatusUnprocessableEntity, msg)
			return
		}
		if len(scopes) == 0 {
			a.fail(c, http.StatusUnprocessableEntity, "at least one scope is required.")
			return
		}
		updates["scopes"] = database.JSONOf(scopes)
		detail["scopes_before"] = beforeScopes
		detail["scopes_after"] = scopes
		if len(dropped) > 0 {
			detail["scopes_dropped"] = dropped
		}
	}
	if in.ExpiresAt.Set {
		updates["expires_at"] = in.ExpiresAt.Value
		detail["expires_at_before"] = beforeExpires
		detail["expires_at_after"] = in.ExpiresAt.Value
	}
	if len(updates) > 0 {
		if err := a.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", row.ID).
			Updates(updates).Error; err != nil {
			a.internal(c, err)
			return
		}
	}
	// Reload so the response reflects the committed row, not the stale read.
	if err := a.GDB.First(&row, row.ID).Error; err != nil {
		a.internal(c, err)
		return
	}

	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.admin_update", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeAdmin, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: detail, IP: strPtr(clientIP(c)),
	})
	c.JSON(http.StatusOK, toPlatformKeyView(&row, owner.Role))
}

// adminPlatformKeyDisable turns a key off (never on). Disabling is a security
// action an owner may take on anyone's key; re-enabling would restore someone
// else's automation access, so it is not offered here.
//
// The write is unconditional (WHERE id = ? AND enabled = true) rather than a
// full Save: a Save would copy a stale `enabled` snapshot back and could
// reintroduce the very access the operator meant to cut off.
func (a *App) adminPlatformKeyDisable(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	rowPtr, owner, ok := a.adminPlatformKeyForTarget(c, id)
	if !ok {
		return
	}
	row := *rowPtr
	if row.Enabled {
		res := a.GDB.Model(&database.PlatformAPIKey{}).
			Where("id = ? AND enabled = ?", row.ID, true).
			Updates(map[string]any{"enabled": false})
		if res.Error != nil {
			a.internal(c, res.Error)
			return
		}
	}
	if err := a.GDB.First(&row, row.ID).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.admin_disable", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeAdmin, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: map[string]any{"target_user_id": owner.ID, "name": row.Name}, IP: strPtr(clientIP(c)),
	})
	c.JSON(http.StatusOK, toPlatformKeyView(&row, owner.Role))
}

// adminPlatformKeyDelete removes another user's key.
func (a *App) adminPlatformKeyDelete(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	rowPtr, owner, ok := a.adminPlatformKeyForTarget(c, id)
	if !ok {
		return
	}
	row := *rowPtr
	if err := a.GDB.Delete(&database.PlatformAPIKey{}, row.ID).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, actor := uv.User.Sub, servicesName(uv)
	tid := strconv.Itoa(row.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "platform_key.admin_delete", ActorSub: &sub, ActorName: actor,
		Scope: core.AuditScopeAdmin, TargetType: strPtr("platform_api_key"), TargetID: &tid,
		Detail: map[string]any{"target_user_id": owner.ID, "name": row.Name}, IP: strPtr(clientIP(c)),
	})
	c.Status(http.StatusNoContent)
}

// RegisterAdminPlatformKeyRoutes wires /api/admin/api-keys. Every route is
// owner-only: a plain admin's direct request is refused by RequireOwner before
// the handler runs.
func RegisterAdminPlatformKeyRoutes(g *gin.RouterGroup, a *App) {
	k := g.Group("/api-keys", core.RequireOwner())
	k.GET("", a.adminPlatformKeysList)
	k.PATCH("/:id", a.adminPlatformKeyUpdate)
	k.POST("/:id/disable", a.adminPlatformKeyDisable)
	k.DELETE("/:id", a.adminPlatformKeyDelete)
}
