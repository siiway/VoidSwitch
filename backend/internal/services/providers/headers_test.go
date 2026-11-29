package providers

import (
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/siiway/voidswitch/internal/database"
)

func providerWithHeaders(typ string, extra map[string]any) *database.Provider {
	p := newProviderForTest(typ)
	p.ExtraHeaders = database.JSONOf(extra)
	return p
}

func betaKeys(h map[string]string) []string {
	var keys []string
	for k := range h {
		if strings.EqualFold(k, "anthropic-beta") {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return keys
}

func TestHeadersMergesAnthropicBeta(t *testing.T) {
	tests := []struct {
		name     string
		typ      string
		provider map[string]any
		extra    map[string]string
		want     string
		wantNone bool
	}{
		{"client only", "anthropic", nil, map[string]string{"anthropic-beta": "a,b"}, "a,b", false},
		{"provider only", "anthropic", map[string]any{"anthropic-beta": "x"}, nil, "x", false},
		{"union keeps provider first", "anthropic", map[string]any{"anthropic-beta": "p1,p2"}, map[string]string{"anthropic-beta": "c1,c2"}, "p1,p2,c1,c2", false},
		{"duplicates collapse", "anthropic", map[string]any{"anthropic-beta": "a,b"}, map[string]string{"anthropic-beta": "b,c,a"}, "a,b,c", false},
		{"spaces and empties trimmed", "anthropic", map[string]any{"anthropic-beta": " a , ,b "}, map[string]string{"anthropic-beta": "b, c,,"}, "a,b,c", false},
		{"provider key in other casing", "anthropic", map[string]any{"Anthropic-Beta": "p"}, map[string]string{"anthropic-beta": "c"}, "p,c", false},
		{"client key in other casing", "anthropic", map[string]any{"anthropic-beta": "p"}, map[string]string{"ANTHROPIC-BETA": "c"}, "p,c", false},
		{"both mixed casing duplicate", "anthropic", map[string]any{"ANTHROPIC-BETA": "same"}, map[string]string{"Anthropic-Beta": "same"}, "same", false},
		{"openai style client header still normalised", "openai", nil, map[string]string{"Anthropic-Beta": "a,a"}, "a", false},
		{"no beta anywhere", "anthropic", nil, map[string]string{"x-other": "1"}, "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := GetAdapter(providerWithHeaders(tt.typ, tt.provider)).Headers("key", tt.extra)
			keys := betaKeys(h)
			if tt.wantNone {
				if len(keys) != 0 {
					t.Fatalf("unexpected beta header: %v", h)
				}
				return
			}
			if !reflect.DeepEqual(keys, []string{"anthropic-beta"}) {
				t.Fatalf("beta header keys = %v, want exactly [anthropic-beta]", keys)
			}
			if h["anthropic-beta"] != tt.want {
				t.Fatalf("anthropic-beta = %q, want %q", h["anthropic-beta"], tt.want)
			}
		})
	}
}

func TestHeadersAuthPerStyle(t *testing.T) {
	a := GetAdapter(newProviderForTest("anthropic")).Headers("sk-ant", nil)
	if a["x-api-key"] != "sk-ant" || a["anthropic-version"] == "" || a["Authorization"] != "" {
		t.Fatalf("anthropic headers = %v", a)
	}
	o := GetAdapter(newProviderForTest("openai")).Headers("sk-oa", nil)
	if o["Authorization"] != "Bearer sk-oa" || o["x-api-key"] != "" || o["anthropic-version"] != "" {
		t.Fatalf("openai headers = %v", o)
	}
}

func TestHeadersExtraOverridesNonBetaHeadersVerbatim(t *testing.T) {
	h := GetAdapter(providerWithHeaders("openai", map[string]any{"X-Org": "provider", "X-Keep": "yes"})).
		Headers("k", map[string]string{"X-Org": "client", "Accept-Language": "zh"})
	if h["X-Org"] != "client" || h["X-Keep"] != "yes" || h["Accept-Language"] != "zh" {
		t.Fatalf("headers = %v", h)
	}
	if len(betaKeys(h)) != 0 {
		t.Fatalf("a non-anthropic request must not grow a beta header: %v", h)
	}
}

func TestHeadersOpenAIStyleWithoutBetaUnaffected(t *testing.T) {
	h := GetAdapter(providerWithHeaders("openai", map[string]any{"anthropic-beta": "only-provider"})).Headers("k", nil)
	if h["anthropic-beta"] != "only-provider" {
		t.Fatalf("provider's own header must pass through untouched, got %v", h)
	}
}

func TestMergeBetas(t *testing.T) {
	base := map[string]string{"Anthropic-Beta": "a,b", "other": "x", "ANTHROPIC-BETA": "c"}
	got := mergeBetas(base, "b,d")
	parts := strings.Split(got, ",")
	sort.Strings(parts)
	if !reflect.DeepEqual(parts, []string{"a", "b", "c", "d"}) {
		t.Fatalf("merged = %q", got)
	}
	if len(betaKeys(base)) != 0 || base["other"] != "x" {
		t.Fatalf("beta keys must be removed from base and others kept: %v", base)
	}
	if got := mergeBetas(map[string]string{}, ""); got != "" {
		t.Fatalf("empty merge = %q", got)
	}
}
