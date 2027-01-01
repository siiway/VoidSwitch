package handlers

import (
	"fmt"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// loadShippedLogPolicy restores the defaults the policy reads (an earlier test in
// this package may have loaded its own mapping into the process-wide cache).
func loadShippedLogPolicy(t *testing.T) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:policy-shipped-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&database.Setting{}); err != nil {
		t.Fatal(err)
	}
	if _, err := services.LoadSettings(db); err != nil {
		t.Fatal(err)
	}
}

// internalRow is the projection the sqlite driver can scan back: it refuses to
// read a stored `ts` into a time.Time, and those columns are irrelevant here.
type internalRow struct {
	Model       *string
	TokenID     *int
	LogLevel    int16
	Success     bool
	ReqStatus   *string
	Error       *string
	ProviderID  *int
	KeyID       *int
	UserSub     *string
	TotalTokens int64
	Debug       bool
}

func readInternalRow(t *testing.T, app *App) internalRow {
	t.Helper()
	var out internalRow
	if err := app.GDB.Model(&database.RequestLog{}).
		Select("model", "token_id", "log_level", "success", "req_status", "error",
			"provider_id", "key_id", "user_sub", "total_tokens", "debug").
		Order("id desc").Limit(1).Scan(&out).Error; err != nil {
		t.Fatal(err)
	}
	return out
}

func internalLogApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:internal-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&database.RequestLog{}, &database.Setting{}); err != nil {
		t.Fatal(err)
	}
	return &App{GDB: db}
}

// TestRecordInternalCallRow pins what an operator-side log row carries: the
// synthetic model, the attribution, the dedicated level, and no token or usage.
func TestRecordInternalCallRow(t *testing.T) {
	app := internalLogApp(t)
	app.RecordInternalCall(services.InternalCall{
		Model:         "<oauth-refresh>",
		UpstreamStyle: "oauth",
		ProviderID:    4,
		ProviderName:  "claude",
		KeyID:         9,
		UserSub:       "sub-admin",
		Method:        "POST",
		URL:           "https://platform.claude.com/v1/oauth/token",
		StatusCode:    200,
		ReqHeaders:    map[string]string{"authorization": "<redacted>"},
		ReqBody:       map[string]any{"grant_type": "refresh_token"},
		RespBody:      map[string]any{"access_token": "<redacted>"},
		DurationMs:    42,
		Start:         time.Now().UTC().Add(-time.Second),
	})

	row := readInternalRow(t, app)
	if row.Model == nil || *row.Model != "<oauth-refresh>" {
		t.Fatalf("model = %v", row.Model)
	}
	if row.TokenID != nil {
		t.Fatalf("an operator-side row has no Void-Token, got %v", *row.TokenID)
	}
	if row.LogLevel != services.LogLevelInternal {
		t.Fatalf("log_level = %d, want %d", row.LogLevel, services.LogLevelInternal)
	}
	if !row.Success || row.ReqStatus == nil || *row.ReqStatus != "completed" {
		t.Fatalf("success=%v status=%v", row.Success, row.ReqStatus)
	}
	if row.ProviderID == nil || *row.ProviderID != 4 || row.KeyID == nil || *row.KeyID != 9 {
		t.Fatalf("attribution lost: provider=%v key=%v", row.ProviderID, row.KeyID)
	}
	if row.UserSub == nil || *row.UserSub != "sub-admin" {
		t.Fatalf("user = %v", row.UserSub)
	}
	if row.TotalTokens != 0 {
		t.Fatal("an OAuth call consumes no tokens")
	}
	if !row.Debug {
		t.Fatal("the dedicated level always keeps its detail")
	}
}

func TestRecordInternalCallFailure(t *testing.T) {
	app := internalLogApp(t)
	app.RecordInternalCall(services.InternalCall{
		Model: "<oauth-login>", StatusCode: 401, Error: "HTTP 401: invalid_grant",
	})
	row := readInternalRow(t, app)
	if row.Success {
		t.Fatal("a rejected call is not a success")
	}
	if row.ReqStatus == nil || *row.ReqStatus != "error" {
		t.Fatalf("status = %v, want error", row.ReqStatus)
	}
	if row.Error == nil || *row.Error == "" {
		t.Fatal("the failure reason must be kept")
	}
}

