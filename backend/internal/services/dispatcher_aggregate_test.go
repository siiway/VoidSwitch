package services

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/types"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
)

// responsesSSE is a minimal Codex-style Responses stream: text deltas followed
// by a `response.completed` event that carries the finished object.
const responsesSSE = "event: response.output_text.delta\n" +
	"data: {\"type\":\"response.output_text.delta\",\"delta\":\"hel\"}\n\n" +
	"event: response.output_text.delta\n" +
	"data: {\"type\":\"response.output_text.delta\",\"delta\":\"lo\"}\n\n" +
	"event: response.completed\n" +
	"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"object\":\"response\",\"status\":\"completed\",\"model\":\"upstream-model\",\"output\":[{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"hello\"}]}],\"usage\":{\"input_tokens\":3,\"output_tokens\":2,\"total_tokens\":5}}}\n\n"

// seedForcedStream creates a routed model whose provider forces streaming.
func seedForcedStream(t *testing.T, db *gorm.DB, upstreamURL, secret string) {
	t.Helper()
	p := database.Provider{
		UUID: "u-codex", Name: "codex-mock", Slug: "codex-mock", Type: "codex",
		BaseURL: upstreamURL, Enabled: true, Priority: 100, Weight: 1,
		Models: database.JSONOf([]string{}), ModelMap: database.JSONOf(map[string]any{}),
		ModelRoutes: database.JSONOf([]any{}), ExtraHeaders: database.JSONOf(map[string]any{}),
		KeySelectMode: "round_robin", PassthroughModels: database.JSONOf([]string{}),
		UpstreamCooldownStatusCodes:    database.JSONOf([]int{}),
		UpstreamRetryAfterHeaders:      database.JSONOf([]string{}),
		SelectiveIgnoreRules:           database.JSONOf([]any{}),
		NormalizeDeveloperRoleToSystem: true, NewAPIMode: "auto",
	}
	if err := db.Create(&p).Error; err != nil {
		t.Fatal(err)
	}
	ct, err := cryptoutil.EncryptSecret("sk-test-key", secret)
	if err != nil {
		t.Fatal(err)
	}
	db.Create(&database.ApiKey{
		ProviderID: p.ID, KeyCiphertext: ct, KeyHash: "h-codex", KeyPreview: "sk-…codex",
		Status: string(constants.KeyStatusActive), Weight: 1, Balance: database.JSONOf(map[string]any{}),
	})
	m := database.ExposedModel{
		ModelID: "forced-stream-model", Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}), Modalities: database.JSONOf(map[string]any{}),
	}
	db.Create(&m)
	route := database.Route{ExposedModelID: m.ID, UpstreamSelectMode: "best", UpstreamRankAlgorithm: "weighted"}
	db.Create(&route)
	db.Create(&database.RouteUpstream{
		RouteID: route.ID, ProviderID: &p.ID, UpstreamModel: "upstream-model",
		Enabled: true, Weight: 1, KeyPool: "", CooldownStatusCodes: database.JSONOf([]int{}),
	})
}

func TestDispatchAggregatesForcedStreamForNonStreamCaller(t *testing.T) {
	var gotStream bool
	var gotAccept string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &body)
		gotStream, _ = body["stream"].(bool)
		gotAccept = r.Header.Get("Accept")
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, responsesSSE)
	}))
	defer srv.Close()

	db := newTestDB(t)
	secret := "sec"
	seedForcedStream(t, db, srv.URL, secret)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	req := &DispatchRequest{
		Ctx: t.Context(), DB: db, Cfg: cfg, Pool: GetPool(),
		ExposedModel: "forced-stream-model", InboundStyle: constants.ApiStyleOpenAIResponses, Stream: false,
		Body: map[string]any{
			"model": "forced-stream-model", "stream": false,
			"input": []any{map[string]any{"role": "user", "content": "hi"}},
		},
	}
	disp := NewDispatcher(req)
	res, err := disp.Do()
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	if gotStream != true || gotAccept != "text/event-stream" {
		t.Fatalf("upstream must be called as a stream, got stream=%v accept=%q", gotStream, gotAccept)
	}
	if res.Stream != nil {
		t.Fatal("a non-stream caller must receive a single body, not a stream")
	}
	var out map[string]any
	if err := json.Unmarshal(res.Body, &out); err != nil {
		t.Fatalf("aggregated body is not json: %v (%s)", err, res.Body)
	}
	if out["status"] != "completed" || out["id"] != "resp_1" {
		t.Fatalf("aggregated response = %s", res.Body)
	}
	if res.Usage.TotalTokens != 5 || res.Usage.PromptTokens != 3 || res.Usage.CompletionTokens != 2 {
		t.Fatalf("usage = %+v", res.Usage)
	}
	if res.Provider == nil || res.Provider.ID == 0 || res.Key == nil {
		t.Fatal("the aggregated result must keep the provider and key that served it")
	}
	// The aggregate returns before the streaming result is built, so the
	// attempt's duration must still be recorded, as on every other path.
	rec := disp.Attempts()[0]
	if rec.DurationMs == nil {
		t.Fatalf("an aggregated attempt must record its duration, got %v", rec.DurationMs)
	}
	if last := rec.NetworkAttempts[len(rec.NetworkAttempts)-1]; last.DurationMs == nil {
		t.Fatalf("the network attempt must record its duration too: %+v", rec.NetworkAttempts)
	}
	// Without debug the capture level does not ask for bodies, so none are kept.
	if rec.RespBody != nil {
		t.Fatalf("a non-debug attempt must not store the response body: %v", rec.RespBody)
	}
}

