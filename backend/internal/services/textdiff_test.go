package services

import (
	"strings"
	"testing"
)

func TestUnifiedDiff(t *testing.T) {
	old := "a\nb\nc\nd\ne\nf\ng\n"
	nw := "a\nb\nc\nd\nE\nf\ng\nh\n"
	diff := UnifiedDiff("x", "y", old, nw)
	if !strings.HasPrefix(diff, "--- a/x\n+++ b/y\n") {
		t.Fatalf("header: %q", diff)
	}
	if !strings.Contains(diff, "-e") || !strings.Contains(diff, "+E") || !strings.Contains(diff, "+h") {
		t.Fatalf("diff missing changes:\n%s", diff)
	}
	if !strings.Contains(diff, "@@") {
		t.Fatalf("diff missing hunk header:\n%s", diff)
	}
	if UnifiedDiff("x", "y", old, old) != "" {
		t.Fatal("identical text should produce empty diff")
	}
	// Re-apply the diff lines: the '+' lines contain the new text.
	var got []string
	for _, l := range strings.Split(diff, "\n") {
		if strings.HasPrefix(l, "+") && !strings.HasPrefix(l, "+++") {
			got = append(got, l[1:])
		}
	}
	if !strings.Contains(strings.Join(got, "\n"), "E") {
		t.Fatalf("reconstructed: %v", got)
	}
}

func reconstruct(diff string) string {
	var out []string
	for _, l := range strings.Split(diff, "\n") {
		if strings.HasPrefix(l, "+") && !strings.HasPrefix(l, "+++") {
			out = append(out, l[1:])
		} else if strings.HasPrefix(l, " ") {
			out = append(out, l[1:])
		}
	}
	if len(out) == 0 {
		return ""
	}
	return strings.Join(out, "\n") + "\n"
}

func TestUnifiedDiffReconstructs(t *testing.T) {
	cases := [][2]string{
		{"a\nb\nc\n", "a\nb\nc\nd\n"},
		{"a\nb\nc\n", "a\nc\n"},
		{"x\ny\n", "y\nx\n"},
		{"", "a\nb\n"},
		{"a\nb\n", ""},
		{"one\ntwo\nthree\nfour\n", "one\nTWO\nthree\nfour\nfive\n"},
	}
	for _, c := range cases {
		d := UnifiedDiff("old", "new", c[0], c[1])
		if d == "" && c[0] != c[1] {
			t.Fatalf("empty diff for %q -> %q", c[0], c[1])
		}
		if d != "" && reconstruct(d) != c[1] {
			t.Fatalf("reconstruct %q -> %q = %q\n%s", c[0], c[1], reconstruct(d), d)
		}
	}
}
