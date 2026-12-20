package services

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/config"
	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

func cooldownTestTimeColumns(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := db.Exec("DROP INDEX idx_upstream_cooldowns_until").Error; err != nil {
		t.Fatalf("drop SQLite cooldown time index: %v", err)
	}
	for _, column := range []string{"until", "triggered_at"} {
		if err := db.Exec("ALTER TABLE upstream_cooldowns DROP COLUMN " + column).Error; err != nil {
			t.Fatalf("drop SQLite cooldown %s: %v", column, err)
		}
		if err := db.Exec("ALTER TABLE upstream_cooldowns ADD COLUMN " + column + " datetime").Error; err != nil {
			t.Fatalf("add SQLite cooldown %s: %v", column, err)
		}
	}
	if err := db.Exec("CREATE INDEX idx_upstream_cooldowns_until ON upstream_cooldowns(until)").Error; err != nil {
		t.Fatalf("restore SQLite cooldown time index: %v", err)
	}
}

func TestResolveCooldownFallback(t *testing.T) {
	for _, tc := range []struct {
		name, route, global string
		want                bool
	}{
		{"route ignore overrides global fail fast", "ignore_cooldown", "fail_fast", true},
		{"global ignore inherited", "", "ignore_cooldown", true},
		{"route fail fast overrides global ignore", "fail_fast", "ignore_cooldown", false},
		{"global fail fast inherited", "", "fail_fast", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setTestSettings(t, map[string]any{"upstream_all_cooled_behavior": tc.global})
			db := newTestDB(t)
			seedDispatch(t, db, "http://localhost", "secret")
			if err := db.Model(&database.Route{}).Where("id = ?", 1).Update("upstream_all_cooled_behavior", tc.route).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&database.UpstreamCooldown{ProviderID: 1, UpstreamModel: "upstream-model", Until: time.Now().Add(time.Hour)}).Error; err != nil {
				t.Fatal(err)
			}
			var provider database.Provider
			if err := db.First(&provider).Error; err != nil {
				t.Fatal(err)
			}
			provider.ID = 0
			provider.UUID, provider.Slug, provider.Name = "keyless", "keyless", "keyless"
			if err := db.Create(&provider).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&database.RouteUpstream{RouteID: 1, ProviderID: &provider.ID, UpstreamModel: "unavailable", Enabled: true, GroupPosition: 1, CooldownStatusCodes: database.JSONOf([]int{})}).Error; err != nil {
				t.Fatal(err)
			}
			d := NewDispatcher(&DispatchRequest{DB: db, ExposedModel: "test-model"})
			err := d.resolve()
			if (err == nil) != tc.want {
				t.Fatalf("resolve error = %v, want usable = %v", err, tc.want)
			}
			if tc.want && (len(d.seq) != 1 || d.seq[0].Provider.ID != 1) {
				t.Fatalf("unexpected fallback candidates: %+v", d.seq)
			}
			var key database.ApiKey
			if err := db.First(&key).Error; err != nil {
				t.Fatal(err)
			}
			key.ID, key.ProviderID, key.KeyHash = 0, provider.ID, "healthy"
			if err := db.Create(&key).Error; err != nil {
				t.Fatal(err)
			}
			d = NewDispatcher(&DispatchRequest{DB: db, ExposedModel: "test-model"})
			if err := d.resolve(); err != nil {
				t.Fatal(err)
			}
			wantCount := 1
			if tc.want {
				wantCount++
			}
			if len(d.seq) != wantCount || d.seq[0].Provider.ID != provider.ID || (tc.want && d.seq[1].Provider.ID != 1) {
				t.Fatalf("unexpected candidate order: %+v", d.seq)
			}
		})
	}
}

func TestResolveCooldownFallbackKeepsEligibility(t *testing.T) {
	for _, state := range []string{"healthy", "disabled-provider", "disabled-upstream", "disabled-key", "limited-key", "wrong-pool"} {
		t.Run(state, func(t *testing.T) {
			setTestSettings(t, map[string]any{"upstream_all_cooled_behavior": "ignore_cooldown"})
			db := newTestDB(t)
			seedDispatch(t, db, "http://localhost", "secret")
			if err := db.Exec("ALTER TABLE api_keys DROP COLUMN rate_limit_until").Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Exec("ALTER TABLE api_keys ADD COLUMN rate_limit_until datetime").Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&database.UpstreamCooldown{ProviderID: 1, UpstreamModel: "upstream-model", Until: time.Now().Add(time.Hour)}).Error; err != nil {
				t.Fatal(err)
			}
			var updateErr error
			switch state {
			case "disabled-provider":
				updateErr = db.Model(&database.Provider{}).Where("id = ?", 1).Update("enabled", false).Error
			case "disabled-upstream":
				updateErr = db.Model(&database.RouteUpstream{}).Where("id = ?", 1).Update("enabled", false).Error
			case "disabled-key":
				updateErr = db.Model(&database.ApiKey{}).Where("id = ?", 1).Update("status", "disabled").Error
			case "limited-key":
				updateErr = db.Model(&database.ApiKey{}).Where("id = ?", 1).Update("rate_limit_until", time.Now().Add(time.Hour)).Error
			case "wrong-pool":
				updateErr = db.Model(&database.RouteUpstream{}).Where("id = ?", 1).Update("key_pool", "other").Error
			}
			if updateErr != nil {
				t.Fatalf("seed %s: %v", state, updateErr)
			}
			d := NewDispatcher(&DispatchRequest{DB: db, ExposedModel: "test-model"})
			if err := d.resolve(); (err == nil) != (state == "healthy") {
				t.Fatalf("state %s: resolve error = %v", state, err)
			}
		})
	}
}

