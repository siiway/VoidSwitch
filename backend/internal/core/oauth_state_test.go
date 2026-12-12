package core

import "testing"

// The OAuth state carries the page to return to after signing in. It is signed
// with the rest of the state: the value comes back from the identity provider's
// round trip and is followed by the browser, so it must not be forgeable.

func TestOAuthStateRoundTripsRedirect(t *testing.T) {
	state, err := CreateOAuthState("secret", "verifier-123", "/logs?tab=audit", 30)
	if err != nil {
		t.Fatalf("create state: %v", err)
	}
	got, err := DecodeOAuthState(state, "secret")
	if err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if got.Verifier != "verifier-123" {
		t.Errorf("verifier = %q, want %q", got.Verifier, "verifier-123")
	}
	if got.Redirect != "/logs?tab=audit" {
		t.Errorf("redirect = %q, want %q", got.Redirect, "/logs?tab=audit")
	}
}

func TestOAuthStateWithoutRedirect(t *testing.T) {
	state, err := CreateOAuthState("secret", "verifier", "", 30)
	if err != nil {
		t.Fatalf("create state: %v", err)
	}
	got, err := DecodeOAuthState(state, "secret")
	if err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if got.Redirect != "" {
		t.Errorf("redirect = %q, want empty", got.Redirect)
	}
}

func TestOAuthStateRejectsTampering(t *testing.T) {
	state, err := CreateOAuthState("secret", "verifier", "/dashboard", 30)
	if err != nil {
		t.Fatalf("create state: %v", err)
	}
	// Signed with another key: the redirect can't have been rewritten without
	// invalidating the signature.
	if _, err := DecodeOAuthState(state, "other-secret"); err == nil {
		t.Fatal("a state signed with another secret decoded without error")
	}
}

func TestOAuthStateDropsOversizedRedirect(t *testing.T) {
	long := "/"
	for i := 0; i < 600; i++ {
		long += "a"
	}
	state, err := CreateOAuthState("secret", "verifier", long, 30)
	if err != nil {
		t.Fatalf("create state: %v", err)
	}
	got, err := DecodeOAuthState(state, "secret")
	if err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if got.Redirect != "" {
		t.Errorf("an oversized redirect was carried; want it dropped")
	}
}
