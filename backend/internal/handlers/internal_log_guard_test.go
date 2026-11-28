package handlers

import (
	"testing"
	"time"

	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// TestRecordInternalCallKeepsDetailInTrail pins the single place a row's bodies
// live: the attempt trail. Writing them on the row as well stored every OAuth
// response and model list twice, and nothing reads the row-level columns.
func TestRecordInternalCallKeepsDetailInTrail(t *testing.T) {
	app := internalLogApp(t)
	app.RecordInternalCall(services.InternalCall{
		Model:      services.InternalModelFetchModels,
		Method:     "GET",
		URL:        "https://up.example/v1/models",
		StatusCode: 200,
		ReqHeaders: map[string]string{"authorization": "<redacted>"},
		RespBody:   map[string]any{"count": 1, "models": []string{"a"}},
		Start:      time.Now().UTC(),
	})

	var row struct {
		ReqHeaders    database.JSON
		ReqBody       database.JSON
		RespHeaders   database.JSON
		RespBody      database.JSON
		DebugAttempts database.JSON
		LatencyMs     *float64
	}
	if err := app.GDB.Model(&database.RequestLog{}).
		Select("req_headers", "req_body", "resp_headers", "resp_body", "debug_attempts", "latency_ms").
		Order("id desc").Limit(1).Scan(&row).Error; err != nil {
		t.Fatal(err)
	}
	if len(row.ReqHeaders) != 0 || len(row.ReqBody) != 0 || len(row.RespHeaders) != 0 || len(row.RespBody) != 0 {
		t.Fatalf("row-level body columns must stay empty: %q %q %q %q",
			row.ReqHeaders, row.ReqBody, row.RespHeaders, row.RespBody)
	}
	if len(row.DebugAttempts) == 0 {
		t.Fatal("the attempt trail must carry the detail")
	}
	if row.LatencyMs != nil {
		t.Fatalf("latency_ms is a connect time and does not apply here, got %v", *row.LatencyMs)
	}
}

// TestCaptureSettingsCannotProduceInternalLevel pins the guard that keeps a
// misconfigured source from hiding real client traffic: only the writer may use
// the operator-side level.
func TestCaptureSettingsCannotProduceInternalLevel(t *testing.T) {
	p := services.CapturePolicy{Success: services.LogLevelInternal, Debug: services.LogLevelInternal, Error: services.LogLevelInternal}
	for _, got := range []int{
		p.LevelFor(false, false), p.LevelFor(true, false), p.LevelFor(false, true),
	} {
		if got == services.LogLevelInternal {
			t.Fatalf("a capture setting produced the operator-side level")
		}
		if got > services.LogLevelError {
			t.Fatalf("level %d is outside the client range", got)
		}
	}
}
