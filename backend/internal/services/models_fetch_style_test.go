package services

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync"
	"testing"

	"github.com/siiway/voidswitch/internal/constants"
)

func TestDefaultModelsPath(t *testing.T) {
	tests := []struct {
		style constants.ApiStyle
		want  string
	}{
		{constants.ApiStyleAnthropic, "/models"},
		{constants.ApiStyleOpenAI, "/models"},
		{constants.ApiStyleOpenAIResponses, "/models"},
		{"", "/models"},
	}
	for _, tt := range tests {
		if got := DefaultModelsPath(tt.style); got != tt.want {
			t.Errorf("DefaultModelsPath(%q) = %q, want %q", tt.style, got, tt.want)
		}
	}
}

type seenRequest struct {
	path   string
	header http.Header
}

func modelsServer(t *testing.T) (*httptest.Server, func() seenRequest) {
	t.Helper()
	var mu sync.Mutex
	var seen seenRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = seenRequest{path: r.URL.Path, header: r.Header.Clone()}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"m1"},{"id":"m2"}]}`))
	}))
	t.Cleanup(srv.Close)
	return srv, func() seenRequest {
		mu.Lock()
		defer mu.Unlock()
		return seen
	}
}

func TestFetchUpstreamModelsAnthropicStyle(t *testing.T) {
	srv, last := modelsServer(t)
	// The base URL now carries the version, so the joined endpoint keeps /v1.
	ids, err := FetchUpstreamModels(context.Background(), srv.URL+"/v1", "", "", "sk-ant-key", "", constants.ApiStyleAnthropic)
	if err != nil {
		t.Fatalf("fetch: %v", err)
	}
	if !reflect.DeepEqual(ids, []string{"m1", "m2"}) {
		t.Fatalf("ids = %v", ids)
	}
	got := last()
	if got.path != "/v1/models" {
		t.Fatalf("path = %q, want /v1/models", got.path)
	}
	if got.header.Get("x-api-key") != "sk-ant-key" || got.header.Get("anthropic-version") != "2023-06-01" {
		t.Fatalf("anthropic headers missing: %v", got.header)
	}
	if got.header.Get("Authorization") != "" {
		t.Fatalf("Authorization must not be sent to Anthropic: %q", got.header.Get("Authorization"))
	}
}

func TestFetchUpstreamModelsOpenAIStyle(t *testing.T) {
	for _, style := range []constants.ApiStyle{constants.ApiStyleOpenAI, ""} {
		srv, last := modelsServer(t)
		if _, err := FetchUpstreamModels(context.Background(), srv.URL, "", "", "sk-oa", "", style); err != nil {
			t.Fatalf("fetch (%q): %v", style, err)
		}
		got := last()
		if got.path != "/models" {
			t.Fatalf("path = %q, want /models", got.path)
		}
		if got.header.Get("Authorization") != "Bearer sk-oa" {
			t.Fatalf("Authorization = %q", got.header.Get("Authorization"))
		}
		if got.header.Get("x-api-key") != "" || got.header.Get("anthropic-version") != "" {
			t.Fatalf("anthropic headers leaked into an OpenAI-style call: %v", got.header)
		}
	}
}

func TestFetchUpstreamModelsExplicitPathWinsOverStyleDefault(t *testing.T) {
	srv, last := modelsServer(t)
	if _, err := FetchUpstreamModels(context.Background(), srv.URL, "", "/custom/list", "k", "", constants.ApiStyleAnthropic); err != nil {
		t.Fatal(err)
	}
	if got := last(); got.path != "/custom/list" || got.header.Get("x-api-key") != "k" {
		t.Fatalf("seen = %+v", got)
	}
}

func TestFetchUpstreamModelsNoTokenSendsNoCredential(t *testing.T) {
	srv, last := modelsServer(t)
	if _, err := FetchUpstreamModels(context.Background(), srv.URL, "", "", "", "", constants.ApiStyleAnthropic); err != nil {
		t.Fatal(err)
	}
	got := last().header
	if got.Get("x-api-key") != "" || got.Get("Authorization") != "" || got.Get("anthropic-version") != "" {
		t.Fatalf("no token means no credential headers: %v", got)
	}
}

func TestFetchUpstreamModelsLogRedactsPerStyle(t *testing.T) {
	tests := []struct {
		style   constants.ApiStyle
		present string
		absent  string
	}{
		{constants.ApiStyleAnthropic, "x-api-key", "authorization"},
		{constants.ApiStyleOpenAI, "authorization", "x-api-key"},
	}
	for _, tt := range tests {
		srv, _ := modelsServer(t)
		var calls []InternalCall
		previous := RecordInternalCall
		RecordInternalCall = func(c InternalCall) { calls = append(calls, c) }
		if _, err := FetchUpstreamModels(context.Background(), srv.URL, "", "", "super-secret", "", tt.style); err != nil {
			RecordInternalCall = previous
			t.Fatal(err)
		}
		RecordInternalCall = previous
		if len(calls) != 1 {
			t.Fatalf("calls = %d", len(calls))
		}
		h := calls[0].ReqHeaders
		if h[tt.present] != "<redacted>" {
			t.Fatalf("%s: want %s redacted in %v", tt.style, tt.present, h)
		}
		if _, ok := h[tt.absent]; ok {
			t.Fatalf("%s: %s should not be logged: %v", tt.style, tt.absent, h)
		}
		for _, v := range h {
			if v == "super-secret" {
				t.Fatalf("credential leaked into the log: %v", h)
			}
		}
	}
}
