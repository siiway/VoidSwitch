package services

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/siiway/voidswitch/internal/database"
	"gorm.io/gorm"
)

type catalogTransport struct {
	base      string
	route     Egress
	transport http.RoundTripper
}

func sameCatalogLoopback(base, host string) bool {
	u, err := url.Parse(base)
	return err == nil && strings.EqualFold(u.Hostname(), host) && net.ParseIP(host).IsLoopback()
}

func (t catalogTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.User != nil || req.URL.Hostname() == "" || (req.URL.Scheme != "http" && req.URL.Scheme != "https") {
		return nil, fmt.Errorf("invalid discovery destination")
	}
	if !sameOrigin(t.base, req.URL.String()) {
		ips, err := net.DefaultResolver.LookupNetIP(req.Context(), "ip", req.URL.Hostname())
		if err != nil || len(ips) == 0 {
			return nil, fmt.Errorf("cannot resolve catalog host")
		}
		baseHost := req.URL.Hostname()
		for _, ip := range ips {
			ip = ip.Unmap()
			if !ip.IsGlobalUnicast() || ip.IsPrivate() {
				if !ip.IsLoopback() || !sameCatalogLoopback(t.base, baseHost) {
					return nil, fmt.Errorf("disallowed catalog destination")
				}
			}
		}
		if tr, ok := t.transport.(*http.Transport); ok && t.route.NodeKind != "agent" && t.route.ProxyURL == nil {
			pinned := tr.Clone()
			defer pinned.CloseIdleConnections()
			dial := tr.DialContext
			if dial == nil {
				dial = (&net.Dialer{}).DialContext
			}
			pinned.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
				_, port, err := net.SplitHostPort(addr)
				if err != nil {
					return nil, err
				}
				return dial(ctx, network, net.JoinHostPort(ips[0].String(), port))
			}
			return pinned.RoundTrip(req)
		}
	}
	if t.route.NodeKind == "agent" {
		headers := map[string]string{}
		for k := range req.Header {
			headers[k] = req.Header.Get(k)
		}
		return SendThroughAgent(req.Context(), t.route, req.Method, req.URL.String(), headers, nil, 20*time.Second)
	}
	return t.transport.RoundTrip(req)
}

func catalogClient(db *gorm.DB, p *database.Provider, secret string) (*http.Client, error) {
	e := ResolveEgress(db, p, secret)
	pooled, err := GetPool().Get(NewRoute(e.ProxyURL, e.LocalAddress), 10*time.Second, 20*time.Second)
	if err != nil {
		return nil, err
	}
	return &http.Client{Timeout: 20 * time.Second, Transport: catalogTransport{ProviderBaseURL(p), e, pooled.Transport}}, nil
}
