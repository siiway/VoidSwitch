package services

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/services/providers"
)

// maxCatalogPages bounds pagination so a misbehaving upstream cannot loop.
const maxCatalogPages = 100

func catalogRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 || req.URL.User != nil || (req.URL.Scheme != "http" && req.URL.Scheme != "https") {
		return fmt.Errorf("invalid model discovery redirect")
	}
	for _, prev := range via {
		if !sameOrigin(prev.URL.String(), req.URL.String()) {
			req.Header = make(http.Header)
			req.Header.Set("Accept", "application/json")
			break
		}
	}
	return nil
}

// CatalogFetchResult is one full (paginated) discovery result.
type CatalogFetchResult struct {
	Items    []any
	Endpoint string
}

// FetchCatalog pulls a provider's model catalog, following pagination where the
// upstream advertises it. It returns a *ModelsFetchError on failure so the
// admin API can echo the upstream's own status instead of a blanket 502.
//
// style selects the credential header shape; token may be empty for an
// anonymous, cross-origin source.
func FetchCatalog(ctx context.Context, client *http.Client, method, endpoint, token string, style constants.ApiStyle) (*CatalogFetchResult, error) {
	if method == "" {
		method = http.MethodGet
	}
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	copyClient := *client
	copyClient.Jar = nil
	copyClient.CheckRedirect = catalogRedirect
	client = &copyClient
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	seenPages := map[string]bool{}
	start := time.Now()
	var all []any
	seen := map[string]bool{}
	pageURL := endpoint
	nextURL := ""
	reqHeaders := catalogRequestHeaders(token, style)
	for page := 0; page < maxCatalogPages; page++ {
		if seenPages[pageURL] {
			return nil, fmt.Errorf("repeated catalog page")
		}
		seenPages[pageURL] = true
		resp, body, headers, err := catalogDo(ctx, client, method, pageURL, token, style)
		if err != nil {
			reportCatalog(endpoint, method, start, 0, reqHeaders, nil, nil, err.Error())
			return nil, err
		}
		bodyText := truncateBody(redactSecrets(string(body), token))
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			reason := fmt.Sprintf("upstream returned %d", resp.StatusCode)
			reportCatalog(endpoint, method, start, resp.StatusCode, reqHeaders, headers,
				modelListProjection(nil, bodyText), reason)
			return nil, &ModelsFetchError{
				Endpoint: pageURL, Method: method,
				Status: resp.StatusCode, StatusText: resp.Status,
				Headers: headers, Body: bodyText, Reason: reason,
			}
		}
		payload := providers.TryJSON(body)
		if payload == nil {
			reason := "the response is not the expected JSON model list"
			reportCatalog(endpoint, method, start, resp.StatusCode, reqHeaders, headers,
				modelListProjection(nil, bodyText), reason)
			return nil, &ModelsFetchError{
				Endpoint: pageURL, Method: method,
				Status: resp.StatusCode, StatusText: resp.Status,
				Headers: headers, Body: bodyText, Reason: reason,
			}
		}
		items, ok := modelListItems(payload)
		if !ok {
			reason := "the response has no data/models/result model list"
			reportCatalog(endpoint, method, start, resp.StatusCode, reqHeaders, headers,
				modelListProjection(nil, bodyText), reason)
			return nil, &ModelsFetchError{
				Endpoint: pageURL, Method: method,
				Status: resp.StatusCode, StatusText: resp.Status,
				Headers: headers, Body: bodyText, Reason: reason,
			}
		}
		for _, it := range items {
			if obj, ok := it.(map[string]any); ok {
				if name, ok := obj["name"].(string); ok && strings.HasPrefix(name, "@cf/") {
					obj["id"] = name
				}
			}
			id := modelItemID(it)
			if strings.TrimSpace(id) == "" {
				return nil, fmt.Errorf("catalog entry missing id")
			}
			if id != "" && seen[id] {
				continue
			}
			if id != "" {
				seen[id] = true
			}
			all = append(all, it)
		}
		nextURL = catalogNextPage(payload, pageURL)
		if nextURL == "" && len(items) > 0 {
			// Some APIs (e.g. Cloudflare's /ai/models/search) add items page by
			// page with ?page=N but carry no total. A full page is the only
			// signal that more may follow; an empty page ends the walk.
			nextURL = nextNumericPage(payload, pageURL, len(items))
		}
		if nextURL == "" {
			if obj, ok := payload.(map[string]any); ok && obj["has_more"] == true {
				return nil, fmt.Errorf("missing catalog cursor")
			}
			break
		}
		pageURL = nextURL
	}
	if nextURL != "" {
		return nil, fmt.Errorf("catalog pagination limit reached")
	}
	reportCatalog(endpoint, method, start, http.StatusOK, reqHeaders, nil, modelListProjection(modelIDs(all), ""), "")
	return &CatalogFetchResult{Items: all, Endpoint: endpoint}, nil
}

func modelIDs(items []any) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		if id := modelItemID(it); id != "" {
			out = append(out, id)
		}
	}
	return out
}

