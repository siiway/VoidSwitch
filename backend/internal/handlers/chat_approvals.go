package handlers

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

func invalidateChatApprovals(tx *gorm.DB, conversationID int) error {
	return tx.Model(&database.ChatApproval{}).Where("conversation_id = ? AND state IN ?", conversationID, []string{"pending", "approved"}).Updates(map[string]any{"state": "revoked", "ciphertext": ""}).Error
}

func chatToolActor(tx *gorm.DB, userID, conversationID int, active bool) (database.User, error) {
	var actor database.User
	query := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND user_id = ?", conversationID, userID)
	if active {
		query = query.Where("archived_at IS NULL")
	}
	if err := query.Select("id").Take(&database.ChatConversation{}).Error; err != nil {
		return actor, err
	}
	err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Select("id,sub,username,role,enabled").Where("id = ? AND enabled = ?", userID, true).Take(&actor).Error
	return actor, err
}

func chatToolRun(tx *gorm.DB, approval database.ChatApproval) (database.ChatRun, error) {
	var run database.ChatRun
	err := tx.Clauses(clause.Locking{Strength: "SHARE"}).Where("id = ? AND user_id = ? AND conversation_id = ? AND state = ? AND lease_until > ?", approval.RunID, approval.UserID, approval.ConversationID, "running", time.Now().UTC()).Take(&run).Error
	return run, err
}

func auditChatTool(tx *gorm.DB, user database.User, run database.ChatRun, approval database.ChatApproval, event string) error {
	detail := map[string]any{"user_id": user.ID, "conversation_id": run.ConversationID, "run_id": run.ID, "message_id": run.MessageID, "model": run.Model, "approval_id": approval.ID, "tool_call": fmt.Sprintf("%x", sha256.Sum256([]byte(approval.CallID))), "scope": approval.Action, "resource": approval.Resource, "basis": approval.Basis, "result": event}
	scope := core.AuditScopeSelf
	if _, ok := core.ActionByName(approval.Action); ok {
		scope = core.AuditScopeAdmin
	}
	return core.RecordAudit(tx, core.AuditInput{ActorSub: &user.Sub, ActorName: user.Username, Action: "chat.tool." + event, Scope: scope, TargetType: strPtr("chat_conversation"), TargetID: strPtr(strconv.Itoa(run.ConversationID)), Via: "chat", Detail: detail})
}

func (a *App) openChatApproval(approval database.ChatApproval) (chatInvocation, error) {
	raw, err := cryptoutil.DecryptSecret(approval.Ciphertext, a.Cfg.Server.SecretKey)
	if err != nil {
		return chatInvocation{}, errChatTool
	}
	call, err := parseChatInvocation(approval.Action, raw)
	if err != nil || !call.matches(approval) {
		return chatInvocation{}, errChatTool
	}
	return call, nil
}

func (call chatInvocation) matches(approval database.ChatApproval) bool {
	return approval.Action == call.tool.action && approval.Resource == call.resource && approval.Digest == fmt.Sprintf("%x", sha256.Sum256([]byte(call.args)))
}

func (a *App) startChatTool(ctx context.Context, run database.ChatRun, callID string, call chatInvocation) (database.ChatApproval, error) {
	expires := time.Now().UTC().Add(2 * time.Minute)
	if deadline, ok := ctx.Deadline(); ok && deadline.Before(expires) {
		expires = deadline
	}
	approval := database.ChatApproval{RunID: run.ID, UserID: run.UserID, ConversationID: run.ConversationID, CallID: callID, Action: call.tool.action, Resource: call.resource, Digest: fmt.Sprintf("%x", sha256.Sum256([]byte(call.args))), ExpiresAt: expires, State: "approved"}
	err := a.GDB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		actor, err := chatToolActor(tx, run.UserID, run.ConversationID, true)
		if err != nil {
			return err
		}
		current, err := chatToolRun(tx, approval)
		if err != nil {
			return err
		}
		if err := call.check(tx, actor, run.ConversationID); err != nil {
			return err
		}
		if call.tool.summary {
			approval.Basis = "summary"
		} else {
			var count int64
			if err := tx.Model(&database.ChatGrant{}).Where("conversation_id = ? AND user_id = ? AND scope = ?", run.ConversationID, run.UserID, call.tool.action).Count(&count).Error; err != nil {
				return err
			}
			if !call.tool.high && count > 0 {
				approval.Basis = "pregrant"
			} else {
				approval.State = "pending"
				approval.Ciphertext, err = cryptoutil.EncryptSecret(call.args, a.Cfg.Server.SecretKey)
				if err != nil {
					return err
				}
			}
		}
		if err := tx.Create(&approval).Error; err != nil {
			return err
		}
		return auditChatTool(tx, actor, current, approval, "requested")
	})
	return approval, err
}

