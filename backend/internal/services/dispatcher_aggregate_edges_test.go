package services

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
)

// chatChunk renders one chat.completion.chunk as an SSE frame.
func chatChunk(t *testing.T, delta map[string]any, finish any) string {
	t.Helper()
	choice := map[string]any{"index": 0, "delta": delta, "finish_reason": finish}
	raw, err := json.Marshal(map[string]any{"id": "c1", "model": "m", "choices": []any{choice}})
	if err != nil {
		t.Fatal(err)
	}
	return "data: " + string(raw) + "\n\n"
}

func decodeChat(t *testing.T, out []byte) (map[string]any, map[string]any) {
	t.Helper()
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("aggregated body is not json: %v (%s)", err, out)
	}
	choices, _ := got["choices"].([]any)
	if len(choices) == 0 {
		t.Fatalf("no choices in aggregated body: %s", out)
	}
	choice, _ := choices[0].(map[string]any)
	msg, _ := choice["message"].(map[string]any)
	return choice, msg
}

// SSE framing quirks must not lose or corrupt the payload: CRLF line endings,
// a JSON object split across several data: lines, comment keep-alives, unknown
// event names, frames that are not JSON, and a trailing [DONE] marker.
func TestAggregateSSESSEFraming(t *testing.T) {
	crlf := "event: message\r\ndata: {\"id\":\"c1\",\"model\":\"m\",\r\ndata: \"choices\":[{\"index\":0,\"delta\":{\"content\":\"hel\"}}]}\r\n\r\n" +
		": keep-alive\r\n\r\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"lo\"}}]}\r\n\r\n" +
		"event: ping\r\ndata: not-json\r\n\r\n" +
		"data: [DONE]\r\n\r\n"
	out, usage, err := aggregateSSE([]byte(crlf), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	choice, msg := decodeChat(t, out)
	if msg["content"] != "hello" {
		t.Fatalf("content = %v, want the CRLF/multi-line frames folded", msg["content"])
	}
	if got, _ := choice["finish_reason"].(string); got != "stop" {
		t.Fatalf("finish_reason = %q, want the default stop", got)
	}
	if usage != (Usage{}) {
		t.Fatalf("a stream without usage must report zero usage, got %+v", usage)
	}

	// A stream that ends without a trailing blank line still yields its frame.
	noTrailer := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"}}]}"
	if out, _, err = aggregateSSE([]byte(noTrailer), types.RelayFormatOpenAI); err != nil {
		t.Fatalf("a frame at EOF without a blank line must still be read: %v", err)
	}
	if _, msg = decodeChat(t, out); msg["content"] != "a" {
		t.Fatalf("content = %v", msg["content"])
	}
}

// Only non-JSON noise in the stream is a failure, not an empty success.
func TestAggregateSSEIgnoresNoiseButFailsOnNoiseOnly(t *testing.T) {
	for name, sse := range map[string]string{
		"comments only":  ": keep-alive\n\n: another\n\n",
		"non-json only":  "data: not-json\n\n",
		"unknown event":  "event: ping\ndata: {}\n\n",
		"only done":      "data: [DONE]\n\n",
		"json array":     "data: [{\"id\":\"c1\"}]\n\n",
		"bare data line": "data\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
			if err == nil {
				t.Fatalf("a stream with no usable frame must fail, got %s", out)
			}
			if out != nil {
				t.Fatalf("a failed aggregation must not return a body, got %s", out)
			}
		})
	}
}

// A stream that produced chunks but neither text nor tool calls is a failure
// rather than an empty 200.
func TestAggregateSSEChatFailsOnEmptyOutput(t *testing.T) {
	for name, sse := range map[string]string{
		"role only":          chatChunk(t, map[string]any{"role": "assistant"}, nil),
		"empty content":      chatChunk(t, map[string]any{"content": ""}, nil),
		"finish only":        chatChunk(t, map[string]any{}, "stop"),
		"usage chunk only":   "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":1,\"total_tokens\":5}}\n\n",
		"error frame":        "data: {\"error\":{\"message\":\"boom\",\"type\":\"server_error\"}}\n\n",
		"non-object choices": "data: {\"id\":\"c\",\"choices\":[\"x\",null,7]}\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			_, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
			if err == nil {
				t.Fatal("an empty chat stream must be reported as a failure")
			}
		})
	}
}

