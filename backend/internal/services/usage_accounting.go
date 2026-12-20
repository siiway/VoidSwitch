package services

import (
	"encoding/json"
	"io"
	"strings"
	"sync"
	"time"
)

type usageCounts struct {
	input, output, total  int64
	cacheRead, cacheWrite int64
	thoughts, toolPrompt  int64
}

func (c *usageCounts) observe(frame map[string]any) {
	u, _ := frame["usage"].(map[string]any)
	for _, key := range []string{"response", "message"} {
		inner, _ := frame[key].(map[string]any)
		if nested, ok := inner["usage"].(map[string]any); ok {
			u = nested
			break
		}
	}
	if g, ok := frame["usageMetadata"].(map[string]any); ok {
		c.input = intOf(g["promptTokenCount"], c.input)
		c.toolPrompt = intOf(g["toolUsePromptTokenCount"], c.toolPrompt)
		c.output = intOf(g["candidatesTokenCount"], c.output)
		c.thoughts = intOf(g["thoughtsTokenCount"], c.thoughts)
		c.total = intOf(g["totalTokenCount"], c.total)
	} else if u != nil {
		c.input = intOf(u["prompt_tokens"], u["input_tokens"], c.input)
		c.output = intOf(u["completion_tokens"], u["output_tokens"], c.output)
		c.total = intOf(u["total_tokens"], c.total)
		if _, chat := u["prompt_tokens"]; !chat && u["input_tokens_details"] == nil {
			c.cacheRead = intOf(u["cache_read_input_tokens"], c.cacheRead)
			c.cacheWrite = intOf(u["cache_creation_input_tokens"], c.cacheWrite)
		}
	}
}

func (c usageCounts) usage() Usage {
	return finalizeUsage(Usage{
		PromptTokens:     c.input + c.cacheRead + c.cacheWrite + c.toolPrompt,
		CompletionTokens: c.output + c.thoughts,
		TotalTokens:      c.total,
	})
}

func extractUsage(raw []byte) Usage {
	var frame map[string]any
	var counts usageCounts
	if json.Unmarshal(raw, &frame) == nil {
		counts.observe(frame)
	}
	return counts.usage()
}

// finalizeUsage fills in a missing total from the parts. The Anthropic dialect
// reports `input_tokens` / `output_tokens` and has no `total_tokens` field at
// all, so without this the total — and every rollup derived from it — stayed 0
// while the prompt/completion counts were correct.
func finalizeUsage(u Usage) Usage {
	if u.TotalTokens == 0 {
		u.TotalTokens = u.PromptTokens + u.CompletionTokens
	}
	return u
}

type convertedStream struct {
	*io.PipeReader
	mu     sync.Mutex
	counts usageCounts
}

func (s *convertedStream) observe(data string) {
	if !strings.Contains(data, `"usage"`) && !strings.Contains(data, `"usageMetadata"`) {
		return
	}
	var frame map[string]any
	if json.Unmarshal([]byte(data), &frame) == nil {
		s.mu.Lock()
		s.counts.observe(frame)
		s.mu.Unlock()
	}
}

func (s *convertedStream) upstreamUsage(fallback Usage) Usage {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.counts.usage()
	if u.TotalTokens == 0 {
		return fallback
	}
	return u
}

func intOf(vals ...any) int64 {
	for _, v := range vals {
		switch n := v.(type) {
		case float64:
			if n != 0 {
				return int64(n)
			}
		case int64:
			if n != 0 {
				return n
			}
		case int:
			if n != 0 {
				return int64(n)
			}
		}
	}
	return 0
}

// usageTee wraps a downstream SSE stream, sniffing usage + first-token timing
// as bytes flow to the client, and finalises Usage on close.
type usageTee struct {
	src   io.ReadCloser
	res   *DispatchResult
	ready chan struct{}
	once  sync.Once

	start      time.Time
	firstToken *float64
	counts     usageCounts
	buf        []byte
	mu         sync.Mutex
}

func newUsageTee(src io.ReadCloser, res *DispatchResult, ready chan struct{}) *usageTee {
	return &usageTee{src: src, res: res, ready: ready, start: time.Now()}
}

func (t *usageTee) Read(p []byte) (int, error) {
	n, err := t.src.Read(p)
	if n > 0 {
		t.mu.Lock()
		t.buf = append(t.buf, p[:n]...)
		t.inspect()
		t.mu.Unlock()
	}
	if err != nil {
		t.finish()
	}
	return n, err
}

func (t *usageTee) Close() error {
	err := t.src.Close()
	t.finish()
	return err
}

func (t *usageTee) finish() {
	t.once.Do(func() {
		t.mu.Lock()
		t.inspect()
		usage := t.counts.usage()
		if stream, ok := t.src.(*convertedStream); ok {
			usage = stream.upstreamUsage(usage)
		}
		usage.FirstTokenMs = t.firstToken
		t.res.Usage = usage
		t.mu.Unlock()
		close(t.ready)
	})
}

// inspect scans complete SSE "data:" lines already buffered for usage + first
// token markers, then trims consumed bytes.
func (t *usageTee) inspect() {
	for {
		idx := indexLine(t.buf)
		if idx < 0 {
			return
		}
		line := string(t.buf[:idx])
		t.buf = t.buf[idx+1:]
		line = trimPrefix(line, "data:")
		line = trimSpace(line)
		if line == "" || line == "[DONE]" {
			continue
		}
		var frame map[string]any
		if json.Unmarshal([]byte(line), &frame) != nil {
			continue
		}
		if t.firstToken == nil && hasContent(frame) {
			ms := float64(time.Since(t.start).Milliseconds())
			t.firstToken = &ms
		}
		t.counts.observe(frame)
	}
}

func indexLine(b []byte) int {
	for i, c := range b {
		if c == '\n' {
			return i
		}
	}
	return -1
}

func trimPrefix(s, p string) string {
	if len(s) >= len(p) && s[:len(p)] == p {
		return s[len(p):]
	}
	return s
}

func trimSpace(s string) string {
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\t' || s[0] == '\r') {
		s = s[1:]
	}
	for len(s) > 0 && (s[len(s)-1] == ' ' || s[len(s)-1] == '\t' || s[len(s)-1] == '\r') {
		s = s[:len(s)-1]
	}
	return s
}

// hasContent reports whether a streamed frame carries user-visible output
// (content/reasoning delta or a non-empty text block).
func hasContent(frame map[string]any) bool {
	if choices, ok := frame["choices"].([]any); ok {
		for _, c := range choices {
			if cm, ok := c.(map[string]any); ok {
				if d, ok := cm["delta"].(map[string]any); ok {
					if s, ok := d["content"].(string); ok && s != "" {
						return true
					}
					if s, ok := d["reasoning_content"].(string); ok && s != "" {
						return true
					}
				}
			}
		}
	}
	if t, ok := frame["type"].(string); ok {
		switch t {
		case "content_block_delta":
			// Anthropic Messages stream.
			return true
		case "response.output_text.delta", "response.output_item.added",
			"response.content_part.added", "response.reasoning_summary_text.delta",
			"response.reasoning_text.delta":
			// OpenAI Responses stream.
			return true
		}
	}
	return false
}

// ensure bufio stays imported for future SSE needs
