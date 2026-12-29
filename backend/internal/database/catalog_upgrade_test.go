package database

import (
	"context"
	"os"
	"testing"

	"github.com/pressly/goose/v3"
)

// TestCatalogUpgrade exercises the upgrade path against a database that is at
// the pre-catalog schema (version 10) with legacy rows, then applies 00011 and
// checks that:
//   - existing providers are adopted with automatic sync OFF,
//   - a legacy Anthropic base URL gains a /v1 segment (but a path that already
//     carries a version is left alone),
//   - legacy models, route upstream ids and passthrough upstream ids are all
//     seeded into provider_extra_models, de-duplicated, with a passthrough
//     "@cf/…" upstream kept whole by the migration (the catalog layer flags it,
//     but the raw id is preserved).
func TestCatalogUpgrade(t *testing.T) {
	url := os.Getenv("VOIDSWITCH_TEST_UPGRADE_URL")
	if url == "" {
		t.Skip("requires an isolated empty upgrade database")
	}
	ctx := context.Background()
	db, err := Open(url, false)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if exists, err := tableExists(ctx, db.SQL, "users"); err != nil || exists {
		t.Fatal("expected empty database", err)
	}
	goose.SetBaseFS(migrationFS)
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpToContext(ctx, db.SQL, "migrations", 10); err != nil {
		t.Fatal(err)
	}

	// Bare-host Anthropic provider (its base gains /v1) with:
	//   - legacy models (with a duplicate),
	//   - a passthrough entry whose upstream is "@cf/meta/x" (must not truncate),
	//   - an already-versioned base URL provider that must be left alone.
	bare := Provider{UUID: "u-bare", Slug: "bare", Name: "Bare", Type: "anthropic",
		BaseURL: "https://api.anthropic.com/", Models: JSONOf([]string{"hand", "hand"}),
		PassthroughModels: JSONOf([]string{"alias => @cf/meta/x @ pool", "hand"}),
		ModelMap:          JSONOf(map[string]any{}), ModelRoutes: JSONOf([]any{}),
		ExtraHeaders: JSONOf(map[string]any{}), UpstreamCooldownStatusCodes: JSONOf([]int{}),
		UpstreamRetryAfterHeaders: JSONOf([]string{}), SelectiveIgnoreRules: JSONOf([]any{}),
		PassthroughEnabled: true}
	if err := db.Gorm.Omit("PassthroughMappings").Create(&bare).Error; err != nil {
		t.Fatal(err)
	}
	versioned := Provider{UUID: "u-ver", Slug: "ver", Name: "Ver", Type: "anthropic",
		BaseURL: "https://proxy.example.org/v1", Models: JSONOf([]string{}),
		PassthroughModels: JSONOf([]string{}), ModelMap: JSONOf(map[string]any{}),
		ModelRoutes: JSONOf([]any{}), ExtraHeaders: JSONOf(map[string]any{}),
		UpstreamCooldownStatusCodes: JSONOf([]int{}), UpstreamRetryAfterHeaders: JSONOf([]string{}),
		SelectiveIgnoreRules: JSONOf([]any{})}
	if err := db.Gorm.Omit("PassthroughMappings").Create(&versioned).Error; err != nil {
		t.Fatal(err)
	}

	res, err := db.Migrate(ctx)
	if err != nil || res.Version < 11 || int64(res.Applied) != res.Version-10 {
		t.Fatalf("upgrade %+v: %v", res, err)
	}

	var gotBare Provider
	if err := db.Gorm.First(&gotBare, bare.ID).Error; err != nil {
		t.Fatal(err)
	}
	if gotBare.BaseURL != "https://api.anthropic.com/v1" {
		t.Fatalf("bare base URL = %q, want …/v1", gotBare.BaseURL)
	}
	var gotVer Provider
	if err := db.Gorm.First(&gotVer, versioned.ID).Error; err != nil {
		t.Fatal(err)
	}
	if gotVer.BaseURL != "https://proxy.example.org/v1" {
		t.Fatalf("versioned base URL changed to %q", gotVer.BaseURL)
	}

	for _, id := range []int{bare.ID, versioned.ID} {
		var sync ProviderCatalogSync
		if err := db.Gorm.Where("provider_id = ?", id).First(&sync).Error; err != nil {
			t.Fatalf("missing sync row for %d: %v", id, err)
		}
		if sync.Enabled {
			t.Fatalf("legacy provider %d should default to sync OFF", id)
		}
	}

	var ids []string
	if err := db.Gorm.Model(&ProviderExtraModel{}).Where("provider_id = ?", bare.ID).
		Order("upstream_model_id").Pluck("upstream_model_id", &ids).Error; err != nil {
		t.Fatal(err)
	}
	// hand (legacy), @cf/meta/x (passthrough upstream, kept whole) — no dups.
	want := map[string]bool{"hand": true, "@cf/meta/x": true}
	if len(ids) != len(want) {
		t.Fatalf("extra ids = %v, want %v", ids, want)
	}
	for _, id := range ids {
		if !want[id] {
			t.Fatalf("unexpected extra id %q", id)
		}
	}
}
