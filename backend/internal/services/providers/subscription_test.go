package providers

import (
	"reflect"
	"testing"

	"github.com/siiway/voidswitch/internal/database"
)

func TestCodexPrepareBodyNormalizesStringInput(t *testing.T) {
	tests := []struct {
		name  string
		input any
		want  any
	}{
		{"string becomes a user turn", "hello", []any{map[string]any{"role": "user", "content": "hello"}}},
		{"blank string is dropped", "   \n", nil},
		{"list is kept", []any{map[string]any{"role": "user", "content": "a"}}, []any{map[string]any{"role": "user", "content": "a"}}},
		{"absent stays absent", nil, nil},
		{"object is kept", map[string]any{"role": "user"}, map[string]any{"role": "user"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := map[string]any{"model": "gpt-6.1-sol", "stream": false}
			if tt.input != nil {
				body["input"] = tt.input
			}
			out := GetAdapter(newProviderForTest("codex")).PrepareBody(body)
			if !reflect.DeepEqual(out["input"], tt.want) {
				t.Fatalf("input = %#v, want %#v", out["input"], tt.want)
			}
			if out["stream"] != true || out["store"] != false {
				t.Fatalf("codex must force streaming with store=false, got stream=%v store=%v", out["stream"], out["store"])
			}
		})
	}
}

func TestCodexPrepareBodyDropsUnknownFields(t *testing.T) {
	out := GetAdapter(newProviderForTest("codex")).PrepareBody(map[string]any{
		"model": "m", "max_tokens": 10, "frequency_penalty": 0.5,
	})
	for _, k := range []string{"max_tokens", "frequency_penalty"} {
		if _, ok := out[k]; ok {
			t.Fatalf("field %q is not on the codex wire and must be dropped", k)
		}
	}
	if out["model"] != "m" {
		t.Fatalf("model = %v", out["model"])
	}
}

func TestCodexPrepareBodyAlwaysIncludesEncryptedReasoning(t *testing.T) {
	p := GetAdapter(newProviderForTest("codex"))
	if got := p.PrepareBody(map[string]any{"model": "m"})["include"]; !reflect.DeepEqual(got, []any{"reasoning.encrypted_content"}) {
		t.Fatalf("include = %v", got)
	}
	kept := p.PrepareBody(map[string]any{"model": "m", "include": []any{"reasoning.encrypted_content", "other"}})["include"]
	if !reflect.DeepEqual(kept, []any{"reasoning.encrypted_content", "other"}) {
		t.Fatalf("include = %v", kept)
	}
}

func TestCodexAdapterResolvesFromProviderRecord(t *testing.T) {
	if _, ok := GetAdapter(&database.Provider{Type: "codex", BaseURL: "https://x.test"}).(*CodexProvider); !ok {
		t.Fatal("a codex provider must resolve to the codex adapter")
	}
}
