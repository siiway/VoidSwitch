package services

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/redisx"
)

func TestCatalogLeaseFencing(t *testing.T) {
	url := os.Getenv("VOIDSWITCH_TEST_REDIS_URL")
	if url == "" {
		t.Skip("isolated Redis required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	r, err := redisx.New(ctx, redisx.Config{URL: url, KeyPrefix: fmt.Sprintf("test-catalog-%d", time.Now().UnixNano())})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	old := catalogRedis
	SetCatalogRedis(r)
	defer SetCatalogRedis(old)
	entered := make(chan struct{})
	resume := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		select {
		case <-entered:
			fmt.Fprint(w, `{"data":[{"id":"new"}]}`)
			return
		default:
			close(entered)
		}
		select {
		case <-resume:
			fmt.Fprint(w, `{"data":[{"id":"old"}]}`)
		case <-req.Context().Done():
		}
	}))
	defer server.Close()
	defer cancel()
	db := newCatalogDB(t)
	p := seedCatalogProvider(t, db, "openai", server.URL)
	done := make(chan string, 1)
	go func() {
		out, err := SyncProviderCatalog(ctx, db, "", p.ID, false)
		if err != nil {
			done <- err.Error()
			return
		}
		done <- out.State
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if out, err := SyncProviderCatalog(ctx, db, "", p.ID, false); err != nil || out.State != "syncing" {
		t.Fatalf("mutual exclusion: %+v %v", out, err)
	}
	if err := r.Client().Del(ctx, r.Key("lease", CatalogLeaseName(p.ID))).Err(); err != nil {
		t.Fatal(err)
	}
	if out, err := SyncProviderCatalog(ctx, db, "", p.ID, false); err != nil || out.State != "ok" {
		t.Fatalf("replacement: %+v %v", out, err)
	}
	close(resume)
	if state := <-done; state != "stale" {
		t.Fatal(state)
	}
	var rows []database.ProviderCatalogModel
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].UpstreamModelID != "new" {
		t.Fatalf("late result: %+v %v", rows, err)
	}
}

func TestStructuredMappingLegacyRoundTrip(t *testing.T) {
	entries := []PassthroughMapping{{Exposed: "fast", Upstream: "@cf/meta/llama", Pool: "blue"}, {Exposed: "second", Upstream: "model@release", Pool: "green"}}
	raw, err := EncodeMappings(nil, nil, &entries)
	if err != nil {
		t.Fatal(err)
	}
	legacy, warnings := LegacyMappings(ReadMappings(raw))
	if len(warnings) == 0 {
		t.Fatal("missing compatibility warning")
	}
	saved, err := EncodeMappings(raw, &legacy, nil)
	if err != nil || string(saved) != string(raw) {
		t.Fatal("legacy write changed mappings", err)
	}
	if _, err := EncodeMappings(raw, &[]string{}, nil); err == nil {
		t.Fatal("destructive write accepted")
	}
	kept, n := KeepMappings(raw, func(id string) bool { return id == "fast" })
	rows := ReadMappings(kept)
	if n != 1 || len(rows) != 1 || rows[0] != entries[1] {
		t.Fatalf("delete lost other aliases: %+v", rows)
	}
}
