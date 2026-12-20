package services

import (
	"context"
	"reflect"
	"testing"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

func TestResponsesStrictDefaultsByProtocol(t *testing.T) {
	for _, style := range []constants.ApiStyle{constants.ApiStyleOpenAI, constants.ApiStyleOpenAIResponses} {
		for _, strict := range []any{nil, true, false} {
			fn := map[string]any{"name": "delegate", "parameters": map[string]any{"type": "object", "properties": map[string]any{}}}
			if strict != nil {
				fn["strict"] = strict
			}
			body := map[string]any{"model": "test"}
			if style == constants.ApiStyleOpenAI {
				body["messages"] = []any{map[string]any{"role": "user", "content": "test"}}
				body["tools"] = []any{map[string]any{"type": "function", "function": fn}}
			} else {
				fn["type"] = "function"
				body["input"] = "test"
				body["tools"] = []any{fn}
			}
			d := NewDispatcher(&DispatchRequest{Ctx: context.Background(), InboundStyle: style, Body: body})
			out, err := d.buildUpstreamBody(Candidate{Provider: &database.Provider{Type: "codex"}, UpstreamModel: "test"}, constants.ApiStyleOpenAIResponses)
			if err != nil {
				t.Fatal(err)
			}
			want := strict
			if style == constants.ApiStyleOpenAI && strict == nil {
				want = false
			}
			got := out["tools"].([]any)[0].(map[string]any)["strict"]
			if got != want {
				t.Errorf("%s strict=%v: got %v, want %v", style, strict, got, want)
			}
		}
	}
}

func TestResponsesOptionalToolFields(t *testing.T) {
	schema := map[string]any{"type": "object", "required": []any{"agent", "description", "prompt"}, "properties": map[string]any{
		"agent": map[string]any{"type": "string"}, "description": map[string]any{"type": "string"}, "prompt": map[string]any{"type": "string"}, "model": map[string]any{"type": "string"}, "sessionID": map[string]any{"type": "string", "pattern": "^ses"},
	}}
	for _, strict := range []any{nil, false, true} {
		tool := map[string]any{"name": "subagent", "description": "Delegate", "input_schema": schema}
		if strict != nil {
			tool["strict"] = strict
		}
		d := NewDispatcher(&DispatchRequest{Ctx: context.Background(), InboundStyle: constants.ApiStyleAnthropic, ExposedModel: "test", Body: map[string]any{"model": "test", "max_tokens": 512, "messages": []any{map[string]any{"role": "user", "content": "test"}}, "tools": []any{tool}}})
		out, err := d.buildUpstreamBody(Candidate{Provider: &database.Provider{Type: "codex"}, UpstreamModel: "gpt-6.3-astra"}, constants.ApiStyleOpenAIResponses)
		if err != nil {
			t.Fatal(err)
		}
		tools, ok := out["tools"].([]any)
		if !ok || len(tools) != 1 {
			t.Fatalf("tools = %v", out["tools"])
		}
		fn := tools[0].(map[string]any)
		if !reflect.DeepEqual(fn["parameters"], schema) || fn["strict"] != (strict == true) {
			t.Errorf("input strict=%v, outgoing function=%v", strict, fn)
		}
	}
}
