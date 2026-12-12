package handlers

import "testing"

// The `redirect` of `/api/auth/login` is echoed back to the browser after the
// OAuth round trip, so only a path inside the app may be carried. Anything
// that could name another origin is dropped to "no redirect".

func TestSafeAfterLogin(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		// The bare flag of older frontends: sign in, then the dashboard.
		{"1", ""},
		{"true", ""},
		{"/logs?tab=audit&token_id=42", "/logs?tab=audit&token_id=42"},
		{"/models", "/models"},
		// Another site, by scheme-relative URL, an absolute URL, or a
		// backslash some browsers read as a slash.
		{"//evil.example", ""},
		{"/\\evil.example", ""},
		{"https://evil.example/", ""},
		{"javascript:alert(1)", ""},
		{"//evil.example/%0a", ""},
		// Control characters that could break a header or a location.
		{"/logs\r\nLocation: https://evil.example", ""},
		{"/ok\n", ""},
		// Not a path at all.
		{"logs", ""},
		{"dashboard", ""},
	}
	for _, c := range cases {
		if got := safeAfterLogin(c.in); got != c.want {
			t.Errorf("safeAfterLogin(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestSafeAfterLoginDropsOversized(t *testing.T) {
	long := "/"
	for i := 0; i < 600; i++ {
		long += "a"
	}
	if got := safeAfterLogin(long); got != "" {
		t.Errorf("an oversized target was kept: %d chars", len(got))
	}
}
