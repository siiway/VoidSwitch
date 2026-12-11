package handlers

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

// relayTestApp builds an App whose gateway path reaches a Dispatcher stubbed
// out at the auth gate: the token maps to an admin user, so checkGatewayAccess
// passes with an empty sqlite schema beyond the queried tables. The dispatcher
// is not driven over HTTP; the streaming loop under test is relay's, fed by
// relaySSETest's fake DispatchResult.
func relayTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:relay-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.VoidToken{}, &database.User{}, &database.RequestLog{},
		&database.ExposedModel{}, &database.Route{}, &database.RouteUpstream{},
		&database.Provider{}, &database.RoleGroupMembership{}, &database.RoleGroupAdminship{},
		&database.UsageDaily{}, &database.SessionSpan{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	user := database.User{Sub: "u-relay", Role: "admin", Enabled: true,
		TeamIDs: database.JSONOf([]int{})}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("seed user: %v", err)
	}
	token := database.VoidToken{UserID: user.ID, TokenHash: core.HashToken("vt-relay"),
		Enabled: true, AllowedModels: database.JSONOf([]int{})}
	if err := db.Create(&token).Error; err != nil {
		t.Fatalf("seed token: %v", err)
	}
	m := database.ExposedModel{ModelID: "test-model", Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities: database.JSONOf(map[string]any{}), Modalities: database.JSONOf(map[string]any{})}
	if err := db.Create(&m).Error; err != nil {
		t.Fatalf("seed model: %v", err)
	}
	route := database.Route{ExposedModelID: m.ID, UpstreamSelectMode: "best", UpstreamRankAlgorithm: "weighted"}
	if err := db.Create(&route).Error; err != nil {
		t.Fatalf("seed route: %v", err)
	}
	if err := db.Create(&database.RouteUpstream{RouteID: route.ID, UpstreamModel: "upstream-model",
		Enabled: true, Weight: 1, KeyPool: "",
		CooldownStatusCodes: database.JSONOf([]int{})}).Error; err != nil {
		t.Fatalf("seed route upstream: %v", err)
	}
	return &App{GDB: db}
}

// stubDispatcher hands relay a canned DispatchResult.
type stubDispatcher struct {
	res *services.DispatchResult
}

func (s stubDispatcher) Do() (*services.DispatchResult, error) { return s.res, nil }
func (s stubDispatcher) Attempts() []*services.AttemptRecord   { return nil }

// relaySSETest invokes a.relay with the dispatcher stubbed to return res, so
// the streaming copy loop + heartbeat runs against a recorder.
func relaySSETest(t *testing.T, a *App, res *services.DispatchResult) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	orig := newGatewayDispatcher
	newGatewayDispatcher = func(*services.DispatchRequest) gatewayDispatcher {
		return stubDispatcher{res: res}
	}
	t.Cleanup(func() { newGatewayDispatcher = orig })

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions",
		strings.NewReader(`{"model":"test-model","stream":true,"messages":[]}`))
	c.Request.Header.Set("Authorization", "Bearer vt-relay")
	a.relay(c, constants.ApiStyleOpenAI, services.KindChat)
	return w
}

// relaySetIdleTimeout seeds stream_idle_timeout_seconds through a settings
// sqlite row and restores the shipped defaults afterwards.
func relaySetIdleTimeout(t *testing.T, seconds int) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:relay-set-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatalf("open settings sqlite: %v", err)
	}
	if err := db.AutoMigrate(&database.Setting{}); err != nil {
		t.Fatalf("migrate settings: %v", err)
	}
	if err := db.Create(&database.Setting{Key: "stream_idle_timeout_seconds", Value: database.JSONOf(seconds)}).Error; err != nil {
		t.Fatalf("seed setting: %v", err)
	}
	if _, err := services.LoadSettings(db); err != nil {
		t.Fatalf("load settings: %v", err)
	}
	t.Cleanup(func() {
		empty, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:relay-set-empty-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
		if err == nil {
			_ = empty.AutoMigrate(&database.Setting{})
			_, _ = services.LoadSettings(empty)
		}
	})
}

// The heartbeat writes an SSE comment (": ping") when the upstream is silent
// for >= heartbeatInterval, and passes data chunks through untouched. With
// stream_idle_timeout_seconds = 2 the heartbeat fires every 1s, so an idle
// upstream sees pings before the first chunk arrives, and the two must not
// corrupt each other's SSE frames.
func TestRelayStreamHeartbeatEmitsPings(t *testing.T) {
	a := relayTestApp(t)
	relaySetIdleTimeout(t, 2)

	pr, pw := io.Pipe()
	res := &services.DispatchResult{StatusCode: http.StatusOK, Stream: pr}
	go func() {
		time.Sleep(1300 * time.Millisecond)
		pw.Write([]byte("data: {\"chunk\":1}\n\n"))
		time.Sleep(200 * time.Millisecond)
		pw.Close()
	}()

	w := relaySSETest(t, a, res)

	body := w.Body.String()
	if strings.Count(body, ": ping\n\n") < 1 {
		t.Fatalf("expected heartbeat pings in the stream, got %q", body)
	}
	if !strings.Contains(body, "data: {\"chunk\":1}\n\n") {
		t.Fatalf("data chunk corrupted or missing: %q", body)
	}
	// Comments must not split an event: no ping lands inside a data frame.
	for _, frame := range strings.SplitAfter(body, "\n\n") {
		if strings.Contains(frame, ": ping") && strings.Contains(frame, "data:") {
			t.Fatalf("ping comment mixed into a data frame: %q", frame)
		}
	}
}

// An upstream that stays silent past stream_idle_timeout_seconds must end the
// relay: the read loop breaks (res.Stream closed by the heartbeat goroutine),
// UsageReady is waited on without deadlock and the request log is written.
func TestRelayStreamIdleTimeoutEndsStream(t *testing.T) {
	a := relayTestApp(t)
	relaySetIdleTimeout(t, 2)

	pr, pw := io.Pipe()
	ready := make(chan struct{})
	close(ready)
	res := &services.DispatchResult{StatusCode: http.StatusOK, Stream: pr, UsageReady: ready}
	// The pipe writer is never closed by the "upstream"; only the idle timeout
	// can end the stream.
	go func() {
		time.Sleep(5 * time.Second)
		pw.Close()
	}()

	w := relaySSETest(t, a, res)

	if strings.Contains(w.Body.String(), "data:") {
		t.Fatalf("idle upstream must produce no data frames: %q", w.Body.String())
	}
	var logs int64
	a.GDB.Model(&database.RequestLog{}).Where("model = ?", "test-model").Count(&logs)
	if logs != 1 {
		t.Fatalf("request log rows = %d, want 1 (relay must finish after the idle abort)", logs)
	}
}
