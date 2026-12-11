package services

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

type oauthEgressKey struct{}

type oauthEgress struct {
	db     *gorm.DB
	routes []Egress
}

// WithProviderEgress makes the OAuth calls made under ctx (login, device flow,
// token refresh) leave through the provider's node group, the same way its
// requests do. Without it they go out directly, which an auth endpoint that
// blocks the server's region answers with a 403.
func WithProviderEgress(ctx context.Context, db *gorm.DB, provider *database.Provider, secretKey string) context.Context {
	if db == nil || provider == nil {
		return ctx
	}
	return context.WithValue(ctx, oauthEgressKey{}, &oauthEgress{db: db, routes: ResolveEgressRoutes(db, provider, secretKey)})
}

// withProviderEgressByID is WithProviderEgress for a caller that only knows the
// provider id; a context that already carries an egress is left alone.
func withProviderEgressByID(ctx context.Context, db *gorm.DB, providerID int, secretKey string) context.Context {
	if db == nil || ctx.Value(oauthEgressKey{}) != nil {
		return ctx
	}
	var p database.Provider
	if err := db.First(&p, providerID).Error; err != nil {
		return ctx
	}
	return WithProviderEgress(ctx, db, &p, secretKey)
}

// oauthRoutes lists the routes an OAuth call may take, best first; a context
// without a provider egress yields the single process-level direct route.
func oauthRoutes(ctx context.Context) ([]Egress, *gorm.DB) {
	if v, ok := ctx.Value(oauthEgressKey{}).(*oauthEgress); ok && len(v.routes) > 0 {
		return v.routes, v.db
	}
	return []Egress{{NodeKind: "direct"}}, nil
}

type cancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c cancelOnClose) Close() error {
	err := c.ReadCloser.Close()
	c.cancel()
	return err
}

// SendViaEgress performs one HTTP call over one egress route. A bare direct
// route (no node) keeps the process defaults, including HTTP(S)_PROXY from the
// environment; every other route goes through its node.
func SendViaEgress(ctx context.Context, e Egress, method, url string, headers map[string]string, body []byte, timeout time.Duration) (*http.Response, error) {
	if e.NodeKind == "agent" {
		// These calls are short, non-streaming exchanges (OAuth token refresh),
		// so the whole exchange keeps the deadline; SendThroughAgent itself only
		// bounds connect + response headers to leave streaming relays uncut.
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		resp, err := SendThroughAgent(reqCtx, e, method, url, headers, body, timeout)
		if err != nil {
			cancel()
			return nil, err
		}
		resp.Body = cancelOnClose{resp.Body, cancel}
		return resp, nil
	}
	var client *http.Client
	if e.NodeID == 0 && e.ProxyURL == nil && e.LocalAddress == nil {
		client = &http.Client{}
	} else {
		var err error
		client, err = GetPool().Get(NewRoute(e.ProxyURL, e.LocalAddress), 15*time.Second, timeout)
		if err != nil {
			return nil, err
		}
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	req, err := http.NewRequestWithContext(reqCtx, method, url, bytes.NewReader(body))
	if err != nil {
		cancel()
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		cancel()
		return nil, err
	}
	resp.Body = cancelOnClose{resp.Body, cancel}
	return resp, nil
}

// retryableOAuthStatus marks answers that may come from the route rather than
// the auth server: a blocked region (403), a rate limit or an outage.
func retryableOAuthStatus(status int) bool {
	return status == http.StatusForbidden || status == http.StatusRequestTimeout ||
		status == http.StatusTooEarly || status == http.StatusTooManyRequests || status >= 500
}

// oauthDo sends one OAuth call, trying the next route when a route fails to
// connect or answers with a retryable status. It returns the response of the
// last route tried together with that route.
func oauthDo(ctx context.Context, method, url string, headers map[string]string, body []byte, timeout time.Duration) (*http.Response, Egress, error) {
	routes, db := oauthRoutes(ctx)
	var lastErr error
	for i, e := range routes {
		last := i == len(routes)-1
		start := time.Now()
		resp, err := SendViaEgress(ctx, e, method, url, headers, body, timeout)
		if err != nil {
			lastErr = err
			if db != nil {
				recordNodeHealthDB(ctx, db, e.NodeID, false, 0)
			}
			if last || ctx.Err() != nil {
				return nil, e, err
			}
			continue
		}
		if db != nil {
			recordNodeHealthDB(ctx, db, e.NodeID, true, float64(time.Since(start).Milliseconds()))
		}
		if !last && retryableOAuthStatus(resp.StatusCode) {
			io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
			resp.Body.Close()
			continue
		}
		return resp, e, nil
	}
	return nil, Egress{}, lastErr
}
