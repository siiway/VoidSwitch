package handlers

import "testing"

func TestNormalizeDocsURLKeepsTrailingSlash(t *testing.T) {
	got, ok := normalizeDocsURL(" https://docs.example.org/vs ")
	if !ok || got != "https://docs.example.org/vs/" {
		t.Fatalf("got %q (ok=%v), want https://docs.example.org/vs/", got, ok)
	}
}

func TestNormalizeDocsURLBlankRestoresDefault(t *testing.T) {
	for _, in := range []string{"", "   "} {
		got, ok := normalizeDocsURL(in)
		if !ok || got != defaultDocsURL {
			t.Fatalf("blank %q -> %q (ok=%v), want default", in, got, ok)
		}
	}
}

func TestNormalizeDocsURLRejectsUnsafeValues(t *testing.T) {
	for _, in := range []string{
		"javascript:alert(1)",
		"ftp://docs.example.org/",
		"https://",
		"https://user:secret@docs.example.org/",
		"https://docs.example.org/?a=1",
		"https://docs.example.org/#frag",
	} {
		if got, ok := normalizeDocsURL(in); ok {
			t.Fatalf("%q was accepted as %q", in, got)
		}
	}
}

func TestNormalizeDocsURLRejectsNonString(t *testing.T) {
	if _, ok := normalizeDocsURL(42); ok {
		t.Fatal("a non-string value must be rejected")
	}
}
