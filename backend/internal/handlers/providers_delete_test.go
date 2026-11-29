package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func providerRouteTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:provroutes-%d?mode=memory&cache=shared", time.Now().UnixNano())),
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
		&database.RouteUpstream{}, &database.ApiKey{}, &database.AuditLog{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return &App{GDB: db}
}

func seedRouteWithUpstreams(t *testing.T, db *gorm.DB, modelID string, providerIDs ...int) database.Route {
	t.Helper()
	m := database.ExposedModel{
		ModelID: modelID, Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}), Modalities: database.JSONOf(map[string]any{}),
	}
	if err := db.Create(&m).Error; err != nil {
		t.Fatalf("seed model: %v", err)
	}
	r := database.Route{ExposedModelID: m.ID, UpstreamSelectMode: "priority", UpstreamRankAlgorithm: "weighted", MaxUpstreamAttempts: 3, UpstreamAllCooledBehavior: "error"}
	if err := db.Create(&r).Error; err != nil {
		t.Fatalf("seed route: %v", err)
	}
	for i, pid := range providerIDs {
		pid := pid
		u := database.RouteUpstream{
			RouteID: r.ID, ProviderID: &pid, UpstreamModel: fmt.Sprintf("up-%d", i), Position: i, Weight: 1, Enabled: true,
			KeyPool: "default", CooldownStatusCodes: database.JSONOf([]int{}),
		}
		if err := db.Create(&u).Error; err != nil {
			t.Fatalf("seed upstream: %v", err)
		}
	}
	return r
}

func callProviderDelete(t *testing.T, a *App, id int) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodDelete, fmt.Sprintf("/api/admin/providers/%d", id), nil)
	c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(id)}}
	c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 1, Sub: "u", Role: "owner"}, Role: "owner"})
	a.providerDelete(c)
	c.Writer.WriteHeaderNow()
	return w
}

func TestProviderDeleteRemovesItsRouteUpstreams(t *testing.T) {
	a := providerRouteTestApp(t)
	doomed := createTestProvider(t, a, "doomed")
	kept := createTestProvider(t, a, "kept")
	r1 := seedRouteWithUpstreams(t, a.GDB, "model-a", doomed.ID, kept.ID)
	r2 := seedRouteWithUpstreams(t, a.GDB, "model-b", doomed.ID)
	r3 := seedRouteWithUpstreams(t, a.GDB, "model-c", kept.ID)

	w := callProviderDelete(t, a, doomed.ID)
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}

	var providerCount int64
	a.GDB.Model(&database.Provider{}).Where("id = ?", doomed.ID).Count(&providerCount)
	if providerCount != 0 {
		t.Fatal("provider row was not deleted")
	}
	var survivor database.Provider
	if err := a.GDB.First(&survivor, kept.ID).Error; err != nil {
		t.Fatalf("other provider must survive: %v", err)
	}

	var ups []database.RouteUpstream
	a.GDB.Order("id").Find(&ups)
	if len(ups) != 2 {
		t.Fatalf("remaining upstreams = %d, want 2: %+v", len(ups), ups)
	}
	for _, u := range ups {
		if u.ProviderID == nil || *u.ProviderID != kept.ID {
			t.Fatalf("an upstream of the deleted provider (or a blank one) survived: %+v", u)
		}
	}
	var onR2 int64
	a.GDB.Model(&database.RouteUpstream{}).Where("route_id = ?", r2.ID).Count(&onR2)
	if onR2 != 0 {
		t.Fatalf("route %d should have no upstreams left, has %d", r2.ID, onR2)
	}
	for _, rid := range []int{r1.ID, r3.ID} {
		var n int64
		a.GDB.Model(&database.RouteUpstream{}).Where("route_id = ?", rid).Count(&n)
		if n != 1 {
			t.Fatalf("route %d upstreams = %d, want 1", rid, n)
		}
	}
	var routes int64
	a.GDB.Model(&database.Route{}).Count(&routes)
	if routes != 3 {
		t.Fatalf("routes must not be removed, got %d", routes)
	}
}

func TestProviderDeleteUnknownProvider(t *testing.T) {
	a := providerRouteTestApp(t)
	kept := createTestProvider(t, a, "kept")
	seedRouteWithUpstreams(t, a.GDB, "model-a", kept.ID)

	if w := callProviderDelete(t, a, 9999); w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", w.Code)
	}
	var n int64
	a.GDB.Model(&database.RouteUpstream{}).Count(&n)
	if n != 1 {
		t.Fatalf("upstreams = %d, want 1", n)
	}
}
