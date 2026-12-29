package handlers

import (
	"strconv"
	"testing"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

func TestChatAutoCleanupReservations(t *testing.T) {
	for _, tc := range []struct {
		name          string
		before, after int64
		wantErr       error
		wantHistory   int64
	}{
		{"existing", 8, 8, nil, 0},
		{"partially released", 8, 4, nil, 1},
		{"new estimate", 4, 8, errChatQuota, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := chatResourceFixture(t)
			db, uid := f.app.GDB, f.member.ID
			limit, enabled := int64(20), true
			if err := db.Create(&database.ChatPolicy{UserID: &uid, MaxBytes: &limit, AutoCleanup: &enabled}).Error; err != nil {
				t.Fatal(err)
			}
			history := database.ChatConversation{UserID: uid, Title: "history", Model: "m", Bytes: 8}
			active := database.ChatConversation{UserID: uid, Title: "run", Model: "m", Bytes: 4}
			run := database.ChatRun{UserID: uid, State: "running", ReservedBytes: tc.before}
			if err := f.app.chatWrite(uid, 0, func(tx *gorm.DB) error {
				if err := tx.Create(&history).Error; err != nil {
					return err
				}
				if err := tx.Create(&active).Error; err != nil {
					return err
				}
				run.ConversationID = active.ID
				return tx.Create(&run).Error
			}); err != nil {
				t.Fatal(err)
			}
			err := f.app.chatWrite(uid, 0, func(tx *gorm.DB) error {
				if err := tx.Model(&active).Update("bytes", 8).Error; err != nil {
					return err
				}
				return tx.Model(&run).Update("reserved_bytes", tc.after).Error
			})
			if err != tc.wantErr {
				t.Fatalf("write: got %v, want %v", err, tc.wantErr)
			}
			var count int64
			if err := db.Model(&database.ChatConversation{}).Where("id = ?", history.ID).Count(&count).Error; err != nil {
				t.Fatal(err)
			}
			if count != tc.wantHistory {
				t.Fatalf("history rows: got %d, want %d", count, tc.wantHistory)
			}
		})
	}
}

func TestChatAutoCleanupAudit(t *testing.T) {
	f := chatResourceFixture(t)
	db := f.app.GDB
	uid := f.member.ID
	limit, enabled := 1, true
	if err := db.Create(&database.ChatPolicy{UserID: &uid, MaxConversations: &limit, AutoCleanup: &enabled}).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := f.app.chatWrite(uid, 0, func(tx *gorm.DB) error {
			return tx.Create(&database.ChatConversation{UserID: uid, Title: "private", Model: "m", Bytes: 8}).Error
		}); err != nil {
			t.Fatal(err)
		}
	}
	var logs []database.AuditLog
	if err := db.Select("action, scope, actor_sub, target_type, target_id, detail, sensitive_ciphertext").Find(&logs).Error; err != nil {
		t.Fatal(err)
	}
	if len(logs) != 1 {
		t.Fatalf("cleanup events: %d", len(logs))
	}
	entry := logs[0]
	if entry.Action != "chat.storage.auto_cleanup" || entry.Scope != "admin" || entry.ActorSub != nil ||
		entry.TargetType == nil || *entry.TargetType != "user" || entry.TargetID == nil || *entry.TargetID != strconv.Itoa(uid) ||
		string(entry.Detail) != `{"deleted_conversations":1,"released_bytes":8,"via":"chat"}` || entry.SensitiveCiphertext != nil {
		t.Fatal("unexpected cleanup audit metadata")
	}
}
