package handlers

import (
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// authConfig is the public /api/auth/config payload the frontend reads at boot.
//
// Besides identity it carries the non-secret settings the member-facing shell
// needs. They belong here rather than in the staff-only settings endpoint: the
// Logs pagination, the hidden Proxies tab and the OpenCode install snippet are
// all rendered for ordinary members, and without these keys the values they
// configure never reach the client.
func (a *App) authConfig(c *gin.Context) {
	configured := a.Cfg.Prism.ClientID != "" && a.Cfg.Prism.ClientSecret != ""
	base := strings.TrimRight(a.Cfg.Server.BaseURL, "/")
	loginURL := ""
	if base != "" {
		loginURL = base + "/api/auth/login?redirect=1"
	}
	c.JSON(http.StatusOK, gin.H{
		"configured":             configured,
		"dev_mode":               a.Cfg.DevAuthBypassActive() || a.Cfg.Server.DevMode,
		"issuer":                 a.Cfg.Prism.Issuer,
		"login_url":              loginURL,
		"version":                Version,
		"commit":                 CommitID(),
		"opencode_default_model": services.GetString("opencode_default_model", "claude-opus-4-8"),
		"opencode_small_model":   services.GetString("opencode_small_model", ""),
		"logs_page_size":         services.GetInt("logs_page_size", 50),
		"model_health_recent_request_count": services.GetInt(
			"model_health_recent_request_count", 50,
		),
		"proxy_switching_enabled":  services.GetBool("proxy_switching_enabled", true),
		"accent_color":             services.GetString("accent_color", ""),
		"docs_url":                 services.GetString("docs_url", defaultDocsURL),
		"models_card_min_width":    services.GetInt("models_card_min_width", 280),
		"models_card_max_width":    services.GetInt("models_card_max_width", 0),
		"announcements_home_count": services.GetInt("announcements_home_count", 3),
		"chat_preset_questions":    services.GetSetting("chat_preset_questions"),
	})
}

// authMe returns the current user (or 401 when unauthenticated).
func (a *App) authMe(c *gin.Context) {
	uv := core.GetUser(c)
	if uv == nil {
		a.fail(c, http.StatusUnauthorized, "Not authenticated.")
		return
	}
	view := services.BuildUserView(uv.User)
	view.RoleGroupNames = a.groupNames(uv.GroupIDs)
	if len(uv.AdminGroupIDs) > 0 {
		view.ManagedGroupIDs = uv.AdminGroupIDs
		view.ManagedGroupNames = a.groupNames(uv.AdminGroupIDs)
	}
	c.JSON(http.StatusOK, view)
}

// devLogin mints an owner session for the deterministic dev identity. It is only
// reachable when the dev-only bypass is active.
func (a *App) devLogin(c *gin.Context) {
	if !a.Cfg.DevAuthBypassActive() {
		a.fail(c, http.StatusNotFound, "Not found.")
		return
	}
	var user database.User
	if err := a.GDB.Where("sub = ?", "dev-mode-user").First(&user).Error; err != nil {
		// Ensure the bypass created the identity (middleware may not have run).
		if _, verr := core.EnsureDevUser(a.GDB); verr != nil {
			a.internal(c, verr)
			return
		}
		if err := a.GDB.Where("sub = ?", "dev-mode-user").First(&user).Error; err != nil {
			a.internal(c, err)
			return
		}
	}
	now := time.Now().UTC()
	_ = a.GDB.Model(&user).Update("last_login_at", now).Error
	token, expires, err := core.MintSession(a.Cfg, &user, a.Cfg.Server.SessionTTLMinutes)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.SetCookie("vs_session", token, expires, "/", "", false, true)
	c.JSON(http.StatusOK, gin.H{
		"access_token": token,
		"token_type":   "bearer",
		"expires_in":   expires,
		"user":         services.BuildUserView(&user),
	})
}

// logout clears the session cookie (stateless JWT, so nothing server-side).
func (a *App) logout(c *gin.Context) {
	c.SetCookie("vs_session", "", -1, "/", "", false, true)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// tokenLogin signs in with a long-lived login token (vsl-…).
func (a *App) tokenLogin(c *gin.Context) {
	var in struct {
		Token string `json:"token"`
	}
	if err := c.ShouldBindJSON(&in); err != nil || strings.TrimSpace(in.Token) == "" {
		a.fail(c, http.StatusUnauthorized, "Invalid login token.")
		return
	}
	hash := core.HashToken(strings.TrimSpace(in.Token))
	var user database.User
	if err := a.GDB.Where("login_token_hash = ?", hash).First(&user).Error; err != nil {
		a.fail(c, http.StatusUnauthorized, "Invalid login token.")
		return
	}
	if !user.Enabled || !core.IsStaff(user.Role) {
		a.fail(c, http.StatusUnauthorized, "Invalid login token.")
		return
	}
	now := time.Now().UTC()
	a.GDB.Model(&user).Update("last_login_at", now)
	a.issueSession(c, &user)
}

// issueSession mints a session JWT, sets the cookie, and returns SessionOut.
func (a *App) issueSession(c *gin.Context, user *database.User) {
	token, expires, err := core.MintSession(a.Cfg, user, a.Cfg.Server.SessionTTLMinutes)
	if err != nil {
		a.internal(c, err)
		return
	}
	c.SetCookie("vs_session", token, expires, "/", "", false, true)
	c.JSON(http.StatusOK, gin.H{
		"access_token": token,
		"token_type":   "bearer",
		"expires_in":   expires,
		"user":         services.BuildUserView(user),
	})
}

// login starts the Prism OAuth flow (or returns the authorize URL + state).
//
// `redirect` is the in-app path to return to afterwards, e.g.
// `?redirect=/logs%3Ftab%3Daudit`. The bare `1` of older frontends means the
// dashboard. Only a path inside this app is accepted: the value is echoed
// back to the browser after the round trip, so it must not name another site.
func (a *App) login(c *gin.Context) {
	if a.Cfg.Prism.ClientID == "" {
		a.fail(c, http.StatusNotImplemented, "OAuth is not configured.")
		return
	}
	afterLogin := safeAfterLogin(c.Query("redirect"))
	authorizeURL, state, err := services.BuildAuthorizeURL(a.Cfg, afterLogin)
	if err != nil {
		a.internal(c, err)
		return
	}
	if c.Query("redirect") != "" {
		c.Redirect(http.StatusFound, authorizeURL)
		return
	}
	c.JSON(http.StatusOK, gin.H{"authorize_url": authorizeURL, "state": state})
}

// safeAfterLogin keeps a redirect target only if it is a path inside the app:
// it starts with a single `/`, and carries no scheme, backslash or control
// character that a browser might read as another origin.
func safeAfterLogin(target string) string {
	if target == "" || target == "1" || target == "true" || len(target) > 512 {
		return ""
	}
	if !strings.HasPrefix(target, "/") || strings.HasPrefix(target, "//") {
		return ""
	}
	if strings.ContainsAny(target, "\\\r\n") {
		return ""
	}
	return target
}

// callback completes the Prism OAuth flow and redirects to the SPA. The
// session token goes in the URL fragment, never the query, so it doesn't
// reach a server log or a referrer; `redirect` — the page the login started
// from, read back from the signed state — goes beside it.
func (a *App) callback(c *gin.Context) {
	frontend := strings.TrimRight(a.Cfg.Server.FrontendURL, "/")
	target := frontend + "/login/callback"
	code := c.Query("code")
	state := c.Query("state")
	if errParam := c.Query("error"); errParam != "" || code == "" || state == "" {
		e := errParam
		if e == "" {
			e = "missing_code"
		}
		c.Redirect(http.StatusFound, target+"#"+url.Values{"error": {e}}.Encode())
		return
	}
	ident, afterLogin, err := services.ExchangeCode(c.Request.Context(), a.Cfg, code, state)
	if err != nil {
		slog.Warn("oauth callback failed", "err", err)
		c.Redirect(http.StatusFound, target+"#"+url.Values{"error": {"login_failed"}}.Encode())
		return
	}
	user, err := services.UpsertUser(a.GDB, a.Cfg, ident)
	if err == services.ErrLoginDenied {
		c.Redirect(http.StatusFound, target+"#"+url.Values{"error": {"access_denied"}}.Encode())
		return
	}
	if err != nil {
		slog.Warn("oauth upsert failed", "err", err)
		c.Redirect(http.StatusFound, target+"#"+url.Values{"error": {"login_failed"}}.Encode())
		return
	}
	token, expires, err := core.MintSession(a.Cfg, user, a.Cfg.Server.SessionTTLMinutes)
	if err != nil {
		c.Redirect(http.StatusFound, target+"#"+url.Values{"error": {"login_failed"}}.Encode())
		return
	}
	fragment := url.Values{
		"access_token": {token},
		"expires_in":   {strconv.Itoa(expires)},
	}
	if afterLogin != "" {
		fragment.Set("redirect", afterLogin)
	}
	c.Redirect(http.StatusFound, target+"#"+fragment.Encode())
}

func (a *App) groupNames(ids []int) []string {
	if len(ids) == 0 {
		return nil
	}
	var names []string
	_ = a.GDB.Model(&database.RoleGroup{}).Where("id IN ?", ids).Pluck("name", &names).Error
	return names
}

// RegisterAuthRoutes wires /api/auth/*.
func RegisterAuthRoutes(r *gin.RouterGroup, a *App, sessionMW gin.HandlerFunc) {
	r.GET("/config", a.authConfig)
	r.GET("/me", sessionMW, a.authMe)
	r.POST("/dev-login", a.devLogin)
	r.POST("/logout", a.logout)
	r.POST("/token-login", a.tokenLogin)
	r.GET("/login", a.login)
	r.GET("/callback", a.callback)
}
