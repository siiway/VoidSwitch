package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

var (
	errStorageConflict = errors.New("The conversation changed, is archived, or has an active run.")
	errStorageInput    = errors.New("Invalid conversation parameters.")
	errPolicyOwner     = errors.New("Only an owner may update this chat policy.")
)

func (a *App) registerChatStorage(chat *gin.RouterGroup) {
	chat.GET("/conversations", a.readChatStorage)
	chat.GET("/conversations/:id", a.readChatStorage)
	chat.GET("/conversations/:id/messages", a.readChatStorage)
	chat.POST("/conversations/:id/messages/:messageID/fork", a.chatMessageAction)
	chat.DELETE("/conversations/:id/messages/:messageID", a.chatMessageAction)
	chat.GET("/usage", a.readChatStorage)
	chat.POST("/conversations", a.mutateConversation)
	chat.PATCH("/conversations/:id", a.mutateConversation)
	chat.DELETE("/conversations/:id", a.mutateConversation)
	policies := chat.Group("/policies", core.RequireStaff())
	policies.GET("/:kind/:id", a.chatPolicy)
	policies.PUT("/:kind/:id", a.chatPolicy)
}

func (a *App) storageResponse(c *gin.Context, data any, err error) {
	switch {
	case err == nil:
		c.JSON(http.StatusOK, data)
	case errors.Is(err, gorm.ErrRecordNotFound):
		a.fail(c, http.StatusNotFound, "Not found.")
	case errors.Is(err, errStorageInput):
		a.fail(c, http.StatusUnprocessableEntity, errStorageInput.Error())
	case errors.Is(err, errPolicyOwner):
		a.fail(c, http.StatusForbidden, errPolicyOwner.Error())
	case errors.Is(err, errStorageConflict), errors.Is(err, errChatQuota):
		a.fail(c, http.StatusConflict, err.Error())
	default:
		a.internal(c, err)
	}
}

func (a *App) chatPolicy(c *gin.Context) {
	kind, id := c.Param("kind"), storageID(c.Param("id"))
	col := "user_id"
	var target any = &database.User{}
	if kind == "groups" {
		col = "role_group_id"
		target = &database.RoleGroup{}
	} else if kind != "users" {
		a.storageResponse(c, nil, gorm.ErrRecordNotFound)
		return
	}
	db := a.GDB.WithContext(c.Request.Context())
	var p database.ChatPolicy
	var usage any
	inherited := resolveChatLimits(nil)
	if c.Request.Method == http.MethodPut {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
		var input *database.ChatPolicy
		if c.ShouldBindJSON(&input) != nil || input == nil {
			a.storageResponse(c, nil, errStorageInput)
			return
		}
		p = *input
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		query := tx.Select("id")
		if kind == "users" && c.Request.Method == http.MethodPut {
			query = query.Select("id, role").Clauses(clause.Locking{Strength: "SHARE"})
		} else if kind == "groups" && c.Request.Method == http.MethodPut {
			query = query.Select("id, builtin").Clauses(clause.Locking{Strength: "SHARE"})
		}
		if err := query.Take(target, id).Error; err != nil {
			return err
		}
		if c.Request.Method == http.MethodPut {
			uv := core.GetUser(c)
			if user, ok := target.(*database.User); ok && core.IsOwner(user.Role) && !uv.IsOwner() {
				return errPolicyOwner
			}
			if group, ok := target.(*database.RoleGroup); ok && group.Builtin && !uv.IsOwner() {
				return errPolicyOwner
			}
			if (p.MaxBytes != nil && (*p.MaxBytes < 1 || *p.MaxBytes > chatBytesLimit)) || (p.MaxConversations != nil && (*p.MaxConversations < 1 || *p.MaxConversations > chatCountLimit)) {
				return errStorageInput
			}
			if kind == "users" {
				p.UserID = &id
			} else {
				p.RoleGroupID = &id
			}
			if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: col}}, DoUpdates: clause.AssignmentColumns([]string{"max_conversations", "max_bytes", "auto_cleanup"})}).Create(&p).Error; err != nil {
				return err
			}
			if err := core.RecordAudit(tx, core.AuditInput{Action: "chat.policy.update", Via: "chat", ActorSub: &uv.User.Sub, ActorName: servicesName(uv), Scope: core.AuditScopeAdmin, IP: strPtr(clientIP(c)), TargetType: &kind, TargetID: strPtr(strconv.Itoa(id)), Detail: map[string]any{"policy": p}}); err != nil {
				return err
			}
		} else if err := tx.Where(col+" = ?", id).Limit(1).Find(&p).Error; err != nil {
			return err
		}
		if kind == "groups" {
			usage = resolveChatLimits([]database.ChatPolicy{p})
			return nil
		}
		var groupPolicies []database.ChatPolicy
		groups := tx.Model(&database.RoleGroupMembership{}).Select("role_group_id").Where("user_id = ?", id)
		if err := tx.Where("role_group_id IN (?)", groups).Find(&groupPolicies).Error; err != nil {
			return err
		}
		inherited = resolveChatLimits(groupPolicies)
		var err error
		usage, err = chatReport(tx, id)
		return err
	})
	a.storageResponse(c, gin.H{
		"max_conversations": p.MaxConversations, "max_bytes": p.MaxBytes,
		"auto_cleanup": p.AutoCleanup, "usage": usage, "inherited": inherited,
	}, err)
}

