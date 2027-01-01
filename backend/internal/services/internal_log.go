package services

import (
	"context"
	"time"
)

// Synthetic model names operator-side calls are logged under, so they are
// recognisable in the Logs table and filterable by model.
const (
	InternalModelOAuthLogin       = "<oauth-login>"
	InternalModelOAuthRefresh     = "<oauth-refresh>"
	InternalModelOAuthDeviceLogin = "<oauth-device-login>"
	InternalModelOAuthDeviceToken = "<oauth-device-token>"
	InternalModelFetchModels      = "<fetch-provider-models>"
	InternalModelModelsDevSync    = "<models-dev-sync>"
)

// InternalCall is one upstream call the gateway makes on its own behalf rather
// than on a client's: an OAuth login / refresh, or a provider model-list fetch.
// These are recorded as request-log rows too, under a dedicated level so the
// client-request capture settings never apply to them.
type InternalCall struct {
	// Model is the synthetic model shown in the log row
	// ("<oauth-login>", "<oauth-refresh>", "<fetch-provider-models>").
	Model string
	// UpstreamStyle names what was called (the provider type, or "oauth").
	UpstreamStyle string
	ProviderID    int
	ProviderName  string
	KeyID         int
	UserSub       string
	Method        string
	URL           string
	ProxyURL      string
	ReqHeaders    map[string]string
	RespHeaders   map[string]string
	ReqBody       any
	RespBody      any
	StatusCode    int
	IP            string
	UserAgent     string
	Error         string
	DurationMs    float64
	Start         time.Time
}

// RecordInternalCall is assigned by the handlers package: only it owns the
// request-log writer, and services must not import it.
var RecordInternalCall func(InternalCall)

// internalScope is the attribution of an outbound call, carried from the entry
// point (which knows the provider, key and user) down to the HTTP helper, and
// through it to the log row.
type internalScope struct {
	providerID   int
	providerName string
	keyID        int
	userSub      string
	ip           string
	userAgent    string
}

type internalScopeKey struct{}

// WithInternalScope stamps the provider/key/user a later outbound call is
// attributed to. Callers without a request context pass context.Background().
func WithInternalScope(ctx context.Context, providerID int, providerName string, keyID int, userSub string) context.Context {
	return WithInternalScopeOperator(ctx, providerID, providerName, keyID, userSub, "", "")
}

// WithInternalScopeOperator additionally stamps the operator's client IP and
// user agent, so a user-triggered internal call (a manual catalog sync) is
// logged with who and from where it was made.
func WithInternalScopeOperator(ctx context.Context, providerID int, providerName string, keyID int, userSub, ip, userAgent string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, internalScopeKey{}, internalScope{
		providerID: providerID, providerName: providerName,
		keyID: keyID, userSub: userSub, ip: ip, userAgent: userAgent,
	})
}

func scopeFrom(ctx context.Context) internalScope {
	if ctx == nil {
		return internalScope{}
	}
	s, _ := ctx.Value(internalScopeKey{}).(internalScope)
	return s
}

// recordInternal writes one log row for an operator-side call, filling in the
// attribution the caller's context carries.
func recordInternal(ctx context.Context, call InternalCall) {
	if RecordInternalCall == nil {
		return
	}
	scope := scopeFrom(ctx)
	call.ProviderID, call.ProviderName = scope.providerID, scope.providerName
	call.KeyID, call.UserSub = scope.keyID, scope.userSub
	call.IP, call.UserAgent = scope.ip, scope.userAgent
	RecordInternalCall(call)
}

// redactedOAuthBody is the request projection stored for a token call: the
// grant type and scopes, never the code, verifier or refresh token.
func redactedOAuthBody(payload map[string]any) map[string]any {
	out := make(map[string]any, 3)
	for _, k := range []string{"grant_type", "client_id", "scope"} {
		if v, ok := payload[k]; ok {
			out[k] = v
		}
	}
	return out
}

// redactedOAuthResponse keeps the shape of a token response (which scopes came
// back, how long they last) and replaces every credential with a marker.
func redactedOAuthResponse(status int, body map[string]any) map[string]any {
	out := map[string]any{"status": status}
	if body == nil {
		return out
	}
	for _, k := range []string{"access_token", "refresh_token", "id_token"} {
		if _, ok := body[k]; ok {
			out[k] = "<redacted>"
		}
	}
	for _, k := range []string{"expires_in", "scope", "token_type"} {
		if v, ok := body[k]; ok {
			out[k] = v
		}
	}
	if e, ok := body["error"]; ok {
		out["error"] = e
	}
	return out
}

// modelListProjection is the response projection stored for a model-list fetch:
// the ids that came back (capped), or the upstream's error summary.
func modelListProjection(ids []string, errText string) any {
	if errText != "" {
		return map[string]any{"error": errText}
	}
	const maxIDs = 200
	out := map[string]any{"count": len(ids)}
	if len(ids) > maxIDs {
		out["models"] = ids[:maxIDs]
		out["truncated"] = true
		return out
	}
	out["models"] = ids
	return out
}
