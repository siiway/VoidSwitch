package database

type ChatPersonaRevision struct {
	ID        int    `json:"revision_id"`
	PersonaID int    `json:"id"`
	UserID    int    `json:"-"`
	Current   bool   `json:"-"`
	Name      string `json:"name"`
	Prompt    string `json:"prompt"`
	SkillIDs  []int  `json:"skill_ids" gorm:"serializer:json;type:text"`
	MCPIDs    []int  `json:"mcp_ids" gorm:"column:mcp_ids;serializer:json;type:text"`
	Bytes     int64  `json:"-"`
}

type ChatSkill struct {
	ID      int               `json:"id"`
	UserID  int               `json:"-" gorm:"uniqueIndex:chat_skill_name"`
	Name    string            `json:"name" gorm:"uniqueIndex:chat_skill_name"`
	Files   map[string]string `json:"files" gorm:"serializer:json;type:text"`
	Enabled bool              `json:"enabled"`
	Version int               `json:"version"`
	Bytes   int64             `json:"-"`
}

type ChatMCPService struct {
	ID        int    `json:"id"`
	Name      string `json:"name" gorm:"unique"`
	URL       string `json:"url"`
	Transport string `json:"transport"`
	Enabled   bool   `json:"enabled"`
	GroupIDs  []int  `json:"group_ids" gorm:"serializer:json;type:text"`
}

type ChatMCPCredential struct {
	UserID     int    `gorm:"primaryKey;autoIncrement:false"`
	ServiceID  int    `gorm:"primaryKey;autoIncrement:false"`
	Ciphertext string `json:"-"`
	Bytes      int64
}