func TestDispatchRepeatedCooldownFallbackRespectsBudget(t *testing.T) {
	for _, limits := range []struct{ global, route, want int }{{1, 3, 1}, {3, 1, 1}, {3, 2, 2}} {
		t.Run(fmt.Sprintf("global_%d_route_%d", limits.global, limits.route), func(t *testing.T) {
			setTestSettings(t, map[string]any{"upstream_all_cooled_behavior": "ignore_cooldown", "max_provider_attempts": limits.global})
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls++
				w.WriteHeader(http.StatusBadGateway)
				_, _ = w.Write([]byte(`{"error":"temporary upstream failure"}`))
			}))
			defer srv.Close()
			db := newTestDB(t)
			seedDispatch(t, db, srv.URL, "secret")
			cooldownTestTimeColumns(t, db)
			if err := db.Model(&database.Route{}).Where("id = ?", 1).Updates(map[string]any{"max_upstream_attempts": limits.route, "upstream_all_cooled_behavior": "ignore_cooldown"}).Error; err != nil {
				t.Fatal(err)
			}
			var key database.ApiKey
			if err := db.First(&key).Error; err != nil {
				t.Fatal(err)
			}
			key.ID = 0
			key.KeyHash = "second"
			if err := db.Create(&key).Error; err != nil {
				t.Fatal(err)
			}
			cfg := &config.Settings{}
			cfg.Server.SecretKey = "secret"
			for request := 0; request < 17; request++ {
				d := NewDispatcher(&DispatchRequest{Ctx: context.Background(), DB: db, Cfg: cfg, Pool: GetPool(), ExposedModel: "test-model", InboundStyle: constants.ApiStyleOpenAI, Body: map[string]any{"model": "test-model", "messages": []any{map[string]any{"role": "user", "content": "hi"}}}})
				_, _ = d.Do()
				if len(d.Attempts()) != limits.want {
					t.Fatalf("request %d: attempts = %d, want %d", request, len(d.Attempts()), limits.want)
				}
			}
			if calls != 17*limits.want {
				t.Fatalf("upstream calls = %d, want %d", calls, 17*limits.want)
			}
		})
	}
}

func TestDispatchCooldownFallbackSuccessClearsCooldown(t *testing.T) {
	setTestSettings(t, map[string]any{
		"upstream_all_cooled_behavior": "ignore_cooldown",
		"max_provider_attempts":        1,
		"upstream_cooldown_seconds":    3600,
	})
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusBadGateway)
			if _, err := w.Write([]byte(`{"error":"temporary upstream failure"}`)); err != nil {
				t.Errorf("write upstream failure: %v", err)
			}
			return
		}
		if _, err := w.Write([]byte(`{"id":"chatcmpl-recovered","object":"chat.completion","model":"upstream-model","choices":[{"index":0,"message":{"role":"assistant","content":"recovered"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`)); err != nil {
			t.Errorf("write upstream success: %v", err)
		}
	}))
	defer server.Close()
	db := newTestDB(t)
	seedDispatch(t, db, server.URL, "secret")
	cooldownTestTimeColumns(t, db)
	cfg := &config.Settings{}
	cfg.Server.SecretKey = "secret"
	dispatch := func() (*DispatchResult, error) {
		return NewDispatcher(&DispatchRequest{
			Ctx: context.Background(), DB: db, Cfg: cfg, Pool: GetPool(),
			ExposedModel: "test-model", InboundStyle: constants.ApiStyleOpenAI,
			Body: map[string]any{"model": "test-model", "messages": []any{map[string]any{"role": "user", "content": "hi"}}},
		}).Do()
	}
	if _, err := dispatch(); err == nil {
		t.Fatal("first dispatch should fail on upstream 502")
	}
	var cooldown database.UpstreamCooldown
	if err := db.Where("provider_id = ? AND upstream_model = ? AND key_pool = ?", 1, "upstream-model", "").First(&cooldown).Error; err != nil {
		t.Fatalf("load cooldown after 502: %v", err)
	}
	if cooldown.TriggerStatus != http.StatusBadGateway || !cooldown.Until.After(time.Now()) {
		t.Fatalf("expected active 502 cooldown, got %+v", cooldown)
	}
	if calls.Load() != 1 {
		t.Fatalf("first request calls = %d, want 1", calls.Load())
	}
	result, err := dispatch()
	if err != nil || result == nil || result.StatusCode != http.StatusOK {
		t.Fatalf("next request should recover while cooled: result=%+v err=%v", result, err)
	}
	var count int64
	if err := db.Model(&database.UpstreamCooldown{}).Where("provider_id = ? AND upstream_model = ? AND key_pool = ?", 1, "upstream-model", "").Count(&count).Error; err != nil {
		t.Fatalf("count cooldowns after success: %v", err)
	}
	if count != 0 {
		t.Fatalf("successful request left %d cooldowns", count)
	}
	if calls.Load() != 2 {
		t.Fatalf("upstream calls = %d, want 2", calls.Load())
	}
	var key database.ApiKey
	if err := db.Select("failed_count").First(&key).Error; err != nil {
		t.Fatalf("load recovered key: %v", err)
	}
	if key.FailedCount != 0 {
		t.Fatalf("successful request left failed_count=%d", key.FailedCount)
	}
}
