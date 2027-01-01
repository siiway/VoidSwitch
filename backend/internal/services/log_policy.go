package services

import (
	"fmt"
	"strconv"
	"strings"
)

// Log capture levels. A level describes how much of one request is stored; the
// settings map each source (a successful call, a debug-enabled token, a failed
// call) onto one of them, and each level onto the minimum viewer it is shown to.
const (
	LogLevelNone    = 1 // routing chain only
	LogLevelHeaders = 2 // chain + redacted request/response headers
	LogLevelBodies  = 3 // chain + headers + request body + response body (SSE included)
	LogLevelError   = 4 // chain + non-SSE response body + the error message
	// LogLevelInternal marks an operator-side call the gateway makes on its own
	// behalf (an OAuth login/refresh, a provider model-list fetch) rather than a
	// client request. It always keeps headers and bodies, no capture setting
	// applies, and it is read at its own access tier — never as one of the four
	// client levels, which are keyed 1–4 in log_access_policy.
	LogLevelInternal = 5
)

// Viewer tiers, ordered by increasing privilege.
const (
	LogAccessUser           = "A" // the row's own user
	LogAccessRoleGroupAdmin = "B"
	LogAccessAdmin          = "C"
	LogAccessOwner          = "D"
)

// CapturePolicy is the source → level mapping.
type CapturePolicy struct {
	Success int
	Debug   int
	Error   int
}

// LevelFor returns the capture level for one request. A debug-enabled token wins
// over the outcome: the operator asked for those bodies explicitly.
//
// A zero-value policy (settings not loaded yet, or a caller that never set one)
// behaves like the pre-policy defaults rather than capturing nothing.
func (p CapturePolicy) LevelFor(debugEnabled, failed bool) int {
	if p.isZero() {
		p = CapturePolicy{Success: LogLevelNone, Debug: LogLevelBodies, Error: LogLevelError}
	}
	switch {
	case debugEnabled:
		return ClampCaptureLevel(p.Debug)
	case failed:
		return ClampCaptureLevel(p.Error)
	default:
		return ClampCaptureLevel(p.Success)
	}
}

func (p CapturePolicy) isZero() bool {
	return p.Success == 0 && p.Debug == 0 && p.Error == 0
}

// ClampCaptureLevel keeps a *configured* capture level inside the four client
// levels. Operator-side rows use LogLevelInternal, which a capture setting must
// never be able to produce: a misconfigured source would otherwise hide client
// traffic from the log list and the statistics.
func ClampCaptureLevel(level int) int {
	if level < LogLevelNone {
		return LogLevelNone
	}
	if level > LogLevelError {
		return LogLevelError
	}
	return level
}

// ClampLogLevel keeps a stored row level inside the supported range, including
// the operator-side level a capture setting cannot produce.
func ClampLogLevel(level int) int {
	if level < LogLevelNone {
		return LogLevelNone
	}
	if level == LogLevelInternal {
		return LogLevelInternal
	}
	if level > LogLevelError {
		return LogLevelError
	}
	return level
}

// IsInternalLevel reports whether a row records an operator-side call rather
// than a client request.
func IsInternalLevel(level int) bool { return level == LogLevelInternal }

// CapturePolicyFromSettings reads the source → level mapping, falling back to the
// behaviour the backend had before the mapping existed: successful requests keep
// only the chain, debug tokens keep everything, failures keep the error body.
func CapturePolicyFromSettings() CapturePolicy {
	p := CapturePolicy{Success: LogLevelNone, Debug: LogLevelBodies, Error: LogLevelError}
	if m, ok := GetSetting("log_capture_policy").(map[string]any); ok {
		p.Success = intFromAny(m["success"], p.Success)
		p.Debug = intFromAny(m["debug"], p.Debug)
		p.Error = intFromAny(m["error"], p.Error)
	}
	return p
}

// InternalLevelExclude is the SQL predicate that keeps operator-side rows out of
// client-traffic aggregates: request counts, tokens and success rates on the
// dashboard and the Statistics page describe what clients asked for, not what the
// gateway did on its own behalf. Rows written before the internal log level
// existed (legacy imports) carry log_level 0: they are recognised by their
// synthetic model name too, so an old model-list fetch or OAuth refresh never
// counts as client traffic.
var InternalLevelExclude = fmt.Sprintf(
	"log_level <> %d AND (model IS NULL OR model NOT IN ('%s','%s','%s','%s','%s','%s'))",
	LogLevelInternal,
	InternalModelOAuthLogin, InternalModelOAuthRefresh,
	InternalModelOAuthDeviceLogin, InternalModelOAuthDeviceToken,
	InternalModelFetchModels, InternalModelModelsDevSync,
)

// LogAccessTier returns the minimum viewer tier for a capture level.
func LogAccessTier(level int) string {
	if level == LogLevelInternal {
		read, _ := InternalAccessTiers()
		return read
	}
	def := defaultAccessFor(level)
	m, ok := GetSetting("log_access_policy").(map[string]any)
	if !ok {
		return def
	}
	raw, ok := m[levelKey(level)]
	if !ok {
		return def
	}
	s, ok := raw.(string)
	if !ok {
		return def
	}
	s = strings.ToUpper(strings.TrimSpace(s))
	switch s {
	case LogAccessUser, LogAccessRoleGroupAdmin, LogAccessAdmin, LogAccessOwner:
		return s
	}
	return def
}

// InternalAccessTiers returns the two tiers an operator-side row is shown at:
// who may read it at all, and who may read its captured bodies. They are
// separate because an admin needs the failure reason ("the provider rejected the
// refresh token") while the headers and bodies on those rows carry OAuth
// request detail a co-owner should keep to themselves.
//
// Defaults: admin for the row, (co-)owner for its debug detail.
func InternalAccessTiers() (read, debug string) {
	read, debug = LogAccessAdmin, LogAccessOwner
	m, ok := GetSetting("log_internal_access").(map[string]any)
	if !ok {
		return read, debug
	}
	read = tierFromAny(m["read"], read)
	debug = tierFromAny(m["debug"], debug)
	return read, debug
}

func tierFromAny(v any, def string) string {
	s, ok := v.(string)
	if !ok {
		return def
	}
	s = strings.ToUpper(strings.TrimSpace(s))
	switch s {
	case LogAccessUser, LogAccessRoleGroupAdmin, LogAccessAdmin, LogAccessOwner:
		return s
	}
	return def
}

func defaultAccessFor(level int) string {
	switch level {
	case LogLevelHeaders:
		return LogAccessAdmin
	case LogLevelBodies:
		return LogAccessOwner
	case LogLevelError:
		return LogAccessAdmin
	default:
		return LogAccessUser
	}
}

// LogAccessRank orders the tiers; higher may see everything a lower tier may.
func LogAccessRank(tier string) int {
	switch tier {
	case LogAccessOwner:
		return 4
	case LogAccessAdmin:
		return 3
	case LogAccessRoleGroupAdmin:
		return 2
	default:
		return 1
	}
}

func levelKey(level int) string {
	switch level {
	case LogLevelHeaders:
		return "2"
	case LogLevelBodies:
		return "3"
	case LogLevelError:
		return "4"
	default:
		return "1"
	}
}

func intFromAny(v any, def int) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case string:
		if i, err := strconv.Atoi(strings.TrimSpace(n)); err == nil {
			return i
		}
	}
	return def
}