// An upstream that inlined an error object into a 200 stream must fail even when
// it also emitted some text before dying.
func TestAggregateSSEChatErrorFrameAfterContent(t *testing.T) {
	sse := chatChunk(t, map[string]any{"content": "partial"}, nil) +
		"data: {\"error\":{\"message\":\"boom\",\"type\":\"server_error\"}}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("the text before the error is still a reply: %v", err)
	}
	if _, msg := decodeChat(t, out); msg["content"] != "partial" {
		t.Fatalf("content = %v", msg["content"])
	}
}

// Usage reported by the upstream is kept verbatim; when the stream carries none
// the usage block is synthesised (zeros) so the folded object keeps the
// chat.completion shape.
func TestAggregateSSEChatUsage(t *testing.T) {
	sse := chatChunk(t, map[string]any{"content": "hi"}, nil) +
		chatChunk(t, map[string]any{}, "stop") +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":1,\"total_tokens\":5}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got["usage"], map[string]any{"prompt_tokens": float64(4), "completion_tokens": float64(1), "total_tokens": float64(5)}) {
		t.Fatalf("upstream usage must be kept verbatim in the body, got %v", got["usage"])
	}
	if usage.PromptTokens != 4 || usage.CompletionTokens != 1 || usage.TotalTokens != 5 {
		t.Fatalf("usage = %+v", usage)
	}

	noUsage := chatChunk(t, map[string]any{"content": "hi"}, nil) + chatChunk(t, map[string]any{}, "stop")
	out, usage, err = aggregateSSE([]byte(noUsage), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	json.Unmarshal(out, &got)
	if !reflect.DeepEqual(got["usage"], map[string]any{"prompt_tokens": float64(0), "completion_tokens": float64(0), "total_tokens": float64(0)}) {
		t.Fatalf("a stream without usage must get a zero usage block, got %v", got["usage"])
	}
	if usage != (Usage{}) {
		t.Fatalf("usage = %+v, want zero", usage)
	}
}

// usage: null on a chunk must not be mistaken for a reported usage block.
func TestAggregateSSEChatNullUsageIsNotUsage(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"}}],\"usage\":null}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	if u, ok := got["usage"].(map[string]any); !ok || u["total_tokens"] != float64(0) {
		t.Fatalf("usage = %v, want a synthesised zero block", got["usage"])
	}
	if usage != (Usage{}) {
		t.Fatalf("usage = %+v", usage)
	}
}

// The latest usage frame wins, which is how stream_options.include_usage
// reports the final counts on an otherwise empty chunk.
func TestAggregateSSEChatTakesLastUsageFrame(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[],\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":9,\"total_tokens\":18}}\n\n" +
		chatChunk(t, map[string]any{"content": "a"}, nil) +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":1,\"total_tokens\":5}}\n\n"
	_, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if usage.PromptTokens != 4 || usage.CompletionTokens != 1 || usage.TotalTokens != 5 {
		t.Fatalf("usage = %+v, want the final frame's counts", usage)
	}
}

// n > 1 choices cannot be folded into a single-choice response. Rather than
// concatenating the candidates into one garbled message, the fold refuses.
func TestAggregateSSEChatRefusesMultipleChoices(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a0\"}},{\"index\":1,\"delta\":{\"content\":\"a1\"}}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err == nil {
		t.Fatalf("a multi-choice reply must be refused, got %s", out)
	}
	if out != nil {
		t.Fatalf("a refused fold must not return a body, got %s", out)
	}
}

// A chunk list may hold several entries that all belong to choice 0 (some
// upstreams repeat it); that is still a single choice and must be accepted.
func TestAggregateSSEChatAcceptsRepeatedChoiceZero(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"}},{\"index\":0,\"delta\":{\"content\":\"b\"}}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if _, msg := decodeChat(t, out); msg["content"] != "ab" {
		t.Fatalf("content = %v", msg["content"])
	}
}

