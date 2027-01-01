package services

import (
	"context"
	"errors"
	"fmt"
	"testing"
)

func TestClassifyCancelSource(t *testing.T) {
	cases := []struct {
		name string
		err  error
		srv  bool
		want string
	}{
		{"nil", nil, false, ""},
		{"client cancel", fmt.Errorf("all upstreams failed: %w", context.Canceled), false, "client"},
		{"server cancel", context.Canceled, true, "server"},
		{"deadline", fmt.Errorf("wrapped: %w", context.DeadlineExceeded), false, "server"},
		{"other", errors.New("boom"), false, ""},
	}
	for _, tc := range cases {
		if got := classifyCancelSource(tc.err, tc.srv); got != tc.want {
			t.Fatalf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestRedactProxyURL(t *testing.T) {
	in := "http://user:hunter2@10.0.0.5:3128"
	got := RedactProxyURL(&in)
	if got == nil || *got != "http://10.0.0.5:3128" {
		t.Fatalf("redacted = %v", got)
	}
	if RedactProxyURL(nil) != nil {
		t.Fatal("nil proxy should stay nil")
	}
}