// With debug on, the stored body is the reply the client received, not the raw
// upstream SSE the stream tee collected.
func TestDispatchAggregatedCaptureKeepsConvertedBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, responsesSSE)
	}))
	defer srv.Close()

	db := newTestDB(t)
	secret := "sec"
	seedForcedStream(t, db, srv.URL, secret)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	req := &DispatchRequest{
		Ctx: t.Context(), DB: db, Cfg: cfg, Pool: GetPool(),
		ExposedModel: "forced-stream-model", InboundStyle: constants.ApiStyleOpenAIResponses, Stream: false,
		Debug: true,
		Body: map[string]any{
			"model": "forced-stream-model", "stream": false,
			"input": []any{map[string]any{"role": "user", "content": "hi"}},
		},
	}
	disp := NewDispatcher(req)
	if _, err := disp.Do(); err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	rec := disp.Attempts()[0]
	full := rec.Full()
	body, ok := full.RespBody.(map[string]any)
	if !ok {
		t.Fatalf("a debug attempt must store the aggregated response as json, got %#v", full.RespBody)
	}
	if body["status"] != "completed" || body["id"] != "resp_1" {
		t.Fatalf("stored body = %v, want the single completed response object", body)
	}
	if _, isEvent := body["type"]; isEvent {
		t.Fatalf("the raw SSE event must not be stored in place of the reply: %v", body)
	}
}

func TestDispatchKeepsStreamForStreamCaller(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, responsesSSE)
	}))
	defer srv.Close()

	db := newTestDB(t)
	secret := "sec"
	seedForcedStream(t, db, srv.URL, secret)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = secret
	req := &DispatchRequest{
		Ctx: t.Context(), DB: db, Cfg: cfg, Pool: GetPool(),
		ExposedModel: "forced-stream-model", InboundStyle: constants.ApiStyleOpenAIResponses, Stream: true,
		Body: map[string]any{
			"model": "forced-stream-model", "stream": true,
			"input": []any{map[string]any{"role": "user", "content": "hi"}},
		},
	}
	res, err := NewDispatcher(req).Do()
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	if res.Stream == nil {
		t.Fatal("a stream caller must still receive a stream")
	}
	defer res.Stream.Close()
	raw, err := io.ReadAll(res.Stream)
	if err != nil {
		t.Fatalf("read stream: %v", err)
	}
	if !strings.Contains(string(raw), "response.completed") {
		t.Fatalf("stream output lost the completion event: %s", raw)
	}
}

func TestAggregateSSEFailsWithoutCompletedResponse(t *testing.T) {
	// An in-progress event also carries a response object; it must not be
	// mistaken for a finished one when the stream dies right after it.
	if _, _, err := aggregateSSE([]byte("data: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\"}}\n\n"), types.RelayFormatOpenAIResponses); err == nil {
		t.Fatal("a stream that never completed must be reported as a failure")
	}
	if _, _, err := aggregateSSE([]byte(""), types.RelayFormatOpenAIResponses); err == nil {
		t.Fatal("an empty stream must be reported as a failure")
	}
	failed := "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\"}}\n\n" +
		"data: {\"type\":\"response.failed\",\"response\":{\"id\":\"r\",\"status\":\"failed\"}}\n\n"
	if _, _, err := aggregateSSE([]byte(failed), types.RelayFormatOpenAIResponses); err == nil {
		t.Fatal("a failed response must not be returned as a success")
	}
	// An `error` frame with no response object at all is still a failure.
	errOnly := "data: {\"type\":\"error\",\"code\":\"server_error\",\"message\":\"boom\"}\n\n"
	if _, _, err := aggregateSSE([]byte(errOnly), types.RelayFormatOpenAIResponses); err == nil {
		t.Fatal("a bare error event must be reported as a failure")
	}
}

