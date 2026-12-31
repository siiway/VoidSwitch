package handlers

import (
	"errors"
	"net/http"
	"testing"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/services"
)

// failingDispatcher simulates a dispatcher whose Do() fails, optionally after
// an upstream answered a status.
type failingDispatcher struct {
	res    *services.DispatchResult
	err    error
	status int
}

func (f failingDispatcher) Do() (*services.DispatchResult, error) { return f.res, f.err }
func (f failingDispatcher) Attempts() []*services.AttemptRecord   { return nil }
func (f failingDispatcher) LastUpstreamStatus() int               { return f.status }

// An upstream that answered with an error keeps its own status: the client
// must see the provider's 400/429 rather than a gateway-generated 543.
func TestFailureStatusCodePassesUpstreamThrough(t *testing.T) {
	for _, status := range []int{400, 401, 403, 404, 429, 500, 502, 503} {
		disp := failingDispatcher{err: errors.New("upstream returned it"), status: status}
		if got := failureStatusCode(disp, ""); got != status {
			t.Fatalf("status %d: gateway returned %d", status, got)
		}
		if got := failureStatusCode(disp, constants.OpenCodeClientHint); got != status {
			t.Fatalf("status %d (opencode): gateway returned %d", status, got)
		}
	}
}

// A failure with no upstream response (network error, no usable key, …) is a
// gateway error: 543 for the OpenCode plugin, 502 for everybody else.
func TestFailureStatusCodeNoUpstreamResponse(t *testing.T) {
	disp := failingDispatcher{err: errors.New("dial tcp: connection refused")}
	if got := failureStatusCode(disp, ""); got != http.StatusBadGateway {
		t.Fatalf("standard client got %d, want 502", got)
	}
	if got := failureStatusCode(disp, constants.OpenCodeClientHint); got != constants.UpstreamUnavailable {
		t.Fatalf("opencode got %d, want 543", got)
	}
}
