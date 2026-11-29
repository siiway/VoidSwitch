package services

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

func loadPolicySettings(t *testing.T, values map[string]any) {
	t.Helper()
	dsn := fmt.Sprintf("file:policy-int-%d?mode=memory&cache=shared", time.Now().UnixNano())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&database.Setting{}); err != nil {
		t.Fatal(err)
	}
	db.Where("1 = 1").Delete(&database.Setting{})
	for k, v := range values {
		if err := db.Create(&database.Setting{Key: k, Value: database.JSONOf(v)}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := LoadSettings(db); err != nil {
		t.Fatal(err)
	}
}

// TestInternalAccessDefaults pins the shipped split: an admin may see the rows
// (the failure reason is the daily operational question) while the captured
// request/response detail stays with (co-)owners.
func TestInternalAccessDefaults(t *testing.T) {
	loadPolicySettings(t, nil)
	read, debug := InternalAccessTiers()
	if read != LogAccessAdmin || debug != LogAccessOwner {
		t.Fatalf("defaults = %q/%q, want %q/%q", read, debug, LogAccessAdmin, LogAccessOwner)
	}
	if got := LogAccessTier(LogLevelInternal); got != LogAccessAdmin {
		t.Fatalf("LogAccessTier(internal) = %q, want %q", got, LogAccessAdmin)
	}
}

// TestInternalAccessOverrides proves both tiers come from the setting (case and
// whitespace tolerant) and that junk falls back to the default.
func TestInternalAccessOverrides(t *testing.T) {
	loadPolicySettings(t, map[string]any{
		"log_internal_access": map[string]any{"read": " b ", "debug": "a"},
	})
	read, debug := InternalAccessTiers()
	if read != LogAccessRoleGroupAdmin || debug != LogAccessUser {
		t.Fatalf("overrides = %q/%q, want B/A", read, debug)
	}

	loadPolicySettings(t, map[string]any{
		"log_internal_access": map[string]any{"read": "nonsense", "debug": 3},
	})
	read, debug = InternalAccessTiers()
	if read != LogAccessAdmin || debug != LogAccessOwner {
		t.Fatalf("junk values must fall back to the defaults, got %q/%q", read, debug)
	}
}

// TestInternalLevelIsClamped proves the new level survives the clamp the four
// client levels use, and that it is not mistaken for one of them.
func TestInternalLevelIsClamped(t *testing.T) {
	if got := ClampLogLevel(LogLevelInternal); got != LogLevelInternal {
		t.Fatalf("ClampLogLevel(internal) = %d, want %d", got, LogLevelInternal)
	}
	if got := ClampLogLevel(LogLevelInternal + 10); got != LogLevelError {
		t.Fatalf("ClampLogLevel(beyond internal) = %d, want %d", got, LogLevelError)
	}
	if !IsInternalLevel(LogLevelInternal) || IsInternalLevel(LogLevelBodies) {
		t.Fatal("IsInternalLevel must be true for level 5 only")
	}
}

// TestFetchUpstreamModelsRecordsCall proves the catalog fetch produces a log
// event carrying the provider attribution and the ids, with the credential kept
// out of the stored headers.
func TestFetchUpstreamModelsRecordsCall(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-key" {
			t.Errorf("upstream did not receive the credential: %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"a"},{"id":"b"}]}`))
	}))
	defer srv.Close()

	var calls []InternalCall
	previous := RecordInternalCall
	RecordInternalCall = func(c InternalCall) { calls = append(calls, c) }
	t.Cleanup(func() { RecordInternalCall = previous })

	ctx := WithInternalScope(context.Background(), 7, "acme", 3, "sub-owner")
	ids, err := FetchUpstreamModels(ctx, srv.URL, http.MethodGet, "/models", "secret-key", "", "")
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	if len(ids) != 2 {
		t.Fatalf("ids = %v, want two", ids)
	}
	if len(calls) != 1 {
		t.Fatalf("logged %d calls, want 1", len(calls))
	}
	got := calls[0]
	if got.Model != "<fetch-provider-models>" {
		t.Fatalf("model = %q", got.Model)
	}
	if got.ProviderID != 7 || got.ProviderName != "acme" || got.KeyID != 3 || got.UserSub != "sub-owner" {
		t.Fatalf("attribution lost: %+v", got)
	}
	if got.ReqHeaders["authorization"] != "<redacted>" {
		t.Fatalf("the credential must not be copied into the log: %v", got.ReqHeaders)
	}
	for _, v := range got.ReqHeaders {
		if v == "secret-key" {
			t.Fatal("the credential leaked into the recorded headers")
		}
	}
	body, ok := got.RespBody.(map[string]any)
	if !ok {
		t.Fatalf("response projection = %T", got.RespBody)
	}
	if _, ok := body["models"].([]string); !ok {
		t.Fatalf("response projection lost the ids: %v", body)
	}
	if got.StatusCode != http.StatusOK || got.Error != "" {
		t.Fatalf("status = %d, error = %q", got.StatusCode, got.Error)
	}
}

// TestFetchUpstreamModelsRecordsFailure proves a rejected fetch still leaves a
// row, with the upstream's status and the redacted body as the reason.
func TestFetchUpstreamModelsRecordsFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"bad key secret-key"}`))
	}))
	defer srv.Close()

	var calls []InternalCall
	previous := RecordInternalCall
	RecordInternalCall = func(c InternalCall) { calls = append(calls, c) }
	t.Cleanup(func() { RecordInternalCall = previous })

	if _, err := FetchUpstreamModels(context.Background(), srv.URL, "", "", "secret-key", "", ""); err == nil {
		t.Fatal("a 401 must fail")
	}
	if len(calls) != 1 {
		t.Fatalf("logged %d calls, want 1", len(calls))
	}
	if calls[0].StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", calls[0].StatusCode)
	}
	body, _ := calls[0].RespBody.(map[string]any)
	summary, _ := body["error"].(string)
	if summary == "" {
		t.Fatalf("the failure reason is missing: %v", body)
	}
	for _, v := range calls[0].ReqHeaders {
		if v == "secret-key" {
			t.Fatal("the credential leaked into the recorded headers")
		}
	}
}

// TestOAuthBodyRedaction pins what a token call may store: the grant type and
// scopes, never the code, verifier or refresh token.
func TestOAuthBodyRedaction(t *testing.T) {
	got := redactedOAuthBody(map[string]any{
		"grant_type": "refresh_token", "refresh_token": "rt-secret",
		"client_id": "cid", "code_verifier": "v", "scope": "a b",
	})
	if got["grant_type"] != "refresh_token" || got["scope"] != "a b" || got["client_id"] != "cid" {
		t.Fatalf("projection lost the safe fields: %v", got)
	}
	for _, leaked := range []string{"refresh_token", "code_verifier"} {
		if _, ok := got[leaked]; ok {
			t.Fatalf("%s must not be stored: %v", leaked, got)
		}
	}

	resp := redactedOAuthResponse(200, map[string]any{
		"access_token": "at", "refresh_token": "rt", "expires_in": 3600, "scope": "x",
	})
	if resp["access_token"] != "<redacted>" || resp["refresh_token"] != "<redacted>" {
		t.Fatalf("tokens must be redacted: %v", resp)
	}
	if resp["expires_in"] != 3600 || resp["scope"] != "x" {
		t.Fatalf("metadata lost: %v", resp)
	}
}