// An incomplete response is a real result: the output stopped at its token
// limit. It is returned as-is, exactly like a chat reply with finish_reason
// "length", instead of being reported as a failed stream.
func TestAggregateSSEPassesThroughIncompleteResponse(t *testing.T) {
	sse := "data: {\"type\":\"response.incomplete\",\"response\":{\"id\":\"r\",\"status\":\"incomplete\",\"incomplete_details\":{\"reason\":\"max_output_tokens\"},\"output\":[],\"usage\":{\"input_tokens\":3,\"output_tokens\":9,\"total_tokens\":12}}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("an incomplete response is a valid final result: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("not json: %v", err)
	}
	if got["status"] != "incomplete" {
		t.Fatalf("status = %v, want the upstream's own incomplete status", got["status"])
	}
	if usage.TotalTokens != 12 {
		t.Fatalf("usage = %+v", usage)
	}
}

// completed wins over an earlier in-progress snapshot, and the usage is read
// from the completed event's nested response.
func TestAggregateSSETakesTheCompletedSnapshot(t *testing.T) {
	sse := "data: {\"type\":\"response.created\",\"response\":{\"id\":\"r\",\"status\":\"in_progress\",\"output\":[]}}\n\n" +
		"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\",\"status\":\"completed\",\"output\":[{\"type\":\"message\"}],\"usage\":{\"input_tokens\":7,\"output_tokens\":2,\"total_tokens\":9}}}\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAIResponses)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	if got["status"] != "completed" || len(got["output"].([]any)) != 1 {
		t.Fatalf("the completed snapshot must win over earlier ones: %s", out)
	}
	if usage.PromptTokens != 7 || usage.CompletionTokens != 2 || usage.TotalTokens != 9 {
		t.Fatalf("usage = %+v", usage)
	}
}

func TestAggregateSSEFoldsChatChunks(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"he\"}}]}\n\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"llo\"}}]}\n\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":1,\"total_tokens\":5}}\n\n" +
		"data: [DONE]\n\n"
	out, usage, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("not json: %v", err)
	}
	if got["object"] != "chat.completion" || got["id"] != "c1" {
		t.Fatalf("envelope = %s", out)
	}
	choice := got["choices"].([]any)[0].(map[string]any)
	msg := choice["message"].(map[string]any)
	if msg["content"] != "hello" || msg["role"] != "assistant" {
		t.Fatalf("message = %v", msg)
	}
	if choice["finish_reason"] != "stop" {
		t.Fatalf("finish_reason = %v, want it on the choice as the protocol defines", choice["finish_reason"])
	}
	if usage.TotalTokens != 5 {
		t.Fatalf("usage = %+v", usage)
	}
}

func TestAggregateSSEFoldsToolCalls(t *testing.T) {
	sse := `data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{"}}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"city\":\"Paris\"}"}}]}}]}` + "\n\n" +
		`data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}` + "\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	choice := got["choices"].([]any)[0].(map[string]any)
	msg := choice["message"].(map[string]any)
	calls := msg["tool_calls"].([]any)
	if len(calls) != 1 {
		t.Fatalf("tool_calls = %v", calls)
	}
	call := calls[0].(map[string]any)
	fn := call["function"].(map[string]any)
	if call["id"] != "call_1" || fn["name"] != "get_weather" || fn["arguments"] != `{"city":"Paris"}` {
		t.Fatalf("tool call = %v", call)
	}
	if choice["finish_reason"] != "tool_calls" {
		t.Fatalf("finish_reason = %v", choice["finish_reason"])
	}
}

func TestAggregateSSEKeepsUpstreamFinishReason(t *testing.T) {
	sse := "data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"trunc\"}}]}\n\n" +
		"data: {\"id\":\"c1\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"length\"}]}\n\n"
	out, _, err := aggregateSSE([]byte(sse), types.RelayFormatOpenAI)
	if err != nil {
		t.Fatalf("aggregate: %v", err)
	}
	var got map[string]any
	json.Unmarshal(out, &got)
	choice := got["choices"].([]any)[0].(map[string]any)
	if choice["finish_reason"] != "length" {
		t.Fatalf("an upstream finish_reason must be preserved, got %v", choice["finish_reason"])
	}
}
