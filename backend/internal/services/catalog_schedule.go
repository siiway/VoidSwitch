package services

import (
	"context"
	"sync"
	"time"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

// RunCatalogSyncPass runs one scheduled pass: it syncs every provider whose
// automatic sync is on, whose provider is enabled, and whose per-provider
// interval has elapsed since the last attempt. It staggers starts and bounds
// concurrency so a large catalog does not burst the upstreams.
func RunCatalogWorker(ctx context.Context, db *gorm.DB, secretKey string, queue <-chan int) {
	for {
		select {
		case <-ctx.Done():
			return
		case id, ok := <-queue:
			if !ok {
				return
			}
			var row database.ProviderCatalogSync
			if err := db.WithContext(ctx).Where("provider_id = ? AND enabled = ? AND auth_failed = ? AND last_attempt_at IS NULL", id, true, false).First(&row).Error; err != nil {
				continue
			}
			var p database.Provider
			if err := db.WithContext(ctx).First(&p, id).Error; err != nil || !p.Enabled {
				continue
			}
			_, _ = syncProviderCatalogAuto(ctx, db, secretKey, id, false)
		}
	}
}

// syncProviderCatalogAuto runs one automatic sync attempt and retries a failed
// attempt up to the global provider_catalog_sync_retries setting (default 2).
// Auth failures are not retried: they need a configuration change first.
func syncProviderCatalogAuto(ctx context.Context, db *gorm.DB, secretKey string, providerID int, acceptEmpty bool) (*CatalogSyncOutcome, error) {
	retries := GetInt("provider_catalog_sync_retries", 2)
	if retries < 0 {
		retries = 0
	}
	if retries > 10 {
		retries = 10
	}
	var out *CatalogSyncOutcome
	var err error
	for attempt := 0; attempt <= retries; attempt++ {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		out, err = SyncProviderCatalog(ctx, db, secretKey, providerID, acceptEmpty)
		if err == nil || (out != nil && (out.State != "failed" || out.AuthFailed)) {
			return out, err
		}
		if attempt == retries {
			break
		}
		select {
		case <-ctx.Done():
			return out, ctx.Err()
		case <-time.After(time.Duration(attempt+1) * 500 * time.Millisecond):
		}
	}
	return out, err
}

func RunCatalogSyncPass(ctx context.Context, db *gorm.DB, secretKey string) {
	if GetInt("provider_catalog_sync_interval_seconds", 21600) < 0 {
		return
	}
	var syncs []database.ProviderCatalogSync
	if err := db.WithContext(ctx).Where("enabled = ? AND auth_failed = ? AND empty_pending = ?", true, false, false).Find(&syncs).Error; err != nil {
		return
	}
	now := time.Now().UTC()
	concurrency := GetInt("provider_catalog_sync_concurrency", 3)
	if concurrency < 1 {
		concurrency = 1
	}
	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup
	for i := range syncs {
		row := syncs[i]
		if ctx.Err() != nil {
			break
		}
		var p database.Provider
		if err := db.First(&p, row.ProviderID).Error; err != nil || !p.Enabled {
			continue
		}
		interval := time.Duration(effectiveInterval(row.IntervalSeconds)) * time.Second
		if row.ConsecutiveFailure > 0 {
			shift := row.ConsecutiveFailure
			if shift > 6 {
				shift = 6
			}
			interval = min(24*time.Hour, interval*time.Duration(1<<shift))
		}
		if row.LastAttemptAt != nil && now.Sub(*row.LastAttemptAt) < interval {
			continue
		}
		// Stagger starts so each pass spreads out; the lease serialises a real
		// sync across instances anyway.
		select {
		case <-ctx.Done():
		case <-time.After(200 * time.Millisecond):
		}
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(providerID int) {
			defer wg.Done()
			defer func() { <-sem }()
			// Each sync is bounded so one slow upstream cannot stall the pass.
			cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
			defer cancel()
			_, _ = syncProviderCatalogAuto(cctx, db, secretKey, providerID, false)
		}(row.ProviderID)
	}
	wg.Wait()
}
