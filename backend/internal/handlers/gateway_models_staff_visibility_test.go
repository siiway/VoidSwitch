package handlers

import (
	"fmt"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func advertisedTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:advertised-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(
		&database.Provider{}, &database.ExposedModel{}, &database.Route{},
		&database.RouteUpstream{}, &database.ApiKey{}, &database.ModelsDevCache{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return &App{GDB: db}
}

func advertisedIDs(t *testing.T, a *App, role string, groups []int) map[string]bool {
	t.Helper()
	uv := &core.UserView{User: &database.User{ID: 1, Sub: "s", Role: role}, Role: role, GroupIDs: groups}
	token := &database.VoidToken{AllowedModels: database.JSONOf([]string{})}
	items, err := a.advertisedModels(token, uv)
	if err != nil {
		t.Fatalf("advertisedModels: %v", err)
	}
	out := map[string]bool{}
	for _, it := range items {
		out[it["id"].(string)] = true
	}
	return out
}

func TestAdvertisedModelsStaffSeeEmptyAllowListModels(t *testing.T) {
	a := advertisedTestApp(t)
	routed := createTestProvider(t, a, "routed")
	seedRouteWithUpstreams(t, a.GDB, "routed-model", routed.ID)
	seedPassthroughProvider(t, a.GDB, "pt", []string{"gpt-x", "vendor/model-y"})

	for _, role := range []constants.Role{constants.RoleOwner, constants.RoleCoOwner, constants.RoleAdmin} {
		t.Run(string(role), func(t *testing.T) {
			got := advertisedIDs(t, a, string(role), nil)
			for _, id := range []string{"routed-model", "pt/gpt-x", "pt/vendor/model-y"} {
				if !got[id] {
					t.Fatalf("%s must see %q, got %v", role, id, got)
				}
			}
		})
	}

	t.Run("member", func(t *testing.T) {
		got := advertisedIDs(t, a, string(constants.RoleMember), []int{1, 2})
		if len(got) != 0 {
			t.Fatalf("a member must not see models with no role group allow-list, got %v", got)
		}
	})
}

func TestAdvertisedModelsMemberNeedsMatchingGroup(t *testing.T) {
	a := advertisedTestApp(t)
	p := createTestProvider(t, a, "routed")
	seedRouteWithUpstreams(t, a.GDB, "open-model", p.ID)
	seedRouteWithUpstreams(t, a.GDB, "closed-model", p.ID)
	a.GDB.Model(&database.ExposedModel{}).Where("model_id = ?", "open-model").
		Update("allowed_role_group_ids", database.JSONOf([]int{7}))

	if got := advertisedIDs(t, a, "member", []int{7}); !got["open-model"] || got["closed-model"] {
		t.Fatalf("member in group 7 sees %v", got)
	}
	if got := advertisedIDs(t, a, "member", []int{8}); len(got) != 0 {
		t.Fatalf("member outside the group sees %v", got)
	}
	if got := advertisedIDs(t, a, "admin", nil); !got["open-model"] || !got["closed-model"] {
		t.Fatalf("admin sees %v", got)
	}
}

func TestAdvertisedModelsHidesDisabledAndKeyless(t *testing.T) {
	a := advertisedTestApp(t)
	live := createTestProvider(t, a, "live")
	keyless := createTestProvider(t, a, "keyless")
	a.GDB.Create(&database.ApiKey{
		ProviderID: keyless.ID, KeyCiphertext: "x", KeyHash: "h", KeyPreview: "p", Pool: "default",
		Status: string(constants.KeyStatusDisabled), Weight: 1, Balance: database.JSONOf(map[string]any{}),
	})
	seedRouteWithUpstreams(t, a.GDB, "live-model", live.ID)
	seedRouteWithUpstreams(t, a.GDB, "keyless-model", keyless.ID)
	seedRouteWithUpstreams(t, a.GDB, "off-model", live.ID)
	a.GDB.Model(&database.ExposedModel{}).Where("model_id = ?", "off-model").Update("enabled", false)

	got := advertisedIDs(t, a, "owner", nil)
	if !got["live-model"] || got["keyless-model"] || got["off-model"] {
		t.Fatalf("owner sees %v, want only live-model", got)
	}
}
