package handlers

import (
	"testing"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func labelledItems(t *testing.T, a *App) map[string]map[string]any {
	t.Helper()
	uv := &core.UserView{User: &database.User{ID: 1, Sub: "s", Role: "owner"}, Role: "owner"}
	token := &database.VoidToken{AllowedModels: database.JSONOf([]string{})}
	items, err := a.advertisedModels(token, uv)
	if err != nil {
		t.Fatalf("advertisedModels: %v", err)
	}
	out := map[string]map[string]any{}
	for _, it := range items {
		out[it["id"].(string)] = it
	}
	return out
}

func TestAdvertisedModelsCarryCategoryAndProviderNames(t *testing.T) {
	a := advertisedTestApp(t)
	if err := a.GDB.AutoMigrate(&database.ModelCategory{}); err != nil {
		t.Fatalf("migrate categories: %v", err)
	}
	cat := database.ModelCategory{Name: "DeepSeek", Slug: "deepseek"}
	if err := a.GDB.Create(&cat).Error; err != nil {
		t.Fatalf("seed category: %v", err)
	}

	routed := createTestProvider(t, a, "routed")
	seedRouteWithUpstreams(t, a.GDB, "deepseek-v4.1-flash", routed.ID)
	seedRouteWithUpstreams(t, a.GDB, "plain-model", routed.ID)
	a.GDB.Model(&database.ExposedModel{}).Where("model_id = ?", "deepseek-v4.1-flash").
		Update("category_id", cat.ID)

	pt := seedPassthroughProvider(t, a.GDB, "oc-zen", []string{"big-pickle"})
	a.GDB.Model(&database.Provider{}).Where("id = ?", pt.ID).Update("name", "OC Zen")

	items := labelledItems(t, a)

	categorised := items["deepseek-v4.1-flash"]
	if categorised == nil {
		t.Fatalf("categorised model missing: %v", items)
	}
	if got := categorised["category_name"]; got != "DeepSeek" {
		t.Fatalf("category_name = %v, want DeepSeek", got)
	}
	if _, ok := categorised["provider_name"]; ok {
		t.Fatalf("a routed model must not carry provider_name: %v", categorised)
	}

	plain := items["plain-model"]
	if plain == nil {
		t.Fatalf("plain model missing: %v", items)
	}
	for _, key := range []string{"category_name", "provider_name"} {
		if _, ok := plain[key]; ok {
			t.Fatalf("an uncategorised routed model must not carry %s: %v", key, plain)
		}
	}

	passthrough := items["oc-zen/big-pickle"]
	if passthrough == nil {
		t.Fatalf("passthrough model missing: %v", items)
	}
	if got := passthrough["provider_name"]; got != "OC Zen" {
		t.Fatalf("provider_name = %v, want OC Zen", got)
	}
	if _, ok := passthrough["category_name"]; ok {
		t.Fatalf("an uncategorised passthrough model must not carry category_name: %v", passthrough)
	}
}