func (a *App) waitChatDecision(ctx context.Context, approval database.ChatApproval) error {
	if approval.State == "approved" {
		return nil
	}
	timer := time.NewTicker(400 * time.Millisecond)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			var latest database.ChatApproval
			if err := a.GDB.WithContext(ctx).Select("state").Where("id = ? AND expires_at > ?", approval.ID, time.Now().UTC()).Take(&latest).Error; err != nil {
				return errChatTool
			}
			switch latest.State {
			case "pending":
				continue
			case "approved":
				return nil
			default:
				return errChatTool
			}
		}
	}
}

func (a *App) consumeChatTool(ctx context.Context, approval database.ChatApproval, call chatInvocation) (string, error) {
	var result string
	var actor database.User
	var consumed database.ChatApproval
	var platform bool
	err := a.GDB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		actor, err = chatToolActor(tx, approval.UserID, approval.ConversationID, true)
		if err != nil {
			return err
		}
		run, err := chatToolRun(tx, approval)
		if err != nil {
			return err
		}
		var current database.ChatApproval
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ? AND user_id = ? AND conversation_id = ? AND run_id = ? AND call_id = ? AND state = ?", approval.ID, approval.UserID, approval.ConversationID, approval.RunID, approval.CallID, "approved").Take(&current).Error; err != nil {
			return err
		}
		if !call.matches(current) || !current.ExpiresAt.After(time.Now()) || call.tool.high && current.Basis != "once" {
			return errChatTool
		}
		if current.Basis == "grant" || current.Basis == "pregrant" {
			var grant database.ChatGrant
			if err := tx.Where("conversation_id = ? AND user_id = ? AND scope = ?", current.ConversationID, current.UserID, current.Action).Take(&grant).Error; err != nil {
				return errChatTool
			}
		}
		if err := call.check(tx, actor, run.ConversationID); err != nil {
			return err
		}
		now := time.Now().UTC()
		res := tx.Model(&current).Where("state = ? AND expires_at > ? AND consumed_at IS NULL", "approved", now).Updates(map[string]any{"state": "consumed", "consumed_at": now, "ciphertext": ""})
		if res.Error != nil || res.RowsAffected != 1 {
			return errChatTool
		}
		if remoteChatName.MatchString(current.Action) {
			return auditChatTool(tx, actor, run, current, "dispatched")
		}
		// A platform action runs the real dashboard handler through the bridge,
		// which opens its own queries/writes: it must happen after this
		// transaction commits (running it inside would reuse/hold the same
		// connection and deadlock under a single-connection pool).
		if call.tool.platform {
			platform = true
			consumed = current
			return nil
		}
		result, err = call.localWithApp(a, tx, actor)
		if err != nil {
			return err
		}
		return auditChatTool(tx, actor, run, current, "success")
	})
	if err != nil {
		return "", err
	}
	if platform {
		result, err = a.platformCall(a.GDB.WithContext(ctx), actor, call)
		if err == nil {
			err = a.GDB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				var run database.ChatRun
				if e := tx.Take(&run, consumed.RunID).Error; e != nil {
					return e
				}
				return auditChatTool(tx, actor, run, consumed, "success")
			})
		}
	}
	return result, err
}

func (a *App) finishChatTool(approval database.ChatApproval, event string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return a.GDB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var actor database.User
		if err := tx.Select("id,sub,username").Take(&actor, approval.UserID).Error; err != nil {
			return err
		}
		var run database.ChatRun
		if err := tx.Take(&run, approval.RunID).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&approval, approval.ID).Error; err != nil {
			return err
		}
		if approval.State == "denied" {
			return nil
		}
		if approval.State == "revoked" {
			event = "revoked"
		}
		if err := tx.Model(&approval).Updates(map[string]any{"state": event, "ciphertext": ""}).Error; err != nil {
			return err
		}
		return auditChatTool(tx, actor, run, approval, event)
	})
}

func (a *App) executeChatTool(ctx context.Context, run database.ChatRun, callID, name, args string) (string, error) {
	call, err := parseChatInvocation(name, args)
	if err != nil || len(callID) > 256 || !utf8.ValidString(callID) || strings.ContainsRune(callID, 0) || strings.TrimSpace(callID) == "" {
		return "", errChatTool
	}
	approval, err := a.startChatTool(ctx, run, callID, call)
	if err != nil {
		return "", errChatTool
	}
	var result string
	err = a.waitChatDecision(ctx, approval)
	if err == nil {
		result, err = a.consumeChatTool(ctx, approval, call)
	}
	event := "failed"
	if err == nil {
		if !remoteChatName.MatchString(name) {
			return result, nil
		}
		result, err = a.callChatMCP(ctx, run.UserID, run.ConversationID, name, call.args)
		event = "success"
		if err != nil {
			event = "unknown"
		}
	} else if ctx.Err() != nil {
		event = "cancelled"
	} else if !time.Now().Before(approval.ExpiresAt) {
		event = "expired"
	}
	if finishErr := a.finishChatTool(approval, event); finishErr != nil {
		return "", errChatTool
	}
	if err != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			return "", context.Canceled
		}
		return "", errChatTool
	}
	return result, nil
}