// catalogDo performs one page request and returns the response, body and
// redacted headers. The caller closes the body.
func catalogDo(ctx context.Context, client *http.Client, method, endpoint, token string, style constants.ApiStyle) (*http.Response, []byte, map[string]string, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, nil, nil, &ModelsFetchError{Endpoint: endpoint, Method: method, Reason: "cannot build the request", Err: err}
	}
	if req.URL.User != nil {
		return nil, nil, nil, fmt.Errorf("model URL must not contain credentials")
	}
	req.Header.Set("accept", "application/json")
	if token != "" {
		if style == constants.ApiStyleAnthropic {
			req.Header.Set("x-api-key", token)
			req.Header.Set("anthropic-version", anthropicVersion)
		} else {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, nil, &ModelsFetchError{Endpoint: endpoint, Method: method, Reason: "the gateway could not reach the upstream", Err: err}
	}
	defer resp.Body.Close()
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, (4<<20)+1))
	if len(body) > 4<<20 {
		return nil, nil, nil, fmt.Errorf("catalog page too large")
	}
	if readErr != nil {
		return resp, body, redactedHeaders(resp.Header), &ModelsFetchError{Endpoint: endpoint, Method: method, Reason: "failed to read the response body", Err: readErr}
	}
	return resp, body, redactedHeaders(resp.Header), nil
}

// catalogNextPage finds the next page URL from an upstream payload. It handles
// OpenAI's cursor style (has_more + last_id → ?after=…) and a numeric page/offset
// style, otherwise it returns "".
func catalogNextPage(payload any, current string) string {
	obj, ok := payload.(map[string]any)
	if !ok {
		return ""
	}
	if info, ok := obj["result_info"].(map[string]any); ok {
		obj = info
	}
	if more, ok := obj["has_more"].(bool); ok && !more {
		return ""
	}
	u, err := url.Parse(current)
	if err != nil {
		return ""
	}
	// OpenAI: "last_id" cursor with has_more.
	if more, ok := obj["has_more"].(bool); ok && more {
		if last, ok := obj["last_id"].(string); ok && last != "" {
			q := u.Query()
			q.Set("after", last)
			u.RawQuery = q.Encode()
			return u.String()
		}
	}
	// Numeric page: "page": n with "total_pages" or "has_more".
	if tp, ok := numberToInt(obj["total_pages"]); ok {
		cur, _ := numberToInt(obj["page"])
		if cur < tp {
			q := u.Query()
			q.Set("page", strconv.Itoa(cur+1))
			u.RawQuery = q.Encode()
			return u.String()
		}
		return ""
	}
	// next_page_token style.
	if tok, ok := obj["next_page_token"].(string); ok && tok != "" {
		q := u.Query()
		q.Set("page_token", tok)
		u.RawQuery = q.Encode()
		return u.String()
	}
	return ""
}

// nextNumericPage continues a numeric page walk when the response advertises
// neither total_pages nor has_more but returned a full page. Cloudflare's
// /ai/models/search is this shape (result + result_info {page, per_page}):
// pages come back full until the last, possibly short, page.
func nextNumericPage(payload any, current string, count int) string {
	obj, ok := payload.(map[string]any)
	if !ok {
		return ""
	}
	if info, ok := obj["result_info"].(map[string]any); ok {
		// result_info carries page/per_page; fall back to top-level keys only
		// when it does not.
		if _, ok := numberToInt(info["per_page"]); ok {
			obj = info
		}
	}
	_, hasPage := numberToInt(obj["page"])
	perPage, hasPerPage := numberToInt(obj["per_page"])
	if !hasPage || !hasPerPage || perPage <= 0 || count < perPage {
		return ""
	}
	cur, _ := numberToInt(obj["page"])
	if cur <= 0 {
		cur = 1
	}
	u, err := url.Parse(current)
	if err != nil {
		return ""
	}
	q := u.Query()
	q.Set("page", strconv.Itoa(cur+1))
	u.RawQuery = q.Encode()
	return u.String()
}

func numberToInt(v any) (int, bool) {
	switch n := v.(type) {
	case float64:
		return int(n), true
	case int:
		return n, true
	case json.Number:
		i, err := n.Int64()
		if err == nil {
			return int(i), true
		}
	case string:
		if i, err := strconv.Atoi(strings.TrimSpace(n)); err == nil {
			return i, true
		}
	}
	return 0, false
}

// reportCatalog records one discovery attempt in request_logs under the
// synthetic fetch-model name so an empty catalog is explainable.
func reportCatalog(endpoint, method string, start time.Time, status int, reqHeaders, respHeaders map[string]string, respBody any, errText string) {
	recordInternal(context.Background(), InternalCall{
		Model:         InternalModelFetchModels,
		UpstreamStyle: "models",
		Method:        method,
		URL:           endpoint,
		ReqHeaders:    reqHeaders,
		RespHeaders:   respHeaders,
		RespBody:      respBody,
		StatusCode:    status,
		Error:         errText,
		DurationMs:    float64(time.Since(start).Milliseconds()),
		Start:         start,
	})
}

// catalogRequestHeaders is the request-header projection stored in the internal
// log: the credential is always masked, the remaining headers are safe to keep.
func catalogRequestHeaders(token string, style constants.ApiStyle) map[string]string {
	out := map[string]string{"accept": "application/json"}
	if token != "" {
		if style == constants.ApiStyleAnthropic {
			out["x-api-key"] = "<redacted>"
			out["anthropic-version"] = anthropicVersion
		} else {
			out["authorization"] = "<redacted>"
		}
	}
	return out
}