// finish_reason is a single value for the folded choice, so the last non-nil
// finish_reason seen wins.
func TestAggregateSSEChatFinishReasonLastWins(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"},\"finish_reason\":\"length\"}]}\n\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if choice, _ := decodeChat(t, out); choice["finish_reason"] != "stop" {
		t.Fatalf("finish_reason = %v, want the last one seen", choice["finish_reason"])
	}
}

// Both spellings of a reasoning delta are appended in the order they appear.
func TestAggregateSSEChatReasoningFields(t *testing.T) {
	sse := chatChunk(t, map[string]any{"reasoning_content": "think"}, nil) +
		chatChunk(t, map[string]any{"reasoning": "more"}, nil) +
		chatChunk(t, map[string]any{"content": "answer"}, nil)
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	_, msg := decodeChat(t, out)
	if msg["reasoning_content"] != "thinkmore" {
		t.Fatalf("reasoning_content = %v, want both spellings folded", msg["reasoning_content"])
	}
	if _, ok := msg["reasoning"]; ok {
		t.Fatalf("the fold must emit reasoning_content only, got %v", msg)
	}
	if msg["content"] != "answer" {
		t.Fatalf("content = %v", msg["content"])
	}
}

// Tool calls may arrive out of index order or with the id split from the name;
// the fold emits them in ascending index order with the parts reassembled.
func TestAggregateSSEChatToolCallsOutOfOrder(t *testing.T) {
	sse := `data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"second","arguments":"{"}}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"first","arguments":"{}"}}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_a"}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"function":{"arguments":"}"}}]}}]}` + "\n\n" +
		chatChunk(t, map[string]any{}, nil)
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	choice, msg := decodeChat(t, out)
	calls, _ := msg["tool_calls"].([]any)
	if len(calls) != 2 {
		t.Fatalf("tool_calls = %v", calls)
	}
	first, _ := calls[0].(map[string]any)
	second, _ := calls[1].(map[string]any)
	if first["id"] != "call_a" || second["id"] != "call_b" {
		t.Fatalf("tool calls must be emitted in ascending index order with late ids applied, got %v", calls)
	}
	fn, _ := first["function"].(map[string]any)
	if fn["name"] != "first" || fn["arguments"] != "{}" {
		t.Fatalf("first tool call = %v", first)
	}
	if fn, _ = second["function"].(map[string]any); fn["name"] != "second" || fn["arguments"] != "{}" {
		t.Fatalf("second tool call = %v, want its split arguments rejoined", second)
	}
	if choice["finish_reason"] != "tool_calls" {
		t.Fatalf("finish_reason = %v, want tool_calls", choice["finish_reason"])
	}
}

