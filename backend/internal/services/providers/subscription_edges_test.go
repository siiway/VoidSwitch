package providers

import (
	"reflect"
	"testing"
)

// Blank inputs in every whitespace dialect are dropped (strings.TrimSpace
// follows Unicode White_Space, so a non-breaking space counts too); a string
// that merely looks like JSON or a list is still wrapped as text, never parsed.
func TestNormalizeCodexInput(t *testing.T) {
	tests := []struct {
		name  string
		input any
		want  any
	}{
		{"tab only", "\t", nil},
		{"newline only", "\n", nil},
		{"crlf only", "\r\n", nil},
		{"mixed whitespace", " \t\r\n ", nil},
		{"non-breaking space counts as blank", "\u00a0", nil},
		{"json object string is wrapped", `{"role":"user"}`, []any{map[string]any{"role": "user", "content": `{"role":"user"}`}}},
		{"json array string is wrapped", `["a","b"]`, []any{map[string]any{"role": "user", "content": `["a","b"]`}}},
		{"json string literal is wrapped", `"quoted"`, []any{map[string]any{"role": "user", "content": `"quoted"`}}},
		{"unicode is kept verbatim", "你好，世界 🌍", []any{map[string]any{"role": "user", "content": "你好，世界 🌍"}}},
		{"leading and trailing spaces are kept", "  padded  ", []any{map[string]any{"role": "user", "content": "  padded  "}}},
		{"empty list stays an empty list", []any{}, []any{}},
		{"list with a blank string item is untouched", []any{"  ", "b"}, []any{"  ", "b"}},
		{"number is passed through", 7.0, 7.0},
		{"bool is passed through", true, true},
		{"map is passed through", map[string]any{"role": "user", "content": []any{}}, map[string]any{"role": "user", "content": []any{}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := normalizeCodexInput(tt.input)
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("normalizeCodexInput(%#v) = %#v, want %#v", tt.input, got, tt.want)
			}
			// A blank string must collapse to the same thing as an absent input.
			if tt.want == nil && got != nil {
				t.Fatalf("a dropped input must be nil, got %#v", got)
			}
		})
	}
}

// The wrapping never mutates the caller's list: a list input is returned as the
// same slice, while a string input yields a fresh list.
func TestNormalizeCodexInputDoesNotCopyLists(t *testing.T) {
	in := []any{map[string]any{"role": "user", "content": "a"}}
	got := normalizeCodexInput(in)
	if len(got.([]any)) != 1 || &got.([]any)[0] != &in[0] {
		t.Fatalf("a list input must be passed through as-is, got %#v", got)
	}
	wrapped := normalizeCodexInput("x")
	list, ok := wrapped.([]any)
	if !ok || len(list) != 1 {
		t.Fatalf("a string input must yield a one-item list, got %#v", wrapped)
	}
	item, _ := list[0].(map[string]any)
	if item["role"] != "user" || item["content"] != "x" {
		t.Fatalf("wrapped item = %#v, want a user turn carrying the text verbatim", item)
	}
}

// Through PrepareBody the same rules apply: an empty list stays an empty list
// rather than being dropped, a JSON-looking string is wrapped as text, and the
// forced stream/store/include contract holds regardless of the input shape.
func TestCodexPrepareBodyInputEdges(t *testing.T) {
	tests := []struct {
		name  string
		input any
		want  any
	}{
		{"tab only is dropped", "\t\n", nil},
		{"empty list is kept", []any{}, []any{}},
		{"json-looking string is wrapped", `[{"role":"user","content":"x"}]`, []any{map[string]any{"role": "user", "content": `[{"role":"user","content":"x"}]`}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body := map[string]any{"model": "m"}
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
			if !reflect.DeepEqual(out["include"], []any{"reasoning.encrypted_content"}) {
				t.Fatalf("include = %#v", out["include"])
			}
		})
	}
}

// PrepareBody must not mutate the body it was handed: the caller's map still
// carries the original input and stream flags.
func TestCodexPrepareBodyDoesNotMutateInput(t *testing.T) {
	original := map[string]any{"input": "hello", "stream": false, "max_tokens": 10}
	out := GetAdapter(newProviderForTest("codex")).PrepareBody(original)
	if original["stream"] != false || original["input"] != "hello" {
		t.Fatalf("caller's body was mutated: %#v", original)
	}
	if _, ok := original["store"]; ok {
		t.Fatalf("store must not be written back to the caller's body: %#v", original)
	}
	if out["stream"] != true || out["input"] == "hello" {
		t.Fatalf("prepared body = %#v", out)
	}
}
