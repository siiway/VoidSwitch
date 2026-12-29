package database

import "time"

type ChatGrant struct {
	ConversationID int `gorm:"primaryKey;autoIncrement:false"`
	UserID         int
	Scope          string `gorm:"primaryKey"`
	CreatedAt      time.Time
}

type ChatApproval struct {
	ID             int
	ConversationID int
	UserID         int
	RunID          int    `gorm:"uniqueIndex:chat_call"`
	CallID         string `gorm:"uniqueIndex:chat_call"`
	Action         string
	Resource       string
	Digest         string
	Ciphertext     string
	State          string
	Basis          string
	CreatedAt      time.Time
	ExpiresAt      time.Time
	ConsumedAt     *time.Time
}
