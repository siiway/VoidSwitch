package services

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/relaykit/relayconvert"
	"github.com/QuantumNous/new-api/relaykit/types"
)

// mediaDownloadMaxBytes bounds a single remote image/file fetched for protocol
// conversion, so a huge URL cannot exhaust memory.
const mediaDownloadMaxBytes = 25 << 20 // 25 MiB

// mediaDownloadTimeout bounds the whole fetch (connect + body).
const mediaDownloadTimeout = 20 * time.Second

// InstallMediaResolver registers the relaykit media resolver once. VoidSwitch
// never called SetMediaResolver before, so any request carrying image/file
// content (image_url, input_audio, file, video_url) failed with "relayconvert
// media resolver is not configured" while converting OpenAI→Anthropic. The
// resolver turns both base64 inline data and http(s) URLs into the base64 the
// target protocol needs.
func InstallMediaResolver() {
	installMediaResolver()
}

// installMediaResolver registers the relaykit media resolver once.
func installMediaResolver() {
	relayconvert.SetMediaResolver(relayconvert.MediaResolver{
		GetBase64Data:        resolveFileBase64,
		DecodeBase64FileData: decodeBase64FileData,
	})
}

// decodeBase64FileData splits a data URL ("data:<mime>;base64,<payload>") or a
// bare base64 string into (mimeType, rawBase64). Gemini conversion needs this
// for markdown-embedded images.
func decodeBase64FileData(s string) (string, string, error) {
	if strings.HasPrefix(strings.ToLower(s), "data:") {
		comma := strings.IndexByte(s, ',')
		if comma < 0 {
			return "", "", errors.New("malformed data URL")
		}
		meta := s[len("data:"):comma]
		payload := s[comma+1:]
		mime := meta
		if semi := strings.IndexByte(meta, ';'); semi >= 0 {
			mime = meta[:semi]
		}
		return mime, payload, nil
	}
	return "", s, nil
}

// resolveFileBase64 returns the base64 payload and MIME type for a FileSource.
// A base64 source is returned as-is (optionally detecting the MIME from a data
// URL prefix). A URL source is fetched over the default node group's egress
// routes (or directly) so image conversion honours the operator's proxy setup.
func resolveFileBase64(ctx context.Context, source types.FileSource, _ ...string) (string, string, error) {
	if source == nil {
		return "", "", errors.New("nil file source")
	}
	if !source.IsURL() {
		raw := source.GetRawData()
		// "data:<mime>;base64,<payload>" inline form.
		if strings.HasPrefix(strings.ToLower(raw), "data:") {
			mime, payload, err := decodeBase64FileData(raw)
			if err != nil {
				return "", "", err
			}
			return payload, mime, nil
		}
		mime := detectMediaType(raw)
		return raw, mime, nil
	}
	rawURL := source.GetRawData()
	data, mime, err := fetchURLBase64(ctx, rawURL)
	if err != nil {
		return "", "", err
	}
	return data, mime, nil
}

// fetchURLBase64 downloads a URL (over the default node group egress) and
// returns its base64 body plus the detected MIME type.
func fetchURLBase64(ctx context.Context, rawURL string) (string, string, error) {
	// MediaResolver is process-global and has no *gorm.DB handle, so it uses the
	// ambient default routes without a provider's node group (the common case).
	body, mime, err := downloadViaRoutes(ctx, rawURL)
	if err != nil {
		return "", "", err
	}
	return base64.StdEncoding.EncodeToString(body), mime, nil
}

// downloadViaRoutes fetches a URL through the default node group's egress
// routes, first success wins, falling back to a direct connection.
func downloadViaRoutes(ctx context.Context, rawURL string) ([]byte, string, error) {
	var lastErr error
	for _, e := range ResolveDefaultGroupRoutes(nil, "") {
		var resp *http.Response
		var err error
		switch e.NodeKind {
		case "agent":
			resp, err = SendThroughAgent(ctx, e, http.MethodGet, rawURL, nil, nil, mediaDownloadTimeout)
		case "direct":
			client := &http.Client{Timeout: mediaDownloadTimeout}
			var req *http.Request
			req, err = http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
			if err == nil {
				req.Header.Set("accept", "*/*")
				resp, err = client.Do(req)
			}
		default:
			var client *http.Client
			client, err = GetPool().Get(NewRoute(e.ProxyURL, e.LocalAddress), 15*time.Second, mediaDownloadTimeout)
			if err == nil {
				var req *http.Request
				req, err = http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
				if err == nil {
					req.Header.Set("accept", "*/*")
					resp, err = client.Do(req)
				}
			}
		}
		if err != nil {
			lastErr = err
			continue
		}
		func() { defer resp.Body.Close() }()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<10))
			lastErr = fmt.Errorf("media fetch returned HTTP %d", resp.StatusCode)
			continue
		}
		b, readErr := io.ReadAll(io.LimitReader(resp.Body, mediaDownloadMaxBytes+1))
		if readErr != nil {
			lastErr = readErr
			continue
		}
		if len(b) > mediaDownloadMaxBytes {
			lastErr = errors.New("media file exceeds the size limit")
			continue
		}
		return b, detectMime(resp), nil
	}
	if lastErr == nil {
		lastErr = errors.New("no egress route available")
	}
	return nil, "", lastErr
}

func detectMime(resp *http.Response) string {
	if resp == nil {
		return ""
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		if i := strings.IndexByte(ct, ';'); i >= 0 {
			ct = ct[:i]
		}
		return strings.TrimSpace(ct)
	}
	return ""
}

func detectMediaType(base64Data string) string {
	if strings.HasPrefix(strings.ToLower(base64Data), "data:") {
		mime, _, _ := decodeBase64FileData(base64Data)
		return mime
	}
	return ""
}