func TestOrderedToolCalls(t *testing.T) {
	calls := map[int]map[string]any{
		5: {"id": "e"}, 0: {"id": "z"}, 3: {"id": "m"},
	}
	got := orderedToolCalls(calls)
	want := []any{map[string]any{"id": "z"}, map[string]any{"id": "m"}, map[string]any{"id": "e"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("orderedToolCalls = %v, want %v", got, want)
	}
	if got := orderedToolCalls(nil); got == nil || len(got) != 0 {
		t.Fatalf("an empty map must yield an empty, non-nil list, got %#v", got)
	}
}

// A tool call may carry an explicit upstream finish_reason (e.g. "length" when
// the arguments were cut off); only a bare "stop" is upgraded to "tool_calls".
func TestAggregateSSEChatToolCallsKeepExplicitFinishReason(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"x\",\"function\":{\"name\":\"n\",\"arguments\":\"{\"}}]}}]}\n\n" +
		chatChunk(t, map[string]any{}, "length")
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if choice, _ := decodeChat(t, out); choice["finish_reason"] != "length" {
		t.Fatalf("finish_reason = %v, want the upstream's length", choice["finish_reason"])
	}
}

// Content split across many chunks, including empty and null pieces, is
// concatenated in order.
func TestAggregateSSEChatContentAcrossManyChunks(t *testing.T) {
	var sbe strings.Builder
	for _, piece := range []string{"The ", "quick ", "", "brown ", "fox.", " 跳过"} {
		sbe.WriteString(chatChunk(t, map[string]any{"content": piece}, nil))
	}
	out, _, err := aggregateSSE([]byte(sbe.String()), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if _, msg := decodeChat(t, out); msg["content"] != "The quick brown fox. 跳过" {
		t.Fatalf("content = %v", msg["content"])
	}
}

// A tool call with no index field lands in slot 0 and is still emitted.
func TestAggregateSSEChatToolCallWithoutIndex(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"id\":\"c\",\"type\":\"function\",\"function\":{\"name\":\"n\",\"arguments\":\"{}\"}}]}}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	_, msg := decodeChat(t, out)
	calls, _ := msg["tool_calls"].([]any)
	if len(calls) != 1 || calls[0].(map[string]any)["id"] != "c" {
		t.Fatalf("tool_calls = %v", calls)
	}
}

// Malformed tool_calls entries and non-string arguments are skipped without
// aborting the fold; a tool call whose function block is not an object is
// still emitted as a bare call.
func TestAggregateSSEChatSkipsMalformedToolCalls(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\",\"tool_calls\":[1,null,\"z\",{\"index\":0,\"id\":\"x\",\"function\":\"bad\"},{\"index\":1,\"id\":\"y\",\"function\":{\"name\":\"n\",\"arguments\":{\"a\":1}}}]}}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	_, msg := decodeChat(t, out)
	calls, _ := msg["tool_calls"].([]any)
	if len(calls) != 2 {
		t.Fatalf("tool_calls = %v, want the two object entries only", calls)
	}
	if calls[0].(map[string]any)["id"] != "x" {
		t.Fatalf("first tool call = %v", calls[0])
	}
	if _, ok := calls[0].(map[string]any)["function"].(map[string]any); ok {
		t.Fatalf("a tool call whose function block is not an object must not gain one: %v", calls[0])
	}
	if fn, _ := calls[1].(map[string]any)["function"].(map[string]any); fn["name"] != "n" || fn["arguments"] != nil {
		t.Fatalf("non-string arguments must be ignored: %v", calls[1])
	}
}

// A continuation chunk that repeats the tool call with `"id": null` must not
// wipe the id the first chunk established.
func TestAggregateSSEChatNullToolCallIdKeepsFirstId(t *testing.T) {
	sse := `data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"f","arguments":"{"}}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":null,"function":{"arguments":"}"}}]}}]}` + "\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	_, msg := decodeChat(t, out)
	calls := msg["tool_calls"].([]any)
	if len(calls) != 1 || calls[0].(map[string]any)["id"] != "call_1" {
		t.Fatalf("tool_calls = %v, want the id from the first chunk kept", calls)
	}
}

// A numeric finish_reason is not a string and falls back to the default.
func TestAggregateSSEChatNonStringFinishReason(t *testing.T) {
	sse := "data: {\"id\":\"c\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"},\"finish_reason\":7}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if choice, _ := decodeChat(t, out); choice["finish_reason"] != "stop" {
		t.Fatalf("finish_reason = %v, want the default for a non-string value", choice["finish_reason"])
	}
}

// Envelope fields are taken from the first frame that has them and a
// chat.completion object header replaces the chunk one.
func TestAggregateSSEChatEnvelope(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1700000000,\"model\":\"m\",\"system_fingerprint\":\"fp\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"}}]}\n\n" +
		"data: {\"id\":\"c2\",\"object\":\"chat.completion.chunk\",\"created\":1700000001,\"model\":\"other\",\"choices\":[{\"index\":0,\"delta\":{}}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	for k, want := range map[string]any{"id": "c1", "model": "m", "created": float64(1700000000), "system_fingerprint": "fp", "object": "chat.completion"} {
		if got[k] != want {
			t.Fatalf("%s = %v, want %v (first frame wins)", k, got[k], want)
		}
	}
}

// foldChatChunk seeds the accumulator lazily, so a frame with no envelope
// fields still yields a usable accumulator.
func TestFoldChatChunkSeedsFromBareFrame(t *testing.T) {
	var content, reasoning strings.Builder
	var finish any
	acc := foldChatChunk(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"content": "a"}}}}, nil, &content, &reasoning, map[int]map[string]any{}, &finish)
	if acc == nil || len(acc) != 0 {
		t.Fatalf("accumulator = %v, want an empty one", acc)
	}
	if content.String() != "a" {
		t.Fatalf("content = %q", content.String())
	}
}

