package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

type chatTool struct {
	action, description, param string
	// params carries the argument list of a platform action (the same spec the
	// Platform API bridge exposes); nil for the built-in self helpers.
	params  []paramSpec
	summary bool
	high    bool
	// platform marks a tool that is executed through the platform API bridge
	// against the user's current role, not through one of the self queries.
	platform bool
}

var chatCatalog = []chatTool{
	{action: "self.usage", description: "My total requests and token usage", summary: true},
	{action: "self.models", description: "My available model IDs", summary: true},
	{action: "self.tokens", description: "My token IDs and status", summary: true},
	{action: "self.requests", description: "My recent request metadata", summary: true},
	{action: "self.conversations", description: "List my recent conversation IDs and titles"},
	{action: "self.history", description: "Read the latest messages from another conversation I own", param: "conversation_id", high: true},
	{action: "self.token-disable", description: "Disable one of my active tokens", param: "token_id", high: true},
}

var errChatTool = errors.New("chat tool unavailable or approval invalid")
var remoteChatName = regexp.MustCompile(`^mcp_[A-Za-z0-9_-]{1,60}$`)

// chatPlatformActionTools returns the chat-facing description of every platform
// action (model/provider/node/log/...), from the same declaration table the
// Platform API and its MCP server expose. Keeping one table means the chat AI
// can do whatever its user's role is allowed to do, under the same approval
// flow, instead of the ten built-in helpers only.
func (a *App) chatPlatformActionTools() []chatTool {
	var out []chatTool
	seen := map[string]bool{}
	for _, t := range a.platformTools() {
		if t.ProviderScoped {
			// Provider key actions need a provider slug and have their own
			// per-provider scope; they stay on the Platform API.
			continue
		}
		if seen[t.Action] {
			continue
		}
		seen[t.Action] = true
		desc := toolDescription(t)
		act, _ := core.ActionByName(t.Action)
		if act.Summary != "" && len(t.Params) == 0 {
			desc = act.Summary
		}
		out = append(out, chatTool{
			action: t.Action, description: desc, params: t.Params,
			high: act.OwnerOnly, platform: true,
		})
	}
	return out
}

var platformChatSpecs = func() []chatTool {
	return (&App{}).chatPlatformActionTools()
}()

// allChatTools is the full catalogue: the built-in self helpers plus every
// platform action. Used by lookup/parsing (which has no *App receiver).
func allChatTools() []chatTool {
	out := make([]chatTool, 0, len(chatCatalog)+len(platformChatSpecs))
	seen := map[string]bool{}
	for _, t := range chatCatalog {
		seen[t.action] = true
		out = append(out, t)
	}
	for _, t := range platformChatSpecs {
		if seen[t.action] {
			continue
		}
		seen[t.action] = true
		out = append(out, t)
	}
	return out
}

func (tool chatTool) name() string {
	return "platform_" + strings.NewReplacer(".", "_", "-", "_").Replace(tool.action)
}
func (tool chatTool) allowed(role string) bool {
	if strings.HasPrefix(tool.action, "self.") || remoteChatName.MatchString(tool.action) {
		return true
	}
	return core.AllowsAction(core.EffectiveScopes([]string{tool.action}, role), role, tool.action)
}

func lookupChatTool(name string) (chatTool, error) {
	if remoteChatName.MatchString(name) {
		return chatTool{action: name, description: "Send these arguments to the remote MCP tool", high: true}, nil
	}
	for _, tool := range allChatTools() {
		if name == tool.name() || name == tool.action {
			return tool, nil
		}
	}
	return chatTool{}, errChatTool
}