func storageID(raw string) int {
	n, err := strconv.ParseInt(raw, 10, 32)
	if err != nil || n < 1 {
		return 0
	}
	return int(n)
}

func (a *App) readChatStorage(c *gin.Context) {
	uv := core.GetUser(c)
	userID := uv.User.ID
	if raw, ok := c.GetQuery("user_id"); ok {
		userID = storageID(raw)
		if userID == 0 {
			a.storageResponse(c, nil, errStorageInput)
			return
		}
	}
	review := core.ReviewAuditInput{
		ActorSub: &uv.User.Sub, ActorName: servicesName(uv), TargetUserID: userID,
		ConversationID: storageID(c.Param("id")), MessageID: storageID(c.Query("message_id")),
		Source: "conversation", Path: c.FullPath(), Result: "denied", IP: strPtr(clientIP(c)),
	}
	var data any
	var err error
	if userID == uv.User.ID || uv.IsOwner() {
		data, err = a.lookupChatStorage(c, &review)
		if userID == uv.User.ID {
			a.storageResponse(c, data, err)
			return
		}
		review.Result = "success"
		if err != nil {
			review.Result = "failed"
		}
	}
	auditErr := core.RecordReviewAudit(a.GDB, review)
	if auditErr != nil {
		a.internal(c, auditErr)
		return
	}
	if !uv.IsOwner() {
		a.fail(c, http.StatusForbidden, "Owner access required.")
		return
	}
	a.storageResponse(c, data, err)
}

func (a *App) lookupChatStorage(c *gin.Context, review *core.ReviewAuditInput) (any, error) {
	userID := review.TargetUserID
	logIDs, explicit := c.GetQueryArray("request_log_id")
	var logID int
	if explicit {
		if len(logIDs) != 1 || review.MessageID == 0 || !strings.HasSuffix(c.FullPath(), "/messages") {
			return nil, errStorageInput
		}
		logID = storageID(logIDs[0])
		if logID == 0 {
			return nil, errStorageInput
		}
	}
	db := a.GDB.WithContext(c.Request.Context())
	if strings.HasSuffix(c.FullPath(), "/usage") {
		return chatReport(db, userID)
	}
	offset, limit := paginate(c.Query("offset"), c.Query("limit"), "50")
	q := db.Model(&database.ChatConversation{}).Where("user_id = ?", userID)
	var total int64
	if c.Param("id") == "" {
		archived, err := strconv.ParseBool(c.DefaultQuery("archived", "false"))
		if err != nil {
			return nil, errStorageInput
		}
		if archived {
			q = q.Where("archived_at IS NOT NULL")
		} else {
			q = q.Where("archived_at IS NULL")
		}
		if err := q.Count(&total).Error; err != nil {
			return nil, err
		}
		var items []database.ChatConversation
		err = q.Order("last_activity_at DESC,id DESC").Offset(offset).Limit(limit).Find(&items).Error
		return gin.H{"items": items, "total": total}, err
	}
	var conv database.ChatConversation
	if err := q.Take(&conv, storageID(c.Param("id"))).Error; err != nil {
		return nil, err
	}
	if !strings.HasSuffix(c.FullPath(), "/messages") {
		return conv, nil
	}
	messages := db.Model(&database.ChatMessage{}).Where("conversation_id = ?", conv.ID).Session(&gorm.Session{})
	if err := messages.Count(&total).Error; err != nil {
		return nil, err
	}
	if raw, ok := c.GetQuery("message_id"); ok {
		var anchor database.ChatMessage
		if err := messages.Select("seq, run_id").Take(&anchor, storageID(raw)).Error; err != nil {
			return nil, err
		}
		review.RunID = anchor.RunID
		if explicit || userID != core.GetUser(c).User.ID {
			query := db.Model(&database.RequestLog{}).
				Where("conversation_id = ? AND message_id = ? AND run_id = ?", conv.ID, review.MessageID, anchor.RunID).
				Where("user_sub = (?)", db.Model(&database.User{}).Select("sub").Where("id = ?", userID))
			if explicit {
				query = query.Where("id = ?", logID)
			}
			var matches []int
			if err := query.Limit(2).Pluck("id", &matches).Error; err != nil {
				return nil, err
			}
			if len(matches) == 1 {
				review.RequestLogID, review.Source = matches[0], "linked_message"
			} else if explicit {
				return nil, gorm.ErrRecordNotFound
			}
		}
		var preceding int64
		if err := messages.Where("seq < ?", anchor.Seq).Count(&preceding).Error; err != nil {
			return nil, err
		}
		offset = max(0, min(int(preceding)-limit/2, int(total)-limit))
	}
	var items []database.ChatMessage
	err := messages.Order("seq").Offset(offset).Limit(limit).Find(&items).Error
	return gin.H{"items": items, "total": total, "offset": offset}, err
}

