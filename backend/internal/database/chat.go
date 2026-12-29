package database

import "time"

type ChatConversation struct {
	ID                int        `json:"id"`
	UserID            int        `json:"user_id"`
	Version           int        `json:"version"`
	Title             string     `json:"title"`
	Model             string     `json:"model"`
	PersonaRevisionID *int       `json:"persona_revision_id"`
	ArchivedAt        *time.Time `json:"archived_at"`
	LastActivityAt    time.Time  `json:"last_activity_at"`
	Bytes             int64      `json:"bytes"`
}

type ChatMessage struct {
	ID             int       `json:"id"`
	ConversationID int       `json:"conversation_id"`
	Seq            int       `json:"seq"`
	RunID          int       `json:"run_id" gorm:"default:null"`
	Role           string    `json:"role"`
	Content        string    `json:"content"`
	State          string    `json:"state"`
	Bytes          int64     `json:"bytes"`
	CreatedAt      time.Time `json:"created_at"`
}

type ChatRun struct {
	ID             int       `json:"id"`
	ConversationID int       `json:"conversation_id"`
	UserID         int       `json:"user_id"`
	MessageID      int       `json:"message_id" gorm:"default:null"`
	ClientKey      string    `json:"client_key"`
	Model          string    `json:"model"`
	State          string    `json:"state"`
	LeaseUntil     time.Time `json:"lease_until"`
	ReservedBytes  int64     `json:"reserved_bytes"`
	CreatedAt      time.Time `json:"created_at"`
}

type ChatUsage struct {
	UserID        int   `json:"user_id" gorm:"primaryKey;autoIncrement:false"`
	Conversations int   `json:"conversations"`
	UsedBytes     int64 `json:"used_bytes"`
	ReservedBytes int64 `json:"reserved_bytes"`
}

func (ChatUsage) TableName() string { return "chat_usage" }

type ChatPolicy struct {
	UserID           *int   `json:"-"`
	RoleGroupID      *int   `json:"-"`
	MaxConversations *int   `json:"max_conversations"`
	MaxBytes         *int64 `json:"max_bytes"`
	AutoCleanup      *bool  `json:"auto_cleanup"`
}