func (a *App) chatPlatformTools(userID int) []map[string]any {
	var user database.User
	if err := a.GDB.Select("role").Where("id = ? AND enabled = ?", userID, true).Take(&user).Error; err != nil {
		return nil
	}
	all := append([]chatTool{}, chatCatalog...)
	all = append(all, a.chatPlatformActionTools()...)
	seen := map[string]bool{}
	tools := make([]map[string]any, 0, len(all))
	for _, tool := range all {
		if seen[tool.action] {
			continue
		}
		seen[tool.action] = true
		if !tool.allowed(user.Role) {
			continue
		}
		props := gin.H{}
		required := []string{}
		if tool.param != "" {
			props[tool.param] = gin.H{"type": "integer", "minimum": 1}
			required = append(required, tool.param)
		}
		for _, p := range tool.params {
			props[p.Name] = paramSchema(p)
			if p.InPath {
				required = append(required, p.Name)
			}
		}
		if !tool.summary {
			props["reason"] = gin.H{"type": "string", "description": "Why this action is needed for the user's request", "maxLength": 256}
		}
		schema := gin.H{"type": "object", "properties": props, "required": required, "additionalProperties": false}
		tools = append(tools, gin.H{"type": "function", "function": gin.H{"name": tool.name(), "description": tool.description, "parameters": schema}})
	}
	return tools
}

// paramSchema turns a platform tool argument spec into a JSON-schema fragment.
func paramSchema(p paramSpec) gin.H {
	t := p.Type
	switch t {
	case "integer", "number", "boolean", "string", "array", "object":
	default:
		t = "string"
	}
	schema := gin.H{"type": t}
	if p.Desc != "" {
		schema["description"] = p.Desc
	}
	return schema
}

type chatInvocation struct {
	tool                   chatTool
	args, reason, resource string
	target                 int
	// platformArgs is the decoded argument object for a platform action,
	// passed to the Platform API bridge.
	platformArgs map[string]any
}

func parseChatInvocation(name, raw string) (chatInvocation, error) {
	tool, err := lookupChatTool(name)
	if err != nil || len(raw) > 16384 || !utf8.ValidString(raw) || !json.Valid([]byte(raw)) {
		return chatInvocation{}, errChatTool
	}
	var params map[string]any
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&params); err != nil || params == nil {
		return chatInvocation{}, errChatTool
	}
	call := chatInvocation{tool: tool, reason: tool.description, resource: tool.action}
	encoded, err := json.Marshal(params)
	if err != nil {
		return chatInvocation{}, err
	}
	call.args = string(encoded)
	if remoteChatName.MatchString(name) {
		return call, nil
	}
	if reason, ok := params["reason"].(string); ok && !tool.summary && len([]rune(reason)) <= 256 && strings.TrimSpace(reason) != "" {
		call.reason = reason
		delete(params, "reason")
	}
	if tool.param != "" {
		number, ok := params[tool.param].(json.Number)
		if !ok {
			return chatInvocation{}, errChatTool
		}
		call.target, err = strconv.Atoi(number.String())
		if err != nil || call.target <= 0 {
			return chatInvocation{}, errChatTool
		}
		call.resource = fmt.Sprintf("%s:%d", tool.param, call.target)
		delete(params, tool.param)
	}
	if tool.platform {
		// Platform actions take a free-form argument object (model ids, slugs,
		// arrays, nested objects); the handler validates them exactly as the
		// Platform API would.
		call.platformArgs = params
	} else if len(params) != 0 {
		return chatInvocation{}, errChatTool
	}
	return call, nil
}

func (call chatInvocation) check(db *gorm.DB, user database.User, conversationID int) error {
	if !user.Enabled || !call.tool.allowed(user.Role) {
		return errChatTool
	}
	if remoteChatName.MatchString(call.tool.action) {
		var conv database.ChatConversation
		if err := db.Select("persona_revision_id").Where("id = ? AND user_id = ? AND archived_at IS NULL", conversationID, user.ID).Take(&conv).Error; err != nil || conv.PersonaRevisionID == nil {
			return errChatTool
		}
		var persona database.ChatPersonaRevision
		if err := db.Where("id = ? AND user_id = ?", *conv.PersonaRevisionID, user.ID).Take(&persona).Error; err != nil {
			return errChatTool
		}
		for _, id := range persona.MCPIDs {
			service, err := allowedChatMCP(db, user.ID, id)
			if err == nil && strings.HasPrefix(call.tool.action, chatMCPPrefix(service)) {
				return nil
			}
		}
		return errChatTool
	}
	switch call.tool.action {
	case "self.token-disable":
		return db.Select("id").Where("id = ? AND user_id = ? AND enabled = ? AND deleted = ?", call.target, user.ID, true, false).Take(&database.VoidToken{}).Error
	case "self.history":
		if call.target == conversationID {
			return errChatTool
		}
		return db.Select("id").Where("id = ? AND user_id = ?", call.target, user.ID).Take(&database.ChatConversation{}).Error
	}
	return nil
}

