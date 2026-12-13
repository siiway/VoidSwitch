package services

import (
	"fmt"
	"net/url"
	"strings"

	"github.com/siiway/voidswitch/internal/services/providers"
)

// CatalogModelMetadata is the structured metadata a discovery entry may carry.
// It maps onto both the snapshot and extra-model columns.
type CatalogModelMetadata struct {
	DisplayName  *string
	Description  *string
	LimitContext *int
	LimitInput   *int
	LimitOutput  *int
	Modalities   map[string]any
	Capabilities map[string]any
	Extra        map[string]any
	Structured   map[string]any
}

// CatalogURLInfo describes a resolved discovery URL for the settings preview.
type CatalogURLInfo struct {
	ResolvedURL string
	Origin      string
	BaseOrigin  string
	SameOrigin  bool
	Warning     string
}

// resolveCatalogPath joins a base URL and a models path.
//
//   - ""            -> base directory + "models" (…/v1 -> …/v1/models)
//   - "models"      -> directory-relative (base treated as a directory)
//   - "v1/models"   -> directory-relative
//   - "/v1/models"  -> site root (host root, ignoring the base path)
//   - "https://…"   -> verbatim, validated
func resolveCatalogPath(baseURL, rawPath string) (string, error) {
	base, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || base.User != nil || base.Hostname() == "" || (base.Scheme != "https" && base.Scheme != "http") {
		return "", fmt.Errorf("invalid base URL")
	}
	path := strings.TrimSpace(rawPath)
	if path == "" {
		path = "models"
	}
	ref, err := url.Parse(path)
	if err != nil || ref.User != nil || ref.Fragment != "" || strings.HasPrefix(path, "//") {
		return "", fmt.Errorf("invalid discovery URL")
	}
	if !strings.HasSuffix(base.Path, "/") {
		base.Path += "/"
		if base.RawPath != "" {
			base.RawPath += "/"
		}
	}
	resolved := base.ResolveReference(ref)
	if resolved.Hostname() == "" || (resolved.Scheme != "https" && resolved.Scheme != "http") {
		return "", fmt.Errorf("invalid discovery URL")
	}
	return resolved.String(), nil
}

// originOf returns "scheme://host[:port]" for a URL, normalising the default
// port so "https://a" and "https://a:443" compare equal.
func originOf(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	port := u.Port()
	switch {
	case port == "" && u.Scheme == "https":
		port = "443"
	case port == "" && u.Scheme == "http":
		port = "80"
	}
	return strings.ToLower(u.Scheme) + "://" + host + ":" + port
}

// sameOrigin reports whether two URLs share scheme, host and port.
func sameOrigin(a, b string) bool {
	oa, ob := originOf(a), originOf(b)
	return oa != "" && oa == ob
}

// ResolveCatalogURL computes the discovery endpoint from the provider base URL
// and an optional operator-supplied sync path/URL.
func ResolveCatalogURL(baseURL, rawPath string) (string, error) {
	return resolveCatalogPath(baseURL, rawPath)
}

// CatalogURLInfoFor builds the settings-preview view for a provider.
func CatalogURLInfoFor(baseURL, rawPath, effectiveURL string) CatalogURLInfo {
	info := CatalogURLInfo{
		ResolvedURL: effectiveURL,
		BaseOrigin:  originOf(baseURL),
		Origin:      originOf(effectiveURL),
		SameOrigin:  sameOrigin(baseURL, effectiveURL),
	}
	if info.BaseOrigin != "" && !info.SameOrigin {
		// Cross-origin sources are always fetched anonymously.
	}
	// An Anthropic-style provider whose base URL carries no version segment is
	// ambiguous: the request may land on "/models" without "/v1".
	if strings.Contains(strings.ToLower(baseURL), "anthropic") {
		u, err := url.Parse(strings.TrimSpace(baseURL))
		if err == nil {
			p := strings.TrimRight(u.Path, "/")
			segments := strings.Split(strings.Trim(p, "/"), "/")
			last := ""
			if len(segments) > 0 {
				last = segments[len(segments)-1]
			}
			if last == "" || !strings.HasPrefix(last, "v") {
				info.Warning = "The base URL has no version segment; the models endpoint may be requested without /v1."
			}
		}
	}
	return info
}

