package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func callRevealSearch(t *testing.T, app *App, actor *database.User, body string) *httptest.ResponseRecorder {
	t.Helper()
	router := gin.New()
	admin := router.Group("/api/admin")
	admin.Use(func(c *gin.Context) {
		if actor != nil {
			c.Set(core.CtxUser, &core.UserView{User: actor, Role: actor.Role})
		}
		c.Next()
	})
	RegisterRevealRoutes(admin, app)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/admin/reveal/key", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(response, request)
	return response
}

func TestRevealPlatformSearchOwnershipAndNoSecrets(t *testing.T) {
	for _, query := range []string{"vsapi-admin-user", "vsapi-ab…cdef", "vsapi-abc*", "vsapi-abc…", "vsapi-abc..."} {
		t.Run(query, func(t *testing.T) {
			app, owner, admin, key := platformAdminApp(t)
			if query == "vsapi-ab…cdef" {
				if err := app.GDB.Model(&key).Update("key_prefix", query).Error; err != nil {
					t.Fatalf("set displayed fingerprint: %v", err)
				}
			}
			nickname := "Platform key owner"
			if err := app.GDB.Model(&admin).Update("name", nickname).Error; err != nil {
				t.Fatalf("set owner nickname: %v", err)
			}
			payload, err := json.Marshal(map[string]string{"scope": "platform", "key": " " + query + " "})
			if err != nil {
				t.Fatalf("encode search: %v", err)
			}
			response := callRevealSearch(t, app, &owner, string(payload))
			if response.Code != http.StatusOK {
				t.Fatalf("status %d: %s", response.Code, response.Body.String())
			}
			var result map[string][]map[string]json.RawMessage
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatalf("decode search: %v", err)
			}
			if len(result["platform_matches"]) != 1 || len(result["provider_matches"]) != 0 || len(result["token_matches"]) != 0 {
				t.Fatalf("unexpected matches: %s", response.Body.String())
			}
			match := result["platform_matches"][0]
			want := map[string]any{
				"key_id": key.ID, "name": key.Name, "owner_id": admin.ID,
				"owner_name": *admin.Username, "owner_nickname": nickname, "enabled": key.Enabled,
			}
			for field, value := range want {
				encoded, err := json.Marshal(value)
				if err != nil {
					t.Fatalf("encode expected %s: %v", field, err)
				}
				if string(match[field]) != string(encoded) {
					t.Errorf("%s = %s, want %s", field, match[field], encoded)
				}
			}
			var expiresAt time.Time
			if err := json.Unmarshal(match["expires_at"], &expiresAt); err != nil || !expiresAt.Equal(*key.ExpiresAt) {
				t.Errorf("expiry = %s, want %s: %v", match["expires_at"], key.ExpiresAt, err)
			}
			if len(match) != 7 {
				t.Errorf("unexpected response fields: %s", response.Body.String())
			}
			for _, secret := range []string{"vsapi-admin-user", key.KeyHash, "key_hash", "key_prefix", "ciphertext"} {
				if strings.Contains(response.Body.String(), secret) {
					t.Errorf("response exposed secret or internal field %q", secret)
				}
			}
			var auditDetails []string
			if err := app.GDB.Model(&database.AuditLog{}).Where("action = ?", "key.search_reveal").Pluck("detail", &auditDetails).Error; err != nil {
				t.Fatalf("read audit details: %v", err)
			}
			if len(auditDetails) != 1 {
				t.Fatalf("audit count = %d, want 1", len(auditDetails))
			}
			var detail map[string]any
			if err := json.Unmarshal([]byte(auditDetails[0]), &detail); err != nil {
				t.Fatalf("decode audit details: %v", err)
			}
			if detail["scope"] != "platform" || detail["platform_matches"] != float64(1) {
				t.Errorf("unexpected audit detail: %v", detail)
			}
			if strings.Contains(auditDetails[0], query) || strings.Contains(auditDetails[0], key.KeyHash) {
				t.Fatal("audit detail contains searched secret")
			}
		})
	}
}

func TestRevealPlatformSearchNoMatches(t *testing.T) {
	app, owner, _, _ := platformAdminApp(t)
	for _, query := range []string{"vsapi-not-present", "vsapi-missing*", "vsapi-abc", "*", "…", "vsapi-%*", "vsapi-_*", "vsapi-!*"} {
		t.Run(query, func(t *testing.T) {
			payload, err := json.Marshal(map[string]string{"scope": "platform", "key": query})
			if err != nil {
				t.Fatalf("encode search: %v", err)
			}
			response := callRevealSearch(t, app, &owner, string(payload))
			if response.Code != http.StatusOK {
				t.Fatalf("status %d: %s", response.Code, response.Body.String())
			}
			var result map[string][]json.RawMessage
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatalf("decode search: %v", err)
			}
			for _, field := range []string{"platform_matches", "provider_matches", "token_matches"} {
				if matches, ok := result[field]; !ok || matches == nil || len(matches) != 0 {
					t.Errorf("%s must be an empty array: %s", field, response.Body.String())
				}
			}
		})
	}
}

func TestRevealPlatformSearchOwnerRestriction(t *testing.T) {
	for _, test := range []struct {
		role   string
		status int
	}{
		{role: "owner", status: http.StatusOK},
		{role: "co-owner", status: http.StatusOK},
		{role: "admin", status: http.StatusForbidden},
		{role: "member", status: http.StatusForbidden},
		{role: "anonymous", status: http.StatusUnauthorized},
	} {
		t.Run(test.role, func(t *testing.T) {
			app, owner, _, _ := platformAdminApp(t)
			actor := &owner
			actor.Role = test.role
			if test.role == "anonymous" {
				actor = nil
			}
			response := callRevealSearch(t, app, actor, `{"scope":"platform","key":"vsapi-admin-user"}`)
			if response.Code != test.status {
				t.Fatalf("status %d, want %d: %s", response.Code, test.status, response.Body.String())
			}
			if test.status != http.StatusOK {
				if strings.Contains(response.Body.String(), "platform_matches") || strings.Contains(response.Body.String(), "admin-key") {
					t.Fatal("unauthorized response disclosed key ownership")
				}
				var count int64
				if err := app.GDB.Model(&database.AuditLog{}).Where("action = ?", "key.search_reveal").Count(&count).Error; err != nil {
					t.Fatalf("count audits: %v", err)
				}
				if count != 0 {
					t.Fatal("unauthorized request reached reveal handler")
				}
			}
		})
	}
}

func TestRevealPlatformSearchInvalidPayload(t *testing.T) {
	app, owner, _, _ := platformAdminApp(t)
	for _, test := range []struct {
		body   string
		status int
	}{
		{body: `{`, status: http.StatusUnprocessableEntity},
		{body: `{"scope":"platform","key":" "}`, status: http.StatusBadRequest},
		{body: `{"scope":"invalid","key":"vsapi-admin-user"}`, status: http.StatusBadRequest},
	} {
		t.Run(test.body, func(t *testing.T) {
			response := callRevealSearch(t, app, &owner, test.body)
			if response.Code != test.status {
				t.Fatalf("status %d, want %d: %s", response.Code, test.status, response.Body.String())
			}
		})
	}
}