// platformCall runs a platform action through the Platform API bridge with the
// chat user's live role. The bridge supplies the same validation, audit rows
// and response shape as the REST/MCP surface, so the three cannot diverge.
func (a *App) platformCall(db *gorm.DB, user database.User, call chatInvocation) (string, error) {
	tool, ok := a.platformToolByAction(call.tool.action)
	if !ok || tool.ProviderScoped {
		return "", errChatTool
	}
	view, err := core.BuildUserView(db, &user)
	if err != nil {
		return "", errChatTool
	}
	b := &bridge{user: view, alias: map[string]string{}}
	b.withPath(tool.ParamAlias)
	in := map[string]any{}
	for k, v := range call.platformArgs {
		in[k] = v
	}
	res := b.call(tool.Method, tool.Path, in, tool.Handler)
	if !res.ok() {
		return "", fmt.Errorf("%w: %s", errChatTool, res.Err)
	}
	if len(res.Body) == 0 {
		return "ok", nil
	}
	return string(res.Body), nil
}

func (call chatInvocation) localWithApp(a *App, db *gorm.DB, user database.User) (string, error) {
	if call.tool.platform {
		return a.platformCall(db, user, call)
	}
	var result any
	var err error
	switch call.tool.action {
	case "self.usage":
		var usage struct {
			Requests int64 `json:"requests"`
			Tokens   int64 `json:"tokens"`
		}
		err = db.Model(&database.RequestLog{}).Where("user_sub = ? AND "+services.InternalLevelExclude, user.Sub).Select("COUNT(*) AS requests, COALESCE(SUM(total_tokens),0) AS tokens").Scan(&usage).Error
		result = usage
	case "self.models":
		view, loadErr := core.BuildUserView(db, &user)
		if loadErr != nil {
			return "", loadErr
		}
		models, loadErr := (&App{GDB: db}).advertisedModels(nil, view)
		if loadErr != nil {
			return "", loadErr
		}
		ids := []string{}
		for _, model := range models[:min(len(models), 100)] {
			if id, ok := model["id"].(string); ok {
				ids = append(ids, id)
			}
		}
		result = ids
	case "self.token-disable":
		res := db.Model(&database.VoidToken{}).Where("id = ? AND user_id = ? AND enabled = ? AND deleted = ?", call.target, user.ID, true, false).Update("enabled", false)
		if res.Error != nil || res.RowsAffected != 1 {
			return "", errChatTool
		}
		result = gin.H{"disabled": call.target}
	default:
		var query *gorm.DB
		switch call.tool.action {
		case "self.tokens":
			query = db.Model(&database.VoidToken{}).Select("id, enabled, auto_disabled, expires_at").Where("user_id = ? AND deleted = ?", user.ID, false)
		case "self.requests":
			query = db.Model(&database.RequestLog{}).Select("id, ts, model, status_code, success, total_tokens").Where("user_sub = ? AND "+services.InternalLevelExclude, user.Sub)
		case "self.conversations":
			query = db.Model(&database.ChatConversation{}).Select("id, title, archived_at").Where("user_id = ?", user.ID).Order("last_activity_at DESC")
		case "self.history":
			query = db.Model(&database.ChatMessage{}).Select("id, role, substr(content,1,1000) AS content").Where("conversation_id = ? AND role IN ?", call.target, []string{"user", "assistant"}).Order("seq DESC")
		default:
			return "", errChatTool
		}
		rows := []map[string]any{}
		err = query.Order("id DESC").Limit(20).Find(&rows).Error
		result = rows
	}
	if err != nil {
		return "", err
	}
	encoded, err := json.Marshal(result)
	return string(encoded), err
}
