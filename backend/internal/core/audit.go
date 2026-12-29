package core

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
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
	Via         string
}

type AuditPlatformKey struct {
	ID          int    `json:"id"`
	Name        string `json:"name"`
	Fingerprint string `json:"fingerprint"`
}

// ReviewAuditInput describes one read-only cross-user review event. Only
// identifiers and the outcome are recorded: message content, request bodies,
// prompts and credentials never enter the audit trail through this path.
type ReviewAuditInput struct {
	Action         string
	ActorSub       *string
	ActorName      *string
	TargetUserID   int
	ConversationID int
	MessageID      int
	RunID          int
	RequestLogID   int
	Source         string
	Path           string
	Result         string
	IP             *string
	UserAgent      *string
	// Via defaults to "chat"; a platform API caller leaves it empty so the
	// handler can stamp "rest"/"mcp" from the credential.
	Via string
}

// AuditInput validates the review event and projects it onto a standard audit
// row. It fails closed when the viewer, the resource owner or the outcome is
// missing, so a review can never be recorded as an anonymous or successful
// action by default.
func (in ReviewAuditInput) AuditInput() (AuditInput, error) {
	if in.ActorSub == nil || strings.TrimSpace(*in.ActorSub) == "" {
		return AuditInput{}, errors.New("review audit requires an actor")
	}
	if in.TargetUserID <= 0 {
		return AuditInput{}, errors.New("review audit requires a target user")
	}
	result := strings.ToLower(strings.TrimSpace(in.Result))
	switch result {
	case "success", "denied", "failed":
	default:
		return AuditInput{}, errors.New("review audit requires a known result")
	}
	detail := map[string]any{
		"user_id": in.TargetUserID,
		"path":    in.Path,
		"result":  result,
	}
	if in.Source != "" {
		detail["source"] = in.Source
	}
	if in.ConversationID > 0 {
		detail["conversation_id"] = in.ConversationID
	}
	if in.MessageID > 0 {
		detail["message_id"] = in.MessageID
	}
	if in.RunID > 0 {
		detail["run_id"] = in.RunID
	}
	if in.RequestLogID > 0 {
		detail["request_log_id"] = in.RequestLogID
	}
	targetType := "user"
	targetID := strconv.Itoa(in.TargetUserID)
	via := in.Via
	if via == "" {
		via = "chat"
	}
	action := strings.TrimSpace(in.Action)
	if action == "" {
		action = "chat.review"
	}
	return AuditInput{
		Action:     action,
		ActorSub:   in.ActorSub,
		ActorName:  in.ActorName,
		Scope:      AuditScopeAdmin,
		TargetType: &targetType,
		TargetID:   &targetID,
		Detail:     detail,
		IP:         in.IP,
		UserAgent:  in.UserAgent,
		Via:        via,
	}, nil
}

// RecordReviewAudit writes one validated review event.
func RecordReviewAudit(db *gorm.DB, in ReviewAuditInput) error {
	audit, err := in.AuditInput()
	if err != nil {
		return err
	}
	return RecordAudit(db, audit)
}

// auditSensitiveKeys covers credential-shaped fields. Chat/message payloads are
// handled separately by isSensitiveAuditKey because those field names ("content",
// "text", …) are legitimate non-sensitive metadata on unrelated actions.
var auditSensitiveKeys = map[string]struct{}{
	"password": {}, "passwd": {}, "secret": {}, "client_secret": {},
	"access_token": {}, "refresh_token": {}, "id_token": {},
	"authorization": {}, "cookie": {}, "set-cookie": {},
	"api_key": {}, "apikey": {}, "private_key": {}, "key_ciphertext": {}, "token_hash": {},
	"ciphertext": {}, "credential": {}, "credentials": {},
	"req_body": {}, "resp_body": {}, "request_body": {}, "response_body": {},
	"req_headers": {}, "resp_headers": {},
}

// chatPayloadKeys are message/prompt/body fields that must never enter an audit
// row, but only for chat/tool actions where those names really are payloads.
var chatPayloadKeys = map[string]struct{}{
	"content": {}, "contents": {}, "message": {}, "messages": {},
	"prompt": {}, "prompts": {}, "body": {}, "headers": {},
	"text": {}, "answer": {},
}

func isSensitiveAuditKey(action, key string) bool {
	k := strings.ToLower(key)
	if _, ok := auditSensitiveKeys[k]; ok {
		return true
	}
	if strings.Contains(strings.ToLower(action), "chat") {
		_, ok := chatPayloadKeys[k]
		return ok
	}
	return false
}

// SanitizeAuditDetail returns a copy of detail with sensitive fields redacted
// recursively. It never mutates the caller's map.
func SanitizeAuditDetail(action string, detail map[string]any) map[string]any {
	if detail == nil {
		return nil
	}
	out := make(map[string]any, len(detail))
	for key, value := range detail {
		if isSensitiveAuditKey(action, key) {
			out[key] = "[redacted]"
			continue
		}
		out[key] = sanitizeAuditValue(action, value)
	}
	return out
}

func sanitizeAuditValue(action string, value any) any {
	switch v := value.(type) {
	case map[string]any:
		return SanitizeAuditDetail(action, v)
	case gin.H:
		return SanitizeAuditDetail(action, map[string]any(v))
	case map[string]string:
		out := make(map[string]any, len(v))
		for key, item := range v {
			if isSensitiveAuditKey(action, key) {
				out[key] = "[redacted]"
				continue
			}
			out[key] = item
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = sanitizeAuditValue(action, item)
		}
		return out
	case []map[string]any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = SanitizeAuditDetail(action, item)
		}
		return out
	default:
		return value
	}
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
	for key, value := range SanitizeAuditDetail(in.Action, in.Detail) {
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
