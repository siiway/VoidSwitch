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
	summary, high              bool
}

var chatCatalog = []chatTool{
	{action: "self.usage", description: "My total requests and token usage", summary: true},
	{action: "self.models", description: "My available model IDs", summary: true},
	{action: "self.tokens", description: "My token IDs and status", summary: true},
	{action: "self.requests", description: "My recent request metadata", summary: true},
	{action: "self.conversations", description: "List my recent conversation IDs and titles"},
	{action: "self.history", description: "Read the latest messages from another conversation I own", param: "conversation_id", high: true},
	{action: "self.token-disable", description: "Disable one of my active tokens", param: "token_id", high: true},
	{action: "category.list", description: "List model categories"},
	{action: "provider.list", description: "List provider names, types and availability"},
	{action: "role-group.list", description: "List role group names and IDs"},
}

var errChatTool = errors.New("chat tool unavailable or approval invalid")
var remoteChatName = regexp.MustCompile(`^mcp_[A-Za-z0-9_-]{1,60}$`)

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
	for _, tool := range chatCatalog {
		if name == tool.name() || name == tool.action {
			return tool, nil
		}
	}
	if remoteChatName.MatchString(name) {
		return chatTool{action: name, description: "Send these arguments to the remote MCP tool", high: true}, nil
	}
	return chatTool{}, errChatTool
}

func (a *App) chatPlatformTools(userID int) []map[string]any {
	var user database.User
	if err := a.GDB.Select("role").Where("id = ? AND enabled = ?", userID, true).Take(&user).Error; err != nil {
		return nil
	}
	tools := make([]map[string]any, 0, len(chatCatalog))
	for _, tool := range chatCatalog {
		if !tool.allowed(user.Role) {
			continue
		}
		props := gin.H{}
		required := []string{}
		if tool.param != "" {
			props[tool.param] = gin.H{"type": "integer", "minimum": 1}
			required = append(required, tool.param)
		}
		if !tool.summary {
			props["reason"] = gin.H{"type": "string", "description": "Why this action is needed for the user's request", "maxLength": 256}
		}
		schema := gin.H{"type": "object", "properties": props, "required": required, "additionalProperties": false}
		tools = append(tools, gin.H{"type": "function", "function": gin.H{"name": tool.name(), "description": tool.description, "parameters": schema}})
	}
	return tools
}

type chatInvocation struct {
	tool                   chatTool
	args, reason, resource string
	target                 int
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
	encoded, err := json.Marshal(params)
	if err != nil {
		return chatInvocation{}, err
	}
	call := chatInvocation{tool: tool, args: string(encoded), reason: tool.description, resource: tool.action}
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
	if len(params) != 0 {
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

func (call chatInvocation) local(db *gorm.DB, user database.User) (string, error) {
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
		case "provider.list":
			query = db.Model(&database.Provider{}).Select("id,name,type,enabled")
		case "category.list":
			query = db.Model(&database.ModelCategory{}).Select("id,name,slug")
		case "role-group.list":
			query = db.Model(&database.RoleGroup{}).Select("id,name")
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
