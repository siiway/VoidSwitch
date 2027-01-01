package handlers

import (
	"time"

	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// keyIDOf dereferences an optional key id for log attribution (0 when the call
// used a pasted token instead of a saved key).
func keyIDOf(id *int) int {
	if id == nil {
		return 0
	}
	return *id
}

// RecordInternalCall persists one operator-side upstream call (an OAuth login or
// refresh, a provider model-list fetch). It deliberately bypasses logRequest:
// requestLogInfo describes a client request — token, session, dispatch attempts,
// usage — none of which these calls have.
//
// Wired into services.RecordInternalCall at startup, so the two surfaces share
// one table and one retention policy.
func (a *App) RecordInternalCall(call services.InternalCall) {
	if a == nil || a.GDB == nil {
		return
	}
	start := call.Start
	if start.IsZero() {
		start = time.Now().UTC()
	}
	end := start.Add(time.Duration(call.DurationMs) * time.Millisecond)
	success := call.Error == "" && (call.StatusCode == 0 || (call.StatusCode >= 200 && call.StatusCode < 300))
	reqStatus := "completed"
	if !success {
		reqStatus = "error"
	}

	// The trail is the only place a row's bodies live: the detail view renders
	// attempts, never the row-level columns, so writing both would store every
	// OAuth response and model list twice.
	attempt := services.AttemptRecord{
		Attempt:     1,
		ReqHeaders:  call.ReqHeaders,
		ReqBody:     call.ReqBody,
		RespHeaders: call.RespHeaders,
		RespBody:    call.RespBody,
	}
	if call.Method != "" {
		attempt.Method = &call.Method
	}
	if call.URL != "" {
		attempt.URL = &call.URL
	}
	if call.StatusCode != 0 {
		attempt.StatusCode = &call.StatusCode
	}
	if call.Error != "" {
		attempt.Error = &call.Error
	}
	if call.DurationMs > 0 {
		attempt.DurationMs = &call.DurationMs
	}
	if call.ProviderName != "" {
		attempt.Provider = &call.ProviderName
	}
	if call.ProviderID != 0 {
		attempt.ProviderID = &call.ProviderID
	}
	if call.KeyID != 0 {
		attempt.KeyID = &call.KeyID
	}
	if call.ProxyURL != "" {
		attempt.ProxyURL = &call.ProxyURL
	}

	// latency_ms stays unset: on client rows it is the upstream *connect* time,
	// which an OAuth or catalog call has no comparable measurement for, and
	// started_at → finished_at already carries the duration.
	row := database.RequestLog{
		TS:               start.UTC(),
		StartedAt:        ptrTime(start.UTC()),
		FinishedAt:       ptrTime(end.UTC()),
		ReqStatus:        &reqStatus,
		Success:          success,
		Stream:           false,
		Attempts:         1,
		ProviderAttempts: 1,
		NetworkAttempts:  1,
		Debug:            true,
		// The dedicated level: the client capture settings never apply, and the
		// access policy reads it at its own tier.
		LogLevel:  int16(services.LogLevelInternal),
		ReqMethod: nullableStr(call.Method),
		Model:     nullableStr(call.Model),
		// "internal" is not a wire protocol: it keeps the detail dialog's
		// "inbound → upstream" line from rendering "?→oauth".
		InboundStyle:    strPtr("internal"),
		UpstreamStyle:   nullableStr(call.UpstreamStyle),
		AttemptsSummary: jsonRaw([]services.AttemptRecord{attempt.Chain()}),
		DebugAttempts:   jsonRaw([]services.AttemptRecord{attempt.Full()}),
	}
	if call.ProviderID != 0 {
		row.ProviderID = &call.ProviderID
	}
	if call.ProviderName != "" {
		row.ProviderName = &call.ProviderName
	}
	if call.KeyID != 0 {
		row.KeyID = &call.KeyID
	}
	if call.UserSub != "" {
		row.UserSub = &call.UserSub
	}
	if call.IP != "" {
		row.ClientIP = strPtr(call.IP)
	}
	if call.UserAgent != "" {
		row.UserAgent = strPtr(call.UserAgent)
	}
	if call.StatusCode != 0 {
		row.StatusCode = &call.StatusCode
	}
	if call.URL != "" {
		row.UpstreamURL = &call.URL
	}
	if call.ProxyURL != "" {
		row.ProxyURL = &call.ProxyURL
	}
	if call.Error != "" {
		row.Error = &call.Error
	}
	_ = a.GDB.Create(&row).Error
}