// A Responses stream that only ever reached created/in_progress is a failure,
// as is one whose response object is null, a non-object, or missing a status.
func TestAggregateSSEResponsesNeverCompleted(t *testing.T) {
	for name, sse := range map[string]string{
		"created only":   "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[]}}\n\n",
		"in_progress":    "data: {\"type\":\"response.in_progress\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[]}}\n\n",
		"null response":  "data: {\"type\":\"response.created\",\"response\":null}\n\n",
		"string resp":    "data: {\"type\":\"response.completed\",\"response\":\"oops\"}\n\n",
		"no status":      "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\"}}\n\n",
		"numeric status": "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":200}}\n\n",
		"cancelled":      "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"cancelled\"}}\n\n",
		"error no resp":  "data: {\"type\":\"error\",\"code\":\"server_error\",\"message\":\"boom\"}\n\n",
		"empty":          "",
	} {
		t.Run(name, func(t *testing.T) {
			out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
			if err == nil {
				t.Fatalf("a stream that never completed must fail, got %s", out)
			}
		})
	}
}

// A failure anywhere in the stream, even after a completed snapshot, is a
// failure: the run did not end cleanly.
func TestAggregateSSEResponsesFailedAfterCompleted(t *testing.T) {
	sse := "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":1,\"total_tokens\":2}}}\n\n" +
		"data: {\"type\":\"response.failed\",\"response\":{\"id\":\"r\",\"status\":\"failed\",\"error\":{\"code\":\"server_error\",\"message\":\"boom\"}}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err == nil {
		t.Fatalf("a failed run must not be returned as a success: %s", out)
	}
	if out != nil {
		t.Fatalf("a failed aggregation must not return a body, got %s", out)
	}
	if usage.TotalTokens != 2 {
		t.Fatalf("usage seen before the failure is still reported, got %+v", usage)
	}
}

// An incomplete run following an in_progress snapshot is a valid final result.
func TestAggregateSSEResponsesIncompleteAfterInProgress(t *testing.T) {
	sse := "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[]}}\n\n" +
		"data: {\"type\":\"response.output_text.delta\",\"delta\":\"par\"}\n\n" +
		"data: {\"type\":\"response.incomplete\",\"response\":{\"id\":\"r\",\"status\":\"incomplete\",\"incomplete_details\":{\"reason\":\"max_output_tokens\"},\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"par\"}]}],\"usage\":{\"input_tokens\":3,\"output_tokens\":9}}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("an incomplete response is a valid result: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	if got["status"] != "incomplete" || got["id"] != "r" {
		t.Fatalf("aggregated = %s", out)
	}
	if len(got["output"].([]any)) != 1 {
		t.Fatalf("the incomplete snapshot's output must be kept: %s", out)
	}
	if usage.PromptTokens != 3 || usage.CompletionTokens != 9 || usage.TotalTokens != 12 {
		t.Fatalf("usage = %+v, want the nested usage with a derived total", usage)
	}
}

// A completed snapshot wins over an earlier incomplete one.
func TestAggregateSSEResponsesCompletedWinsOverIncomplete(t *testing.T) {
	sse := "data: {\"type\":\"response.incomplete\",\"response\":{\"id\":\"r\",\"status\":\"incomplete\",\"output\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":1,\"total_tokens\":2}}}\n\n" +
		"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":7,\"output_tokens\":2,\"total_tokens\":9}}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	if got["status"] != "completed" {
		t.Fatalf("status = %v, want completed", got["status"])
	}
	if usage.TotalTokens != 9 {
		t.Fatalf("usage = %+v, want the completed snapshot's usage", usage)
	}
}

