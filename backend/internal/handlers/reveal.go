package handlers

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

// revealKeySearch lets an owner search where a given secret appears: as an
// upstream provider key (decryptable) or a Void-Token (hash-only; matched by
// exact value or a prefix pattern like "vs-abc…" / "vs-abc*").
func (a *App) revealKeySearch(c *gin.Context) {
	var in struct {
		Key   string `json:"key"`
		Scope string `json:"scope"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	raw := strings.TrimSpace(in.Key)
	scope := strings.ToLower(strings.TrimSpace(in.Scope))
	if raw == "" {
		a.fail(c, http.StatusBadRequest, "Key is required.")
		return
	}
	if scope != "provider" && scope != "token" && scope != "platform" && scope != "all" {
		a.fail(c, http.StatusBadRequest, "Invalid reveal scope.")
		return
	}

	providerMatches := []gin.H{}
	tokenMatches := []gin.H{}
	platformMatches := []gin.H{}

	if scope == "provider" || scope == "all" {
		var keys []database.ApiKey
		a.GDB.Order("provider_id, sort_order, id").Find(&keys)
		var providers []database.Provider
		a.GDB.Find(&providers)
		pname := map[int]string{}
		for _, p := range providers {
			pname[p.ID] = p.Name
		}
		pos := map[int]int{}
		for i := range keys {
			k := &keys[i]
			pos[k.ProviderID]++
			plain, err := cryptoutil.DecryptSecret(k.KeyCiphertext, a.Cfg.Server.SecretKey)
			if err != nil {
				continue
			}
			if strings.Contains(plain, raw) {
				providerMatches = append(providerMatches, gin.H{
					"provider_id": k.ProviderID, "provider_name": pname[k.ProviderID],
					"key_id": k.ID, "position": pos[k.ProviderID], "preview": k.KeyPreview,
					"comment": k.Note, "pool": k.Pool, "added_by_name": k.AddedByName,
				})
			}
		}
	}

	if scope == "token" || scope == "all" {
		digest := core.HashToken(raw)
		var tokens []database.VoidToken
		a.GDB.Where("token_hash = ?", digest).Order("id").Find(&tokens)
		if len(tokens) == 0 {
			// Prefix pattern: split on a trailing marker and match token_prefix.
			if prefix := revealPrefix(raw); prefix != "" {
				pattern := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(prefix) + "%"
				a.GDB.Where("token_prefix LIKE ? ESCAPE '!'", pattern).Order("id").Find(&tokens)
			}
		}
		for i := range tokens {
			t := &tokens[i]
			var owner database.User
			a.GDB.First(&owner, t.UserID)
			tokenMatches = append(tokenMatches, gin.H{
				"token_id": t.ID, "name": t.Name, "owner_id": owner.ID,
				"owner_name": owner.Username, "owner_nickname": owner.Name,
				"total_requests": t.TotalRequests, "total_tokens": t.TotalTokens,
				"enabled": t.Enabled, "created_at": t.CreatedAt, "deleted": t.Deleted,
			})
		}
	}

	if scope == "platform" || scope == "all" {
		var keys []database.PlatformAPIKey
		query := a.GDB.Select("id", "user_id", "name", "enabled", "expires_at").
			Preload("User", a.GDB.Select("id", "username", "name"))
		if prefix := revealPrefix(raw); prefix != "" {
			pattern := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(prefix) + "%"
			query = query.Where("key_prefix LIKE ? ESCAPE '!'", pattern)
		} else if strings.Contains(raw, "…") {
			query = query.Where("key_prefix = ?", raw)
		} else {
			query = query.Where("key_hash = ?", core.HashToken(raw))
		}
		if err := query.Order("id").Find(&keys).Error; err != nil {
			a.internal(c, err)
			return
		}
		for _, key := range keys {
			owner := key.User
			if owner == nil {
				owner = &database.User{}
			}
			platformMatches = append(platformMatches, gin.H{
				"key_id": key.ID, "name": key.Name, "owner_id": key.UserID,
				"owner_name": owner.Username, "owner_nickname": owner.Name,
				"enabled": key.Enabled, "expires_at": key.ExpiresAt,
			})
		}
	}

	// A search reveal exposes which providers or tokens hold a secret, so it is
	// recorded even though the secret itself is only partially echoed.
	uv := core.GetUser(c)
	if uv != nil && uv.User != nil {
		sub := uv.User.Sub
		_ = a.audit(c, core.AuditInput{
			Action: "key.search_reveal", ActorSub: &sub, ActorName: servicesName(uv),
			Scope: core.AuditScopeAdmin, TargetType: strPtr("key"),
			Detail: map[string]any{
				"scope": scope, "provider_matches": len(providerMatches),
				"token_matches":    len(tokenMatches),
				"platform_matches": len(platformMatches),
			},
			IP: strPtr(clientIP(c)),
		})
	}

	c.JSON(http.StatusOK, gin.H{
		"provider_matches": providerMatches, "token_matches": tokenMatches,
		"platform_matches": platformMatches,
	})
}

// revealPrefix extracts an explicit prefix from a reveal pattern like "vs-abc…",
// "vs-abc..." or "vs-abc*" (suffix-only patterns are unsupported for tokens).
func revealPrefix(raw string) string {
	for _, marker := range []string{"…", "...", "*"} {
		if prefix, ok := strings.CutSuffix(raw, marker); ok && prefix != "" {
			return prefix
		}
	}
	return ""
}

// RegisterRevealRoutes wires the owner-only key reveal search.
func RegisterRevealRoutes(admin *gin.RouterGroup, a *App) {
	admin.POST("/reveal/key", core.RequireOwner(), a.revealKeySearch)
}
