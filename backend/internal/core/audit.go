package core

import (
	"encoding/json"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

// AuditScope distinguishes management (admin) from self-service (self) actions.
type AuditScope string

const (
	AuditScopeAdmin AuditScope = "admin"
	AuditScopeSelf  AuditScope = "self"
)

// AuditInput describes one audit row.
type AuditInput struct {
	Action     string
	ActorSub   *string
	ActorName  *string
	Scope      AuditScope
	TargetType *string
	TargetID   *string
	Detail     map[string]any
	IP         *string
	UserAgent  *string
	Sensitive  map[string]any // encrypted at rest when non-nil
	SecretKey  string
	// Credential is the platform API key fingerprint that performed the action.
	// Nil for browser sessions.
	Credential  *string
	PlatformKey *AuditPlatformKey
	// Via is the transport ("mcp" / "rest") when a platform API key acted.
	Via string
}

type AuditPlatformKey struct {
	ID          int    `json:"id"`
	Name        string `json:"name"`
	Fingerprint string `json:"fingerprint"`
}

const AuditPlatformKeyDetail = "platform_api_key"

// RecordAudit writes an audit_logs row. Sensitive detail (if provided) is
// encrypted with the app secret using the same Fernet format as Python so
// existing owner-reveal flows keep working.
func RecordAudit(db *gorm.DB, in AuditInput) error {
	var sensitive *string
	if len(in.Sensitive) > 0 && in.SecretKey != "" {
		if plain, err := json.Marshal(in.Sensitive); err == nil {
			if enc, err := cryptoutil.EncryptSecret(string(plain), in.SecretKey); err == nil {
				sensitive = &enc
			}
		}
	}

	detail := make(map[string]any, len(in.Detail)+2)
	for key, value := range in.Detail {
		if key != AuditPlatformKeyDetail {
			detail[key] = value
		}
	}
	if in.PlatformKey != nil && in.Credential != nil && in.PlatformKey.Fingerprint == *in.Credential {
		detail[AuditPlatformKeyDetail] = in.PlatformKey
	}
	if in.Via != "" {
		if _, exists := detail["via"]; !exists {
			detail["via"] = in.Via
		}
	}
	scope := in.Scope
	if scope == "" {
		scope = AuditScopeAdmin
	}

	row := database.AuditLog{
		TS:                  time.Now().UTC(),
		Action:              in.Action,
		ActorSub:            in.ActorSub,
		ActorName:           in.ActorName,
		Scope:               string(scope),
		TargetType:          in.TargetType,
		TargetID:            in.TargetID,
		Detail:              database.JSONOf(detail),
		IP:                  in.IP,
		UserAgent:           in.UserAgent,
		SensitiveCiphertext: sensitive,
		Credential:          in.Credential,
	}
	return db.Create(&row).Error
}

// RevealAuditSensitive decrypts a stored sensitive payload for an owner.
func RevealAuditSensitive(ciphertext, secretKey string) (map[string]any, error) {
	plain, err := cryptoutil.DecryptSecret(ciphertext, secretKey)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(plain), &out); err != nil {
		return nil, err
	}
	return out, nil
}