type conversationInput struct {
	Version  int             `json:"version"`
	Title    *string         `json:"title"`
	Model    *string         `json:"model"`
	Archived *bool           `json:"archived"`
	Persona  json.RawMessage `json:"persona_revision_id"`
}

func validConversationText(value *string, limit int) bool {
	if value == nil {
		return true
	}
	*value = strings.TrimSpace(*value)
	return *value != "" && utf8.RuneCountInString(*value) <= limit && !strings.ContainsRune(*value, 0)
}

func (a *App) mutateConversation(c *gin.Context) {
	uv := core.GetUser(c)
	userID := uv.User.ID
	if raw, ok := c.GetQuery("user_id"); ok && storageID(raw) != userID {
		a.fail(c, http.StatusForbidden, "Chat review is read-only.")
		return
	}
	create := c.Request.Method == http.MethodPost
	remove := c.Request.Method == http.MethodDelete
	var in conversationInput
	if remove {
		in.Version = storageID(c.Query("version"))
	} else {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16384)
		if c.ShouldBindJSON(&in) != nil {
			a.storageResponse(c, nil, errStorageInput)
			return
		}
	}
	editing := in.Title != nil || in.Model != nil || in.Persona != nil
	if !validConversationText(in.Title, 200) || !validConversationText(in.Model, 255) ||
		(create && (in.Title == nil || in.Model == nil || in.Archived != nil)) ||
		(!create && (in.Version < 1 || (!editing && !remove && in.Archived == nil))) {
		a.storageResponse(c, nil, errStorageInput)
		return
	}
	if in.Model != nil {
		models, err := a.advertisedModels(nil, uv)
		if err != nil {
			a.internal(c, err)
			return
		}
		allowed := false
		for _, m := range models {
			if m["id"] == *in.Model {
				allowed = true
				break
			}
		}
		if !allowed {
			a.fail(c, http.StatusForbidden, "Model unavailable.")
			return
		}
	}
	conv := database.ChatConversation{UserID: userID, ID: storageID(c.Param("id"))}
	err := a.writeChatStorage(userID, &conv.ID, func(tx *gorm.DB) error {
		if !create {
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ?", userID).Take(&conv, conv.ID).Error; err != nil {
				return err
			}
			if conv.Version != in.Version || (conv.ArchivedAt != nil && editing) {
				return errStorageConflict
			}
			var count int64
			if err := tx.Model(&database.ChatRun{}).Where("conversation_id = ?", conv.ID).Where(activeChatRun).Count(&count).Error; err != nil {
				return err
			}
			if count != 0 {
				return errStorageConflict
			}
			if remove {
				return tx.Where("user_id = ?", userID).Delete(&conv).Error
			}
		}
		now := time.Now().UTC()
		if in.Archived != nil {
			conv.ArchivedAt = nil
			if *in.Archived {
				conv.ArchivedAt = &now
				if err := invalidateChatApprovals(tx, conv.ID); err != nil {
					return err
				}
			}
		}
		if in.Title != nil {
			conv.Bytes += int64(len(*in.Title) - len(conv.Title))
			conv.Title = *in.Title
		}
		if in.Model != nil {
			conv.Bytes += int64(len(*in.Model) - len(conv.Model))
			conv.Model = *in.Model
		}
		if in.Persona != nil {
			if json.Unmarshal(in.Persona, &conv.PersonaRevisionID) != nil {
				return errStorageInput
			}
			if conv.PersonaRevisionID != nil && (*conv.PersonaRevisionID <= 0 || validateChatPersona(tx, userID, *conv.PersonaRevisionID) != nil) {
				return errStorageInput
			}
		}
		conv.Version++
		conv.LastActivityAt = now
		if create {
			return tx.Create(&conv).Error
		}
		return tx.Model(&conv).Where("user_id = ?", userID).Select("title", "model", "archived_at", "persona_revision_id", "last_activity_at", "version").Updates(&conv).Error
	})
	if remove {
		a.storageResponse(c, gin.H{"ok": true}, err)
		return
	}
	a.storageResponse(c, conv, err)
}
