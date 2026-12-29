package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

type chatForkResult struct {
	Conversation database.ChatConversation `json:"conversation"`
	Prompt       string                    `json:"prompt,omitempty"`
}

func (a *App) chatMessageAction(c *gin.Context) {
	userID := core.GetUser(c).User.ID
	if raw, ok := c.GetQuery("user_id"); ok && storageID(raw) != userID {
		a.fail(c, http.StatusForbidden, "Chat review is read-only.")
		return
	}
	id, messageID := storageID(c.Param("id")), storageID(c.Param("messageID"))
	remove := c.Request.Method == http.MethodDelete
	var in struct {
		Version    int  `json:"version"`
		Regenerate bool `json:"regenerate"`
	}
	if remove {
		in.Version = storageID(c.Query("version"))
	} else {
		dec := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
			a.storageResponse(c, nil, errStorageInput)
			return
		}
	}
	if id == 0 || messageID == 0 || in.Version < 1 {
		a.storageResponse(c, nil, errStorageInput)
		return
	}
	var result chatForkResult
	err := a.GDB.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		storage := App{GDB: tx}
		protectID := id
		err := storage.writeChatStorage(userID, &protectID, func(tx *gorm.DB) error {
			var source database.ChatConversation
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ?", userID).Take(&source, id).Error; err != nil {
				return err
			}
			var active int64
			if err := tx.Model(&database.ChatRun{}).Where("conversation_id = ?", id).Where(activeChatRun).Count(&active).Error; err != nil {
				return err
			}
			if source.Version != in.Version || source.ArchivedAt != nil || active != 0 {
				return errStorageConflict
			}
			var msg database.ChatMessage
			if err := tx.Where("conversation_id = ?", id).Take(&msg, messageID).Error; err != nil {
				return err
			}
			if remove {
				return deleteChatMessage(tx, source, msg)
			}
			if err := forkChatMessage(tx, source, msg, in.Regenerate, &result); err != nil {
				return err
			}
			protectID = result.Conversation.ID
			return nil
		}, id)
		if err != nil || remove {
			return err
		}
		return tx.Take(&result.Conversation).Error
	})
	if remove {
		a.storageResponse(c, gin.H{"ok": true}, err)
		return
	}
	a.storageResponse(c, result, err)
}

func deleteChatMessage(tx *gorm.DB, source database.ChatConversation, msg database.ChatMessage) error {
	if err := tx.Model(&database.ChatRun{}).Where("conversation_id = ? AND message_id = ?", source.ID, msg.ID).Update("message_id", nil).Error; err != nil {
		return err
	}
	if err := tx.Where("conversation_id = ?", source.ID).Delete(&msg).Error; err != nil {
		return err
	}
	return tx.Model(&source).Updates(map[string]any{"version": source.Version + 1, "last_activity_at": time.Now().UTC()}).Error
}

func forkChatMessage(tx *gorm.DB, source database.ChatConversation, msg database.ChatMessage, regenerate bool, result *chatForkResult) error {
	through := msg.Seq
	if regenerate {
		if msg.Role != "assistant" || msg.RunID == 0 {
			return errStorageInput
		}
		var prompt database.ChatMessage
		err := tx.Where("conversation_id = ? AND run_id = ? AND role = 'user' AND seq < ?", source.ID, msg.RunID, msg.Seq).Take(&prompt).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return errStorageInput
		}
		if err != nil {
			return err
		}
		through, result.Prompt = prompt.Seq-1, prompt.Content
	}
	dest := &result.Conversation
	*dest = database.ChatConversation{UserID: source.UserID, Version: 1, Title: source.Title, Model: source.Model, PersonaRevisionID: source.PersonaRevisionID, LastActivityAt: time.Now().UTC()}
	if err := tx.Create(dest).Error; err != nil {
		return err
	}
	if err := tx.Exec(`INSERT INTO chat_runs (conversation_id,user_id,client_key,model,state,lease_until,reserved_bytes,created_at)
		SELECT ?,user_id,'fork:' || id,model,state,created_at,0,created_at FROM chat_runs r
		WHERE conversation_id = ? AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.run_id = r.id AND m.seq <= ?)`, dest.ID, source.ID, through).Error; err != nil {
		return err
	}
	if err := tx.Exec(`INSERT INTO chat_messages (conversation_id,seq,run_id,role,content,state,bytes,created_at)
		SELECT ?,m.seq,r.id,m.role,m.content,m.state,m.bytes,m.created_at FROM chat_messages m
		LEFT JOIN chat_runs r ON r.conversation_id = ? AND r.client_key = 'fork:' || m.run_id
		WHERE m.conversation_id = ? AND m.seq <= ? ORDER BY m.seq`, dest.ID, dest.ID, source.ID, through).Error; err != nil {
		return err
	}
	return tx.Exec(`UPDATE chat_runs SET message_id = m.id FROM chat_messages m
		WHERE chat_runs.conversation_id = ? AND m.run_id = chat_runs.id AND m.role = 'assistant'`, dest.ID).Error
}
