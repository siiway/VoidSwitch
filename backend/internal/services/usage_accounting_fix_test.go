package services

import (
	"context"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/relaykit/types"
)

func TestUsageProtocols(t *testing.T) {
	for _, raw := range []string{
		`{"response":{"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":90},"output_tokens":7}}}`,
		`{"usage":{"input_tokens":10,"cache_read_input_tokens":80,"cache_creation_input_tokens":10,"output_tokens":7}}`,
		`{"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":90},"completion_tokens":7}}`,
		`{"usageMetadata":{"promptTokenCount":98,"toolUsePromptTokenCount":2,"cachedContentTokenCount":90,"candidatesTokenCount":4,"thoughtsTokenCount":3}}`,
	} {
		if u := extractUsage([]byte(raw)); u.PromptTokens != 100 || u.CompletionTokens != 7 || u.TotalTokens != 107 {
			t.Errorf("%s: %+v", raw, u)
		}
	}
	if u := extractUsage([]byte(`{"usageMetadata":{"totalTokenCount":107}}`)); u.TotalTokens != 107 {
		t.Errorf("Gemini total: %+v", u)
	}
}

func TestUsageAcrossStreamFormats(t *testing.T) {
	const responses = `data: {"type":"response.output_text.delta","delta":"x"}

data: {"type":"response.completed","response":{"id":"resp_test","status":"completed","usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":90},"output_tokens":7,"total_tokens":107}}}

`
	const chat = `data: {"choices":[{"index":0,"delta":{"content":"x"}}]}

data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"choices":[],"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":90},"completion_tokens":7,"total_tokens":107}}

`
	d := &Dispatcher{req: &DispatchRequest{Ctx: context.Background(), ExposedModel: "test"}}
	for from, raw := range map[types.RelayFormat]string{types.RelayFormatOpenAIResponses: responses, types.RelayFormatOpenAI: chat} {
		for _, to := range []types.RelayFormat{types.RelayFormatOpenAIResponses, types.RelayFormatOpenAI, types.RelayFormatClaude} {
			t.Run(string(from)+"/"+string(to), func(t *testing.T) {
				s := d.convertStream(io.NopCloser(strings.NewReader(raw)), from, to, "test")
				res := &DispatchResult{}
				tee := newUsageTee(s, res, make(chan struct{}))
				defer tee.Close()
				if _, err := io.Copy(io.Discard, tee); err != nil {
					t.Fatal(err)
				}
				if u := res.Usage; u.PromptTokens != 100 || u.CompletionTokens != 7 || u.TotalTokens != 107 {
					t.Fatalf("usage: %+v", u)
				}
				if from == to && res.Usage.FirstTokenMs == nil {
					t.Fatal("missing first token time")
				}
			})
		}
	}
}

func TestUsageStreamSnapshots(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want int64
	}{
		{`data: {"type":"response.incomplete","response":{"usage":{"input_tokens":100,"output_tokens":7}}}`, 107},
		{`data: {"message":{"usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":1}}}

data: {"usage":{"input_tokens":10,"output_tokens":7}}`, 107},
		{`data: {"usageMetadata":{"promptTokenCount":100,"totalTokenCount":100}}

data: {"usageMetadata":{"candidatesTokenCount":7,"totalTokenCount":107}}`, 107},
		{`data: {"type":"response.output_text.delta","delta":"x"}`, 0},
	} {
		res := &DispatchResult{}
		tee := newUsageTee(io.NopCloser(strings.NewReader(tc.raw+"\n\n")), res, make(chan struct{}))
		if _, err := io.Copy(io.Discard, tee); err != nil {
			t.Fatal(err)
		}
		tee.Close()
		if res.Usage.TotalTokens != tc.want {
			t.Errorf("%s: %+v", tc.raw, res.Usage)
		}
	}
}

// Anthropic non-stream body: input/output tokens, no total_tokens.
func TestExtractUsageAnthropicNoTotal(t *testing.T) {
	raw := []byte(`{"type":"message","usage":{"input_tokens":727,"output_tokens":192}}`)
	u := extractUsage(raw)
	if u.PromptTokens != 727 || u.CompletionTokens != 192 {
		t.Fatalf("parts: %+v", u)
	}
	if u.TotalTokens != 919 {
		t.Fatalf("total = %d, want 919", u.TotalTokens)
	}
}

// OpenAI body that does carry total_tokens must be left alone.
func TestExtractUsageOpenAITotalKept(t *testing.T) {
	raw := []byte(`{"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":99}}`)
	u := extractUsage(raw)
	if u.TotalTokens != 99 {
		t.Fatalf("total = %d, want 99", u.TotalTokens)
	}
}

// Anthropic SSE stream: message_start carries input_tokens, message_delta the
// final output_tokens, and neither carries a total.
func TestUsageTeeAnthropicStream(t *testing.T) {
	stream := strings.Join([]string{
		`event: message_start`,
		`data: {"type":"message_start","message":{"usage":{"input_tokens":727,"output_tokens":1}}}`,
		``,
		`event: content_block_delta`,
		`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}`,
		``,
		`event: message_delta`,
		`data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":192}}`,
		``,
	}, "\n")

	res := &DispatchResult{UsageReady: make(chan struct{})}
	tee := newUsageTee(io.NopCloser(strings.NewReader(stream)), res, res.UsageReady)
	if _, err := io.ReadAll(tee); err != nil {
		t.Fatal(err)
	}
	tee.Close()
	deadline := time.After(2 * time.Second)
	select {
	case <-res.UsageReady:
	case <-deadline:
		t.Fatal("usage never finalized")
	}
	if res.Usage.PromptTokens != 727 || res.Usage.CompletionTokens != 192 {
		t.Fatalf("parts: %+v", res.Usage)
	}
	if res.Usage.TotalTokens != 919 {
		t.Fatalf("total = %d, want 919", res.Usage.TotalTokens)
	}
}
