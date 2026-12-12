package handlers

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func TestAuditCredentialSnapshot(t *testing.T) {
	app, raw := platformTestApp(t, "admin", []string{"read"})
	var key database.PlatformAPIKey
	if err := app.GDB.First(&key).Error; err != nil {
		t.Fatal(err)
	}
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Set(core.CtxPlatformKey, &core.PlatformCredential{Key: &key, Fingerprint: key.KeyPrefix})
	detail := map[string]any{"platform_api_key": map[string]any{"key_hash": "forged"}}
	if err := app.audit(c, core.AuditInput{Action: "test", ActorSub: strPtr("sub-test"), Detail: detail}); err != nil {
		t.Fatal(err)
	}
	var row database.AuditLog
	if err := app.GDB.Select("id", "detail", "credential", "actor_sub").First(&row).Error; err != nil {
		t.Fatal(err)
	}
	view := toAuditLogView(&row)
	if view.CredentialKey == nil || view.CredentialKey.ID != key.ID || view.CredentialKey.Name != key.Name || view.CredentialKey.Fingerprint != core.PlatformKeyFingerprint(raw) {
		t.Fatalf("unexpected snapshot: %+v", view.CredentialKey)
	}
	encoded, err := json.Marshal(view)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{raw, key.KeyHash, "key_hash", "forged"} {
		if strings.Contains(string(encoded), secret) || strings.Contains(string(row.Detail), secret) {
			t.Fatalf("audit contains secret %q", secret)
		}
	}
	if _, exists := detail["via"]; exists {
		t.Fatal("audit mutated caller detail")
	}
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("id = ?", key.ID).Updates(map[string]any{"name": "renamed", "key_prefix": "rotated"}).Error; err != nil {
		t.Fatal(err)
	}
	items := []auditLogView{view}
	if err := app.enrichAuditCredentials(items); err != nil {
		t.Fatal(err)
	}
	if items[0].CredentialKey.Name != key.Name || items[0].CredentialKey.Fingerprint != *row.Credential {
		t.Fatal("rotation changed snapshot")
	}
}

func TestAuditCredentialLegacyLookup(t *testing.T) {
	app, raw := platformTestApp(t, "admin", []string{"read"})
	fingerprint := core.PlatformKeyFingerprint(raw)
	items := []auditLogView{
		{Credential: &fingerprint, ActorSub: strPtr("sub-test")},
		{Credential: &fingerprint, ActorSub: strPtr("other")},
		{Credential: strPtr("vsapi-deleted"), ActorSub: strPtr("sub-test")},
		{},
	}
	if err := app.enrichAuditCredentials(items); err != nil {
		t.Fatal(err)
	}
	if items[0].CredentialKey == nil {
		t.Fatal("existing key was not resolved")
	}
	for i := 1; i < len(items); i++ {
		if items[i].CredentialKey != nil {
			t.Fatalf("unexpected attribution for row %d", i)
		}
	}
	if err := app.GDB.Model(&database.PlatformAPIKey{}).Where("key_prefix = ?", fingerprint).Update("key_prefix", "rotated").Error; err != nil {
		t.Fatal(err)
	}
	items[0].CredentialKey = nil
	if err := app.enrichAuditCredentials(items); err != nil {
		t.Fatal(err)
	}
	if items[0].CredentialKey != nil {
		t.Fatal("rotated legacy fingerprint was incorrectly resolved")
	}
}

func TestAuditBrowserHasNoCredentialMetadata(t *testing.T) {
	view := toAuditLogView(&database.AuditLog{Detail: database.JSONOf(map[string]any{
		core.AuditPlatformKeyDetail: core.AuditPlatformKey{ID: 1, Name: "forged", Fingerprint: "vsapi-forged"},
	})})
	if view.Credential != nil || view.CredentialKey != nil || string(view.Detail) != "{}" {
		t.Fatalf("browser contains credential metadata: %+v", view)
	}
}