// Responses reports usage with input_tokens/output_tokens and may omit
// total_tokens; the total is then derived from the parts. A stream without any
// usage still succeeds with zero usage.
func TestAggregateSSEResponsesUsage(t *testing.T) {
	tests := []struct {
		name string
		sse  string
		want Usage
	}{
		{"input/output only", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":3,\"output_tokens\":4}}}\n\n", Usage{PromptTokens: 3, CompletionTokens: 4, TotalTokens: 7}},
		{"with total", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":3,\"output_tokens\":4,\"total_tokens\":11}}}\n\n", Usage{PromptTokens: 3, CompletionTokens: 4, TotalTokens: 11}},
		{"nested usage null", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"usage\":null}}\n\n", Usage{}},
		{"nested usage empty", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"usage\":{}}}\n\n", Usage{}},
		{"usage missing entirely", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[]}}\n\n", Usage{}},
		{"zero counts", "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":0,\"output_tokens\":0,\"total_tokens\":0}}}\n\n", Usage{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			out, usage, err := aggregateSSE([]byte(tt.sse), types.RelayFormatOpenAIResponses)
			if err != nil {
				t.Fatalf("a completed response must succeed regardless of usage: %v", err)
			}
			var got map[string]any
			if err := json.Unmarshal(out, &got); err != nil {
				t.Fatalf("not json: %v", err)
			}
			if got["status"] != "completed" {
				t.Fatalf("status = %v", got["status"])
			}
			if usage != tt.want {
				t.Fatalf("usage = %+v, want %+v", usage, tt.want)
			}
		})
	}
}

// The nested response.usage is the source of truth; a top-level usage on the
// frame is also honoured when the nested one is absent (converted streams
// carry usage on the frame itself).
func TestAggregateSSEResponsesUsageFromFrameOrNested(t *testing.T) {
	sse := "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"usage\":{\"input_tokens\":3,\"output_tokens\":0}}}\n\n" +
		"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[]}}\n\n"
	_, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if usage.PromptTokens != 3 || usage.CompletionTokens != 0 || usage.TotalTokens != 3 {
		t.Fatalf("usage = %+v, want the earlier snapshot's usage retained", usage)
	}

	topLevel := "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[]},\"usage\":{\"input_tokens\":6,\"output_tokens\":2,\"total_tokens\":8}}\n\n"
	if _, usage, err = aggregateSSE([]byte(topLevel), types.RelayFormatOpenAIResponses); err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	if usage.TotalTokens != 8 {
		t.Fatalf("usage = %+v, want the frame-level usage", usage)
	}
}

// The returned object is the nested response re-marshalled, so its fields
// survive intact (including HTML-looking strings, which must not be escaped
// into a different value).
func TestAggregateSSEResponsesReturnsNestedObject(t *testing.T) {
	sse := "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"model\":\"upstream\",\"output\":[{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"<b>&amp</b>\"}]}],\"metadata\":{\"k\":\"v\"},\"usage\":{\"input_tokens\":1,\"output_tokens\":1,\"total_tokens\":2}}}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("not json: %v", err)
	}
	if got["id"] != "r" || got["model"] != "upstream" || got["metadata"].(map[string]any)["k"] != "v" {
		t.Fatalf("nested fields lost: %s", out)
	}
	text := got["output"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
	if text != "<b>&amp</b>" {
		t.Fatalf("text = %v, want it round-tripped unchanged", text)
	}
	if _, ok := got["type"]; ok {
		t.Fatalf("the frame's own type must not leak into the response object: %s", out)
	}
}

// Status is keyed off the nested object, not the event name.
func TestAggregateSSEResponsesStatusBeatsEventType(t *testing.T) {
	sse := "data: {\"type\":\"response.in_progress\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[]}}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	if got["status"] != "completed" {
		t.Fatalf("status = %v, want the nested status to decide", got["status"])
	}
}

// Only OpenAI chat and Responses streams can be folded; anything else is an
// explicit error, and it is returned before any body is produced.
func TestAggregateSSEUnsupportedFormat(t *testing.T) {
	for _, format := range []types.RelayFormat{types.RelayFormatClaude, types.RelayFormatGemini, types.RelayFormat("unknown")} {
		t.Run(string(format), func(t *testing.T) {
			sse := "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":3}}}\n\n"
			out, _, err := aggregateSSE([]byte(sse), format)
			if err == nil {
				t.Fatalf("a %s stream must not be aggregated, got %s", format, out)
			}
			if out != nil {
				t.Fatalf("a failed aggregation must not return a body, got %s", out)
			}
			if !strings.Contains(err.Error(), string(format)) {
				t.Fatalf("error = %v, want it to name the format", err)
			}
		})
	}
}

