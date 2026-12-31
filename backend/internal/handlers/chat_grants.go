package handlers

import (
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func (a *App) registerChatTools(chat *gin.RouterGroup) {
	chat.GET("/conversations/:id/grants", a.chatGrants)
	chat.PUT("/conversations/:id/grants", a.chatGrants)
	chat.POST("/approvals/:id/decision", a.chatDecision)
}

func (a *App) chatToolResponse(c *gin.Context, err error, result gin.H) {
	switch {
	case err == nil:
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, result)
	case errors.Is(err, gorm.ErrRecordNotFound):
		a.fail(c, http.StatusNotFound, "Chat resource not found.")
	case errors.Is(err, errChatTool):
		a.fail(c, http.StatusConflict, "Permission or approval no longer available.")
	default:
		a.internal(c, err)
	}
}

func (a *App) chatGrants(c *gin.Context) {
	userID := core.GetUser(c).User.ID
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id < 1 {
		a.fail(c, 404, "Conversation not found.")
		return
	}
	write := c.Request.Method == http.MethodPut
	var input struct {
		Scopes []string `json:"scopes"`
	}
	if write {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
		if c.ShouldBindJSON(&input) != nil || input.Scopes == nil || len(input.Scopes) > len(allChatTools()) {
			a.fail(c, 422, "Invalid scopes.")
			return
		}
	}
	available, granted, pending := []string{}, []string{}, []gin.H{}
	err = a.GDB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		actor, err := chatToolActor(tx, userID, id, write)
		if err != nil {
			return err
		}
		for _, tool := range allChatTools() {
			if !tool.summary && tool.allowed(actor.Role) {
				available = append(available, tool.action)
			}
		}
		if write {
			for _, scope := range input.Scopes {
				if !slices.Contains(available, scope) {
					return errChatTool
				}
			}
			if err := invalidateChatApprovals(tx, id); err != nil {
				return err
			}
			if err := tx.Where("conversation_id = ? AND user_id = ?", id, userID).Delete(&database.ChatGrant{}).Error; err != nil {
				return err
			}
			slices.Sort(input.Scopes)
			input.Scopes = slices.Compact(input.Scopes)
			for _, scope := range input.Scopes {
				if err := tx.Create(&database.ChatGrant{UserID: userID, ConversationID: id, Scope: scope}).Error; err != nil {
					return err
				}
			}
			if err := core.RecordAudit(tx, core.AuditInput{ActorSub: &actor.Sub, ActorName: actor.Username, Scope: core.AuditScopeSelf, Action: "chat.grants.replace", Via: "chat", TargetType: strPtr("chat_conversation"), TargetID: strPtr(strconv.Itoa(id)), Detail: gin.H{"scopes": input.Scopes, "conversation_id": id, "user_id": userID}}); err != nil {
				return err
			}
		}
		if err := tx.Model(&database.ChatGrant{}).Where("conversation_id = ? AND user_id = ? AND scope IN ?", id, userID, available).Order("scope").Pluck("scope", &granted).Error; err != nil {
			return err
		}
		var requests []database.ChatApproval
		runs := tx.Model(&database.ChatRun{}).Select("id").Where("conversation_id = ? AND user_id = ? AND state = ? AND lease_until > ?", id, userID, "running", time.Now().UTC())
		if err := tx.Where("conversation_id = ? AND user_id = ? AND state = ? AND expires_at > ? AND run_id IN (?)", id, userID, "pending", time.Now().UTC(), runs).Order("id").Limit(20).Find(&requests).Error; err != nil {
			return err
		}
		for _, request := range requests {
			call, err := a.openChatApproval(request)
			if err != nil || call.check(tx, actor, id) != nil {
				continue
			}
			pending = append(pending, gin.H{"id": request.ID, "action": request.Action, "resource": request.Resource, "reason": call.reason, "arguments": call.args, "expires_at": request.ExpiresAt, "high_impact": call.tool.high})
		}
		return nil
	})
	a.chatToolResponse(c, err, gin.H{"available": available, "granted": granted, "pending": pending})
}

func (a *App) chatDecision(c *gin.Context) {
	userID := core.GetUser(c).User.ID
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id < 1 {
		a.fail(c, 404, "Approval not found.")
		return
	}
	var input struct {
		Decision string `json:"decision"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
	if c.ShouldBindJSON(&input) != nil || !slices.Contains([]string{"once", "grant", "deny"}, input.Decision) {
		a.fail(c, 422, "Invalid decision.")
		return
	}
	err = a.GDB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var request database.ChatApproval
		if err := tx.Where("id = ? AND user_id = ?", id, userID).Take(&request).Error; err != nil {
			return err
		}
		actor, err := chatToolActor(tx, userID, request.ConversationID, true)
		if err != nil {
			return err
		}
		run, err := chatToolRun(tx, request)
		if err != nil {
			return errChatTool
		}
		if request.State != "pending" || !request.ExpiresAt.After(time.Now()) {
			return errChatTool
		}
		state := "denied"
		if input.Decision != "deny" {
			call, err := a.openChatApproval(request)
			if err != nil || call.check(tx, actor, run.ConversationID) != nil {
				return errChatTool
			}
			if input.Decision == "grant" {
				if call.tool.high {
					return errChatTool
				}
				grant := database.ChatGrant{UserID: userID, ConversationID: run.ConversationID, Scope: request.Action}
				if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&grant).Error; err != nil {
					return err
				}
			}
			state = "approved"
		}
		request.Basis = input.Decision
		res := tx.Model(&request).Where("state = ? AND expires_at > ? AND consumed_at IS NULL", "pending", time.Now().UTC()).Updates(map[string]any{"state": state, "basis": input.Decision, "ciphertext": ""})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return errChatTool
		}
		return auditChatTool(tx, actor, run, request, state)
	})
	a.chatToolResponse(c, err, gin.H{"decision": input.Decision})
}