// DefaultCatalogURL is the adapter's built-in models endpoint. Providers that
// embed credential-derived values in the URL (Cloudflare's account id) implement
// CatalogDiscoverer; everything else uses ModelsURL().
func DefaultCatalogURL(adapter providers.ProviderInterface, apiKey string) (string, error) {
	if d, ok := adapter.(providers.CatalogDiscoverer); ok {
		return d.CatalogEndpoint(apiKey)
	}
	return adapter.ModelsURL(), nil
}

// extractCatalogMetadata reads structured metadata out of one upstream model
// entry. Upstreams disagree on field names, so several spellings are accepted;
// absent fields stay nil/empty rather than being invented.
func extractCatalogMetadata(item any) CatalogModelMetadata {
	m := CatalogModelMetadata{
		Modalities:   map[string]any{},
		Capabilities: map[string]any{},
		Extra:        map[string]any{},
		Structured:   map[string]any{},
	}
	obj, ok := item.(map[string]any)
	if !ok {
		return m
	}
	str := func(keys ...string) *string {
		for _, k := range keys {
			if s, ok := obj[k].(string); ok && strings.TrimSpace(s) != "" {
				v := s
				return &v
			}
		}
		return nil
	}
	num := func(keys ...string) *int {
		for _, k := range keys {
			switch v := obj[k].(type) {
			case float64:
				n := int(v)
				return &n
			case int:
				n := v
				return &n
			}
		}
		return nil
	}
	m.DisplayName = str("display_name", "displayName", "name")
	m.Description = str("description")
	m.LimitContext = num("context_length", "context_window", "max_context_length", "max_context_tokens")
	m.LimitInput = num("max_input_tokens", "input_token_limit")
	m.LimitOutput = num("max_output_tokens", "max_tokens", "output_token_limit")

	if limit, ok := obj["limit"].(map[string]any); ok {
		if m.LimitContext == nil {
			if v, ok := limit["context"].(float64); ok {
				n := int(v)
				m.LimitContext = &n
			}
		}
		if m.LimitInput == nil {
			if v, ok := limit["input"].(float64); ok {
				n := int(v)
				m.LimitInput = &n
			}
		}
		if m.LimitOutput == nil {
			if v, ok := limit["output"].(float64); ok {
				n := int(v)
				m.LimitOutput = &n
			}
		}
	}

	if mods, ok := obj["modalities"].(map[string]any); ok {
		for k, v := range mods {
			m.Modalities[k] = v
		}
	}
	if arch, ok := obj["architecture"].(map[string]any); ok {
		if in, ok := arch["input_modalities"]; ok {
			m.Modalities["input"] = in
		}
		if out, ok := arch["output_modalities"]; ok {
			m.Modalities["output"] = out
		}
		m.Extra["architecture"] = arch
	}
	if caps, ok := obj["capabilities"].(map[string]any); ok {
		for k, v := range caps {
			m.Capabilities[k] = v
		}
	}
	// Everything else the upstream sent is preserved verbatim for reference.
	known := map[string]bool{
		"id": true, "name": true, "display_name": true, "displayName": true,
		"description": true, "limit": true, "modalities": true, "architecture": true,
		"capabilities": true, "context_length": true, "context_window": true,
		"max_context_length": true, "max_context_tokens": true, "max_input_tokens": true,
		"input_token_limit": true, "max_output_tokens": true, "max_tokens": true,
		"output_token_limit": true,
	}
	for k, v := range obj {
		if !known[k] {
			m.Structured[k] = v
		}
	}
	return m
}