// A failed aggregation surfaces as a failed attempt on the dispatcher: a Codex
// upstream that forced streaming for a non-stream caller and then died before
// completing is reported as an upstream failure, not an empty 200.
func TestDispatchForcedStreamTruncatedIsFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\"}}\n\n")
	}))
	defer srv.Close()

	db := newTestDB(t)
	const secret = "sec"
	seedForcedStream(t, db, srv.URL, secret)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	disp := NewDispatcher(&DispatchRequest{
		Ctx: t.Context(), DB: db, Cfg: cfg, Pool: GetPool(),
		ExposedModel: "forced-stream-model", InboundStyle: constants.ApiStyleOpenAIResponses, Stream: false,
		Body: map[string]any{
			"model": "forced-stream-model", "stream": false,
			"input": []any{map[string]any{"role": "user", "content": "hi"}},
		},
	})
	res, err := disp.Do()
	if err == nil {
		t.Fatalf("a truncated forced stream must fail the dispatch, got %+v", res)
	}
	attempts := disp.Attempts()
	if len(attempts) != 1 {
		t.Fatalf("recorded %d attempts, want 1", len(attempts))
	}
	if attempts[0].Error == nil || !strings.Contains(*attempts[0].Error, "without a completed response") {
		t.Fatalf("attempt error = %v, want the aggregation failure", attempts[0].Error)
	}
}

// The Accept header is set only when the upstream call is a stream: a
// non-stream request to a plain OpenAI provider carries no SSE Accept, while
// a streaming request to the same provider does.
func TestDispatchAcceptHeaderOnlyForUpstreamStream(t *testing.T) {
	for _, tc := range []struct {
		stream bool
		want   string
	}{
		{false, ""},
		{true, "text/event-stream"},
	} {
		t.Run(fmt.Sprintf("stream=%v", tc.stream), func(t *testing.T) {
			var gotAccept string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotAccept = r.Header.Get("Accept")
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{"id":"x","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`))
			}))
			defer srv.Close()

			db := newTestDB(t)
			const secret = "sec"
			seedDispatch(t, db, srv.URL, secret)
			cfg := &config.Settings{}
			cfg.Server.SecretKey = secret
			if _, err := NewDispatcher(attemptDispatchReq(db, cfg, tc.stream, false)).Do(); err != nil {
				t.Fatalf("dispatch: %v", err)
			}
			if gotAccept != tc.want {
				t.Fatalf("Accept = %q, want %q", gotAccept, tc.want)
			}
		})
	}
}

// A provider that forces streaming for a chat-protocol caller is folded into a
// single chat.completion object with the usage read from the converted stream.
func TestDispatchForcedStreamAggregatesForChatCaller(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, responsesSSE)
	}))
	defer srv.Close()

	db := newTestDB(t)
	const secret = "sec"
	seedForcedStream(t, db, srv.URL, secret)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	res, err := NewDispatcher(&DispatchRequest{
		Ctx: t.Context(), DB: db, Cfg: cfg, Pool: GetPool(),
		ExposedModel: "forced-stream-model", InboundStyle: constants.ApiStyleOpenAI, Stream: false,
		Body: map[string]any{
			"model": "forced-stream-model", "stream": false,
			"messages": []any{map[string]any{"role": "user", "content": "hi"}},
		},
	}).Do()
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	if res.Stream != nil {
		t.Fatal("a non-stream caller must receive a single body")
	}
	var got map[string]any
	if err := json.Unmarshal(res.Body, &got); err != nil {
		t.Fatalf("aggregated body is not json: %v (%s)", err, res.Body)
	}
	if got["object"] != "chat.completion" {
		t.Fatalf("object = %v, want a folded chat.completion", got["object"])
	}
	choice, msg := decodeChat(t, res.Body)
	if msg["content"] != "hello" || msg["role"] != "assistant" {
		t.Fatalf("message = %v", msg)
	}
	if choice["finish_reason"] != "stop" {
		t.Fatalf("finish_reason = %v", choice["finish_reason"])
	}
	if res.Usage.PromptTokens != 3 || res.Usage.CompletionTokens != 2 || res.Usage.TotalTokens != 5 {
		t.Fatalf("usage = %+v, want the Responses usage mapped onto chat names", res.Usage)
	}
}
