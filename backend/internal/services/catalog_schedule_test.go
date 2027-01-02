package services

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/siiway/voidswitch/internal/database"
)

func TestCatalogAutoRetriesGlobalSetting(t *testing.T) {
	oldCache := settingsCache
	oldLoaded := settingsLoaded
	t.Cleanup(func() {
		settingsMu.Lock()
		settingsCache = oldCache
		settingsLoaded = oldLoaded
		settingsMu.Unlock()
	})
	settingsMu.Lock()
	settingsCache = map[string]any{"provider_catalog_sync_retries": float64(2)}
	settingsLoaded = true
	settingsMu.Unlock()

	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		if n < 3 {
			http.Error(w, "boom", http.StatusBadGateway)
			return
		}
		fmt.Fprint(w, `{"data":[{"id":"m1"}]}`)
	}))
	defer server.Close()
	db := newCatalogDB(t)
	p := seedCatalogProvider(t, db, "openai", server.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := syncProviderCatalogAuto(ctx, db, "", p.ID, false)
	if err != nil {
		t.Fatalf("third attempt should succeed: %v", err)
	}
	if out.State != "ok" || attempts.Load() != 3 {
		t.Fatalf("state=%s attempts=%d, want ok/3", out.State, attempts.Load())
	}
}

func TestCatalogAutoDoesNotRetryAuthFailure(t *testing.T) {
	oldCache := settingsCache
	oldLoaded := settingsLoaded
	t.Cleanup(func() {
		settingsMu.Lock()
		settingsCache = oldCache
		settingsLoaded = oldLoaded
		settingsMu.Unlock()
	})
	settingsMu.Lock()
	settingsCache = map[string]any{"provider_catalog_sync_retries": float64(2)}
	settingsLoaded = true
	settingsMu.Unlock()

	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		http.Error(w, "denied", http.StatusUnauthorized)
	}))
	defer server.Close()
	db := newCatalogDB(t)
	p := seedCatalogProvider(t, db, "openai", server.URL)
	out, _ := syncProviderCatalogAuto(context.Background(), db, "", p.ID, false)
	if out == nil || out.State != "failed" || !out.AuthFailed {
		t.Fatalf("out = %+v", out)
	}
	if attempts.Load() != 1 {
		t.Fatalf("auth failure attempted %d times, want 1", attempts.Load())
	}
}

func TestCatalogRetrySettingSeeded(t *testing.T) {
	oldCache := settingsCache
	oldLoaded := settingsLoaded
	t.Cleanup(func() {
		settingsMu.Lock()
		settingsCache = oldCache
		settingsLoaded = oldLoaded
		settingsMu.Unlock()
	})
	settingsMu.Lock()
	settingsCache = map[string]any{}
	settingsLoaded = true
	settingsMu.Unlock()
	if got := GetInt("provider_catalog_sync_retries", 2); got != 2 {
		t.Fatalf("default retries = %d, want 2", got)
	}
	_ = database.ProviderCatalogSync{}
}
