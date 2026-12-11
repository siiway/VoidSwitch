package services

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// An agent-routed OAuth exchange keeps the overall deadline: a server that
// never answers within the timeout must fail the call instead of hanging.
func TestSendViaEgressAgentDeadline(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(5 * time.Second)
		w.Write([]byte("late"))
	}))
	t.Cleanup(srv.Close)

	start := time.Now()
	_, err := SendViaEgress(context.Background(),
		Egress{NodeKind: "agent", AgentURL: srv.URL},
		http.MethodPost, "https://upstream.example/token", nil, nil, 300*time.Millisecond)
	if err == nil {
		t.Fatal("expected a deadline error, got a response")
	}
	if !strings.Contains(err.Error(), "context deadline exceeded") {
		t.Fatalf("err = %v, want context deadline exceeded", err)
	}
	// The deadline itself is 300ms; the generous ceiling only absorbs
	// scheduling jitter on a loaded machine.
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("call took %v, the timeout did not apply", elapsed)
	}
}

// The deadline held by SendViaEgress ends with the body close: a server that
// answers headers but hangs mid-body produces a read error on Close-time
// cancellation rather than leaking the timer.
func TestSendViaEgressAgentBodyCloseCancels(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		time.Sleep(5 * time.Second)
		w.Write([]byte("late"))
	}))
	t.Cleanup(srv.Close)

	resp, err := SendViaEgress(context.Background(),
		Egress{NodeKind: "agent", AgentURL: srv.URL},
		http.MethodPost, "https://upstream.example/stream", nil, nil, 300*time.Millisecond)
	if err != nil {
		t.Fatalf("headers should arrive in time: %v", err)
	}
	_, rerr := io.ReadAll(resp.Body)
	if rerr == nil {
		t.Fatal("body read must fail once the deadline fires")
	}
	_ = resp.Body.Close()
}

// SendThroughAgent bounds connect + response headers only: a normal answer is
// returned even though the body was still streaming when a naive client
// Timeout would have cut it.
func TestSendThroughAgentSucceedsWithStreamingBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-VS-Upstream-URL", r.Header.Get("X-VS-Upstream-URL"))
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		for i := 0; i < 3; i++ {
			w.Write([]byte("data: chunk\n\n"))
			w.(http.Flusher).Flush()
			time.Sleep(200 * time.Millisecond)
		}
	}))
	t.Cleanup(srv.Close)

	resp, err := SendThroughAgent(context.Background(),
		Egress{NodeKind: "agent", AgentURL: srv.URL, AgentToken: "tok"},
		http.MethodPost, "https://upstream.example/v1/chat/completions",
		nil, nil, 250*time.Millisecond)
	if err != nil {
		t.Fatalf("no client Timeout should cut a slow body: %v", err)
	}
	defer resp.Body.Close()
	body, rerr := io.ReadAll(resp.Body)
	if rerr != nil {
		t.Fatalf("read body: %v", rerr)
	}
	if strings.Count(string(body), "data: chunk") != 3 {
		t.Fatalf("body = %q, want all three streamed chunks", body)
	}
	if got := resp.Request.Header.Get("X-VS-Upstream-URL"); got != "https://upstream.example/v1/chat/completions" {
		t.Fatalf("upstream url header = %q", got)
	}
}

// A server that never answers must hit ResponseHeaderTimeout instead of the
// old whole-request client Timeout semantics.
func TestSendThroughAgentResponseHeaderTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(5 * time.Second)
	}))
	t.Cleanup(srv.Close)

	start := time.Now()
	_, err := SendThroughAgent(context.Background(),
		Egress{NodeKind: "agent", AgentURL: srv.URL},
		http.MethodPost, "https://upstream.example/v1/chat/completions", nil, nil, 300*time.Millisecond)
	if err == nil {
		t.Fatal("expected a header timeout error")
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("call took %v, ResponseHeaderTimeout did not apply", elapsed)
	}
}
