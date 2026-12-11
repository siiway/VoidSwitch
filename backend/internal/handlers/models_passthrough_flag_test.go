package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

func modelListJSON(t *testing.T, app *App, isStaff bool) map[string]services.ModelEntryView {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/models", nil)
	role := "member"
	if isStaff {
		role = "owner"
	}
	c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 1, Sub: "s", Role: role}, Role: role})
	app.modelsList(c)
	c.Writer.WriteHeaderNow()
	if w.Code != http.StatusOK {
		t.Fatalf("modelsList status = %d: %s", w.Code, w.Body.String())
	}
	var out []services.ModelEntryView
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	byID := map[string]services.ModelEntryView{}
	for _, m := range out {
		byID[m.ModelID] = m
	}
	return byID
}

func TestModelsListMarksPassthrough(t *testing.T) {
	app := advertisedTestApp(t)
	routed := createTestProvider(t, app, "routed")
	seedRouteWithUpstreams(t, app.GDB, "plain-model", routed.ID)
	seedPassthroughProvider(t, app.GDB, "pt", []string{"bare", "with-card", "vendor/deep"})

	name := "Card Name"
	app.GDB.Create(&database.ExposedModel{
		ModelID: "pt/with-card", DisplayName: &name, Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}), Modalities: database.JSONOf(map[string]any{}),
	})

	got := modelListJSON(t, app, true)
	for _, id := range []string{"pt/bare", "pt/with-card", "pt/vendor/deep"} {
		m, ok := got[id]
		if !ok {
			t.Fatalf("%s missing from the list: %v", id, modelIDsOf(got))
		}
		if !m.Passthrough || !m.Provider {
			t.Fatalf("%s: passthrough=%v provider=%v, want both true", id, m.Passthrough, m.Provider)
		}
		if m.ProviderSlug == nil || *m.ProviderSlug != "pt" {
			t.Fatalf("%s: provider_slug = %v", id, m.ProviderSlug)
		}
	}
	if m := got["pt/with-card"]; *m.DisplayName != "Card Name" {
		t.Fatalf("a card's own name must be kept, got %q", *m.DisplayName)
	}
	plain := got["plain-model"]
	if plain.Passthrough || plain.Provider {
		t.Fatalf("a routed model must not be marked passthrough: %+v", plain)
	}
	if plain.ProviderName != nil {
		t.Fatalf("a routed model has no passthrough provider: %v", *plain.ProviderName)
	}
}

func TestModelGetMarksPassthrough(t *testing.T) {
	app := advertisedTestApp(t)
	seedPassthroughProvider(t, app.GDB, "pt", []string{"carded"})

	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/models/pt/carded", nil)
	c.Params = gin.Params{{Key: "model_id", Value: "pt/carded"}}
	app.modelGet(c)
	c.Writer.WriteHeaderNow()
	if w.Code != http.StatusNotFound {
		t.Fatalf("a pure passthrough id has no card; status = %d", w.Code)
	}

	app.GDB.Create(&database.ExposedModel{
		ModelID: "pt/carded", Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}), Modalities: database.JSONOf(map[string]any{}),
	})
	w = httptest.NewRecorder()
	c, _ = gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/models/pt/carded", nil)
	c.Params = gin.Params{{Key: "model_id", Value: "pt/carded"}}
	app.modelGet(c)
	c.Writer.WriteHeaderNow()
	var v services.ModelEntryView
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode: %v (%s)", err, w.Body.String())
	}
	if !v.Passthrough || !v.Provider || v.Unserved {
		t.Fatalf("model.get must agree with the list: passthrough=%v provider=%v unserved=%v",
			v.Passthrough, v.Provider, v.Unserved)
	}
	if v.DisplayName == nil || *v.DisplayName != "carded" {
		t.Fatalf("display_name = %v, want the id without the provider prefix", v.DisplayName)
	}
}

func TestModelGetKeepsRoutedModelOrdinary(t *testing.T) {
	app := advertisedTestApp(t)
	p := seedPassthroughProvider(t, app.GDB, "pt", []string{"shared"})
	// The card owns a route, so the id is an ordinary model despite matching
	// the passthrough whitelist.
	seedRouteWithUpstreams(t, app.GDB, "pt/shared", p.ID)

	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/models/pt/shared", nil)
	c.Params = gin.Params{{Key: "model_id", Value: "pt/shared"}}
	app.modelGet(c)
	c.Writer.WriteHeaderNow()
	var v services.ModelEntryView
	json.Unmarshal(w.Body.Bytes(), &v)
	if v.Passthrough || v.Provider {
		t.Fatalf("a card with its own route is not passthrough: %+v", v)
	}
}

func modelIDsOf(m map[string]services.ModelEntryView) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
