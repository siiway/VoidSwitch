package core

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestReviewAuditInputValidationAndRedaction(t *testing.T) {
	sub := "reviewer"
	base := ReviewAuditInput{
		Action: "request_log.review", ActorSub: &sub, TargetUserID: 7,
		ConversationID: 11, MessageID: 12, RunID: 13, RequestLogID: 99,
		Source: "request_log", Path: "/logs/requests/:id", Result: "success",
		Via: "chat",
	}
	in, err := base.AuditInput()
	if err != nil {
		t.Fatal(err)
	}
	if in.Action != "request_log.review" || in.TargetType == nil || *in.TargetType != "user" || *in.TargetID != "7" {
		t.Fatalf("review audit input = %+v", in)
	}
	raw, _ := json.Marshal(in.Detail)
	if in.Via != "chat" {
		t.Fatalf("via = %q", in.Via)
	}
	for _, want := range []string{`"request_log_id":99`, `"conversation_id":11`, `"message_id":12`, `"run_id":13`, `"result":"success"`} {
		if !strings.Contains(string(raw), want) {
			t.Fatalf("detail %s missing %s", raw, want)
		}
	}
	missing := base
	missing.ActorSub = nil
	if _, err := missing.AuditInput(); err == nil {
		t.Fatal("missing actor accepted")
	}
	bad := base
	bad.Result = "unknown"
	if _, err := bad.AuditInput(); err == nil {
		t.Fatal("unknown result accepted")
	}
	sanitized := SanitizeAuditDetail("chat.tool.requested", map[string]any{
		"content": "secret message", "prompt": "secret prompt", "api_key": "vs-secret", "nested": map[string]any{"text": "x", "keep": "ok"},
	})
	encoded, _ := json.Marshal(sanitized)
	if strings.Contains(string(encoded), "secret") || strings.Contains(string(encoded), "vs-") {
		t.Fatalf("sanitized detail leaked: %s", encoded)
	}
	if !strings.Contains(string(encoded), `"keep":"ok"`) {
		t.Fatalf("non-sensitive detail dropped: %s", encoded)
	}
}

func TestSanitizeAuditDetailNestedChatStructures(t *testing.T) {
	nestedGin := gin.H{
		"content": "gin secret",
		"keep":    "gin ok",
		"deep":    gin.H{"prompt": "deep secret", "nested": []any{gin.H{"text": "list secret", "keep": "list ok"}}},
	}
	rows := []map[string]any{
		{"content": "row secret", "keep": "row ok", "api_key": "vs-row"},
		{"entries": []map[string]any{{"body": "inner secret", "keep": "inner ok"}}},
	}
	detail := map[string]any{
		"content": "top secret",
		"gin":     nestedGin,
		"rows":    rows,
		"meta":    map[string]string{"text": "meta secret", "keep": "meta ok"},
	}
	sanitized := SanitizeAuditDetail("chat.message.created", detail)
	encoded, _ := json.Marshal(sanitized)
	text := string(encoded)
	for _, leaked := range []string{"secret", "vs-"} {
		if strings.Contains(text, leaked) {
			t.Fatalf("sanitized detail leaked %q: %s", leaked, text)
		}
	}
	for _, want := range []string{
		`"keep":"gin ok"`, `"keep":"list ok"`, `"keep":"row ok"`, `"keep":"inner ok"`, `"keep":"meta ok"`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("non-sensitive detail dropped %s: %s", want, text)
		}
	}
	if detail["content"] != "top secret" || nestedGin["content"] != "gin secret" || rows[0]["content"] != "row secret" {
		t.Fatal("SanitizeAuditDetail mutated caller input")
	}
	nonChat := SanitizeAuditDetail("provider.updated", map[string]any{
		"content": "kept", "gin": gin.H{"text": "kept"}, "rows": []map[string]any{{"message": "kept"}},
	})
	nonChatEncoded, _ := json.Marshal(nonChat)
	if strings.Contains(string(nonChatEncoded), "redacted") || !strings.Contains(string(nonChatEncoded), `"content":"kept"`) {
		t.Fatalf("non-chat payload keys redacted: %s", nonChatEncoded)
	}
}
