package handlers

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/database"
)

func routeTestApp(t *testing.T) *App {
	t.Helper()
	a := advertisedTestApp(t)
	if err := a.GDB.AutoMigrate(&database.AuditLog{}, &database.ProviderExtraModel{}, &database.RequestLog{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return a
}

func TestModelRoutePutRejectsDuplicateUpstreams(t *testing.T) {
	a := routeTestApp(t)
	p := createTestProvider(t, a, "dup")
	m := database.ExposedModel{
		ModelID: "dup-model", Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}), Capabilities: database.JSONOf(map[string]any{}),
		Modalities: database.JSONOf(map[string]any{}),
	}
	if err := a.GDB.Create(&m).Error; err != nil {
		t.Fatalf("create model: %v", err)
	}
	body := fmt.Sprintf(`{"upstream_select_mode":"best","upstream_rank_algorithm":"weighted","max_upstream_attempts":3,"upstream_all_cooled_behavior":"ignore_cooldown","upstreams":[{"provider_id":%d,"upstream_model":"m","key_pool":"","group_position":0,"position":0},{"provider_id":%d,"upstream_model":"m","key_pool":"","group_position":0,"position":1}]}`, p.ID, p.ID)
	w := catalogReq(t, a, http.MethodPut, "/api/models/dup-model/route", body, a.modelRoutePut, gin.Params{{Key: "id", Value: "dup-model"}})
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate route = %d, want 409: %s", w.Code, w.Body.String())
	}
	var n int64
	a.GDB.Model(&database.RouteUpstream{}).Count(&n)
	if n != 0 {
		t.Fatalf("duplicate route wrote %d upstream rows", n)
	}
}

func TestModelRoutePutAllowsSameUpstreamInDifferentLayersOrPools(t *testing.T) {
	a := routeTestApp(t)
	p := createTestProvider(t, a, "ok")
	m := database.ExposedModel{
		ModelID: "ok-model", Enabled: true,
		OpenCodeConfig: database.JSONOf(map[string]any{}), OpenCodeConfigV2: database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}), Capabilities: database.JSONOf(map[string]any{}),
		Modalities: database.JSONOf(map[string]any{}),
	}
	if err := a.GDB.Create(&m).Error; err != nil {
		t.Fatalf("create model: %v", err)
	}
	body := fmt.Sprintf(`{"upstream_select_mode":"best","upstream_rank_algorithm":"weighted","max_upstream_attempts":3,"upstream_all_cooled_behavior":"ignore_cooldown","upstreams":[{"provider_id":%d,"upstream_model":"m","key_pool":"","group_position":0,"position":0},{"provider_id":%d,"upstream_model":"m","key_pool":"p2","group_position":0,"position":1},{"provider_id":%d,"upstream_model":"m","key_pool":"","group_position":1,"position":0}]}`, p.ID, p.ID, p.ID)
	w := catalogReq(t, a, http.MethodPut, "/api/models/ok-model/route", body, a.modelRoutePut, gin.Params{{Key: "id", Value: "ok-model"}})
	if w.Code != http.StatusOK {
		t.Fatalf("distinct route = %d, want 200: %s", w.Code, w.Body.String())
	}
}
