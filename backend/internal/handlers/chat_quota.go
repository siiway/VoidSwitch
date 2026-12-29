package handlers

import (
	"errors"
	"math"
	"strconv"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

const (
	chatCountLimit = 1000000
	chatBytesLimit = 1 << 40
	activeChatRun  = "state IN ('running','waiting')"
)

var errChatQuota = errors.New("Chat storage limit exceeded. Free space or delete conversations before retrying.")

func validChatSettings(values map[string]any) bool {
	for key, limit := range map[string]float64{"chat_max_conversations": chatCountLimit, "chat_max_bytes": chatBytesLimit} {
		if raw, exists := values[key]; exists {
			n, ok := raw.(float64)
			if !ok || n < 1 || n > limit || math.Trunc(n) != n {
				return false
			}
		}
	}
	if raw, exists := values["chat_auto_cleanup"]; exists {
		_, ok := raw.(bool)
		return ok
	}
	return true
}

type chatLimits struct {
	MaxConversations int               `json:"max_conversations"`
	MaxBytes         int64             `json:"max_bytes"`
	AutoCleanup      bool              `json:"auto_cleanup"`
	Sources          map[string]string `json:"sources"`
}

func resolveChatLimits(policies []database.ChatPolicy) chatLimits {
	l := chatLimits{MaxConversations: services.GetInt("chat_max_conversations", 1000), MaxBytes: int64(services.GetInt("chat_max_bytes", 100<<20)), AutoCleanup: services.GetBool("chat_auto_cleanup", false), Sources: map[string]string{"max_conversations": "site", "max_bytes": "site", "auto_cleanup": "site"}}
	var user database.ChatPolicy
	for _, p := range policies {
		if p.UserID != nil {
			user = p
			continue
		}
		if p.MaxConversations != nil && (l.Sources["max_conversations"] == "site" || *p.MaxConversations > l.MaxConversations) {
			l.MaxConversations = *p.MaxConversations
			l.Sources["max_conversations"] = "group"
		}
		if p.MaxBytes != nil && (l.Sources["max_bytes"] == "site" || *p.MaxBytes > l.MaxBytes) {
			l.MaxBytes = *p.MaxBytes
			l.Sources["max_bytes"] = "group"
		}
		if p.AutoCleanup != nil && (l.Sources["auto_cleanup"] == "site" || !*p.AutoCleanup) {
			l.AutoCleanup = *p.AutoCleanup
			l.Sources["auto_cleanup"] = "group"
		}
	}
	if user.MaxConversations != nil {
		l.MaxConversations = *user.MaxConversations
		l.Sources["max_conversations"] = "user"
	}
	if user.MaxBytes != nil {
		l.MaxBytes = *user.MaxBytes
		l.Sources["max_bytes"] = "user"
	}
	if user.AutoCleanup != nil {
		l.AutoCleanup = *user.AutoCleanup
		l.Sources["auto_cleanup"] = "user"
	}
	return l
}

func loadChatLimits(tx *gorm.DB, userID int) (chatLimits, error) {
	var policies []database.ChatPolicy
	groups := tx.Model(&database.RoleGroupMembership{}).Select("role_group_id").Where("user_id = ?", userID)
	err := tx.Where("user_id = ? OR role_group_id IN (?)", userID, groups).Find(&policies).Error
	return resolveChatLimits(policies), err
}

func measureChatUsage(tx *gorm.DB, userID int) (database.ChatUsage, error) {
	u := database.ChatUsage{UserID: userID}
	if err := tx.Model(&database.ChatConversation{}).Select("count(*) AS conversations, coalesce(sum(bytes),0) AS used_bytes").Where("user_id = ?", userID).Scan(&u).Error; err != nil {
		return u, err
	}
	if err := tx.Model(&database.ChatRun{}).Select("coalesce(sum(reserved_bytes),0)").Where("user_id = ?", userID).Where(activeChatRun).Scan(&u.ReservedBytes).Error; err != nil {
		return u, err
	}
	extra, err := chatResourceBytes(tx, userID)
	u.UserID = userID
	u.UsedBytes += extra
	return u, err
}

func planChatCleanup(tx *gorm.DB, u database.ChatUsage, l chatLimits, protectIDs ...int) ([]int, database.ChatUsage, error) {
	if u.Conversations <= l.MaxConversations && u.UsedBytes <= l.MaxBytes {
		return nil, u, nil
	}
	rows, err := tx.Raw(`SELECT c.id, c.bytes, p.id, p.bytes, p.refs
		FROM chat_conversations c LEFT JOIN (
			SELECT r.id, r.bytes, count(*) AS refs FROM chat_persona_revisions r
			JOIN chat_conversations ref ON ref.user_id = r.user_id AND ref.persona_revision_id = r.id
			WHERE r.user_id = ? AND NOT r.current GROUP BY r.id
		) p ON p.id = c.persona_revision_id
		WHERE c.user_id = ? AND c.id NOT IN ? AND NOT EXISTS (
			SELECT 1 FROM chat_runs r WHERE r.conversation_id = c.id AND `+activeChatRun+`)
		ORDER BY c.last_activity_at, c.id`, u.UserID, u.UserID, protectIDs).Rows()
	if err != nil {
		return nil, u, err
	}
	defer rows.Close()
	var ids []int
	releasedRefs := make(map[int]int)
	for rows.Next() {
		var id int
		var size int64
		var revisionID, refs *int
		var revisionBytes *int64
		if err := rows.Scan(&id, &size, &revisionID, &revisionBytes, &refs); err != nil {
			return nil, u, err
		}
		if revisionID != nil {
			releasedRefs[*revisionID]++
			if releasedRefs[*revisionID] == *refs {
				size += *revisionBytes
			}
		}
		ids = append(ids, id)
		u.Conversations--
		u.UsedBytes -= size
		if u.Conversations <= l.MaxConversations && u.UsedBytes <= l.MaxBytes {
			break
		}
	}
	return ids, u, rows.Err()
}

func (a *App) chatWrite(userID, protectID int, fn func(*gorm.DB) error) error {
	return a.writeChatStorage(userID, &protectID, fn)
}

func (a *App) writeChatStorage(userID int, protectID *int, fn func(*gorm.DB) error, keepIDs ...int) error {
	return a.GDB.Transaction(func(tx *gorm.DB) error {
		prev := database.ChatUsage{UserID: userID}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&prev).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&prev).Error; err != nil {
			return err
		}
		if err := fn(tx); err != nil {
			return err
		}
		if *protectID > 0 {
			if err := tx.Exec(`UPDATE chat_conversations SET bytes = octet_length(title) + octet_length(model) +
    (SELECT coalesce(sum(bytes),0) FROM chat_messages WHERE conversation_id = ?)
    WHERE id = ? AND user_id = ?`, *protectID, *protectID, userID).Error; err != nil {
				return err
			}
		}
		u, err := measureChatUsage(tx, userID)
		if err != nil {
			return err
		}
		if u.Conversations > prev.Conversations || u.UsedBytes > prev.UsedBytes || u.ReservedBytes > prev.ReservedBytes {
			l, err := loadChatLimits(tx, userID)
			if err != nil {
				return err
			}
			var ids []int
			before := u
			if l.AutoCleanup && (u.Conversations > prev.Conversations || u.UsedBytes > prev.UsedBytes) {
				cleanupLimits := l
				cleanupLimits.MaxBytes -= min(prev.ReservedBytes, u.ReservedBytes)
				ids, u, err = planChatCleanup(tx, u, cleanupLimits, append(keepIDs, *protectID)...)
				if err != nil {
					return err
				}
			}
			if u.Conversations > l.MaxConversations || u.UsedBytes+u.ReservedBytes > l.MaxBytes {
				return errChatQuota
			}
			for len(ids) > 0 {
				n := min(len(ids), 1000)
				result := tx.Where("user_id = ? AND id IN ?", userID, ids[:n]).Delete(&database.ChatConversation{})
				if result.Error != nil {
					return result.Error
				}
				if result.RowsAffected != int64(n) {
					return errChatQuota
				}
				ids = ids[n:]
			}
			if removed := before.Conversations - u.Conversations; removed > 0 {
				if err := core.RecordAudit(tx, core.AuditInput{
					Action: "chat.storage.auto_cleanup", Via: "chat", Scope: core.AuditScopeAdmin,
					TargetType: strPtr("user"), TargetID: strPtr(strconv.Itoa(userID)),
					Detail: map[string]any{"deleted_conversations": removed, "released_bytes": before.UsedBytes - u.UsedBytes},
				}); err != nil {
					return err
				}
			}
		}
		return tx.Save(&u).Error
	})
}

type chatStorageReport struct {
	database.ChatUsage
	chatLimits
	AvailableBytes    int64    `json:"available_bytes"`
	OverLimit         []string `json:"over_limit"`
	CleanupCandidates int      `json:"cleanup_candidates"`
}

func chatReport(tx *gorm.DB, userID int) (chatStorageReport, error) {
	r := chatStorageReport{OverLimit: []string{}}
	var err error
	r.chatLimits, err = loadChatLimits(tx, userID)
	if err != nil {
		return r, err
	}
	r.ChatUsage, err = measureChatUsage(tx, userID)
	if err != nil {
		return r, err
	}
	r.AvailableBytes = max(0, r.MaxBytes-r.UsedBytes-r.ReservedBytes)
	if r.Conversations > r.MaxConversations {
		r.OverLimit = append(r.OverLimit, "max_conversations")
	}
	if r.UsedBytes+r.ReservedBytes > r.MaxBytes {
		r.OverLimit = append(r.OverLimit, "max_bytes")
	}
	ids, _, err := planChatCleanup(tx, r.ChatUsage, r.chatLimits, 0)
	r.CleanupCandidates = len(ids)
	return r, err
}