// TestInternalRowVisibility pins the split the user asked for: an admin sees the
// row, only a (co-)owner sees its request/response detail.
func TestInternalRowVisibility(t *testing.T) {
	app := internalLogApp(t)
	loadShippedLogPolicy(t)
	row := &database.RequestLog{
		Success:         true,
		LogLevel:        services.LogLevelInternal,
		AttemptsSummary: database.JSON(`[{"attempt":1,"url":"https://auth.example/token"}]`),
		DebugAttempts:   database.JSON(`[{"attempt":1,"req_headers":{"authorization":"<redacted>"},"req_body":{"grant_type":"refresh_token"}}]`),
	}

	admin := app.logVisibilityFor(row, &core.UserView{Role: "admin"})
	if admin.headers || admin.bodies {
		t.Fatalf("an admin must not read the captured detail: %+v", admin)
	}
	owner := app.logVisibilityFor(row, &core.UserView{Role: "owner"})
	if !owner.headers || !owner.bodies {
		t.Fatalf("an owner reads everything: %+v", owner)
	}
	coOwner := app.logVisibilityFor(row, &core.UserView{Role: "co-owner"})
	if !coOwner.bodies {
		t.Fatalf("a co-owner reads bodies too: %+v", coOwner)
	}
	member := app.logVisibilityFor(row, &core.UserView{Role: "member"})
	if member.headers || member.bodies {
		t.Fatalf("a member must not read an operator-side row: %+v", member)
	}
}

// TestInternalRowsHiddenFromLowerViewers proves the list and the detail agree: a
// member's traffic scope excludes operator-side rows entirely.
func TestInternalRowsHiddenFromLowerViewers(t *testing.T) {
	app := internalLogApp(t)
	loadShippedLogPolicy(t)
	sub := "sub-member"
	rows := []database.RequestLog{
		{TS: time.Now().UTC(), Success: true, UserSub: &sub, Model: strPtr("gpt"), LogLevel: services.LogLevelNone},
		{TS: time.Now().UTC(), Success: true, UserSub: &sub, Model: strPtr("<oauth-login>"), LogLevel: services.LogLevelInternal},
	}
	for i := range rows {
		if err := app.GDB.Create(&rows[i]).Error; err != nil {
			t.Fatal(err)
		}
	}

	member := &core.UserView{Role: "member", User: &database.User{Sub: sub}}
	var models []string
	if err := app.requestLogScope(app.GDB.Model(&database.RequestLog{}), member).
		Pluck("model", &models).Error; err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || models[0] != "gpt" {
		t.Fatalf("a member must only see client traffic, got %v", models)
	}

	if app.visibleRequestLog(&rows[1], member) {
		t.Fatal("a member must not open an operator-side row by id")
	}
	if !app.visibleRequestLog(&rows[1], &core.UserView{Role: "admin"}) {
		t.Fatal("an admin may open the row")
	}
}

// TestAggregatesExcludeInternalRows keeps the dashboard and the Statistics page
// describing client traffic only.
func TestAggregatesExcludeInternalRows(t *testing.T) {
	app := internalLogApp(t)
	now := time.Now().UTC()
	rows := []database.RequestLog{
		{TS: now, Success: true, Model: strPtr("gpt"), LogLevel: services.LogLevelNone, TotalTokens: 10},
		{TS: now, Success: true, Model: strPtr("<fetch-provider-models>"), LogLevel: services.LogLevelInternal},
	}
	for i := range rows {
		if err := app.GDB.Create(&rows[i]).Error; err != nil {
			t.Fatal(err)
		}
	}
	var counted int64
	app.GDB.Model(&database.RequestLog{}).
		Where("ts >= ? AND "+services.InternalLevelExclude, now.Add(-time.Hour)).Count(&counted)
	if counted != 1 {
		t.Fatalf("aggregate counted %d rows, want 1", counted)
	}
}

// Legacy operator-side rows (written before log_level=5 existed) carry level 0
// and are recognisable only by their synthetic model name. They must not count
// as client traffic in aggregates either.
func TestAggregatesExcludeLegacyInternalRows(t *testing.T) {
	app := internalLogApp(t)
	now := time.Now().UTC()
	rows := []database.RequestLog{
		{TS: now, Success: true, Model: strPtr("gpt"), LogLevel: services.LogLevelNone, TotalTokens: 10},
		{TS: now, Success: true, Model: strPtr(services.InternalModelOAuthRefresh), LogLevel: 0, TotalTokens: 99},
		{TS: now, Success: true, Model: strPtr(services.InternalModelFetchModels), LogLevel: 0},
	}
	for i := range rows {
		if err := app.GDB.Create(&rows[i]).Error; err != nil {
			t.Fatal(err)
		}
	}
	var counted int64
	app.GDB.Model(&database.RequestLog{}).
		Where("ts >= ? AND "+services.InternalLevelExclude, now.Add(-time.Hour)).Count(&counted)
	if counted != 1 {
		t.Fatalf("aggregate counted %d rows, want 1", counted)
	}
}
