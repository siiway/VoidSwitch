package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// callModelCreate runs the POST /api/models handler with an authenticated role
// and returns the raw recorder so a test can assert non-2xx codes too. The role
// is applied by the router's RequireStaff middleware in production; the handler
// itself trusts core.GetUser, so the caller wires both here.
func callModelCreate(t *testing.T, a *App, role, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/models", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set(core.CtxUser, &core.UserView{
		User: &database.User{ID: 7, Sub: "staff-sub", Username: strPtr("staff"), Role: role},
		Role: role,
	})
	a.modelCreate(c)
	c.Writer.WriteHeaderNow()
	return w
}

func decodeCreated(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode body %q: %v", w.Body.String(), err)
	}
	return out
}

func countRows(t *testing.T, a *App, model *[]database.ExposedModel) {
	t.Helper()
	if err := a.GDB.Find(model).Error; err != nil {
		t.Fatalf("count models: %v", err)
	}
}

// A create with an initial route must persist both the model and its single
// upstream, and echo 201 with the new id.
func TestModelCreateWithInitialRoute(t *testing.T) {
	a := modelAdminApp(t)
	p := createTestProvider(t, a, "acme")

	body := fmt.Sprintf(`{"model_id":"fast-coder","display_name":"Fast Coder",`+
		`"initial_route":{"provider_id":%d,"upstream_model":"deepseek-chat"}}`, p.ID)
	w := callModelCreate(t, a, "admin", body)
	if w.Code != http.StatusCreated {
		t.Fatalf("create answered %d: %s", w.Code, w.Body.String())
	}

	m := loadModelColumn(t, a, "fast-coder")
	if m.DisplayName == nil || *m.DisplayName != "Fast Coder" {
		t.Fatalf("display_name not stored: %+v", m.DisplayName)
	}
	if m.AddedBy == nil || *m.AddedBy != 7 || m.AddedByName == nil || *m.AddedByName != "staff" {
		t.Fatalf("creator not recorded: added_by=%v added_by_name=%v", m.AddedBy, m.AddedByName)
	}

	var route database.Route
	if err := a.GDB.Where("exposed_model_id = ?", m.ID).First(&route).Error; err != nil {
		t.Fatalf("initial route not created: %v", err)
	}
	var ups []database.RouteUpstream
	a.GDB.Where("route_id = ?", route.ID).Find(&ups)
	if len(ups) != 1 {
		t.Fatalf("route has %d upstreams, want 1", len(ups))
	}
	if ups[0].ProviderID == nil || *ups[0].ProviderID != p.ID || ups[0].UpstreamModel != "deepseek-chat" {
		t.Fatalf("upstream = %+v", ups[0])
	}
	if !ups[0].Enabled || ups[0].Weight != 1 {
		t.Fatalf("upstream defaults wrong: enabled=%v weight=%d", ups[0].Enabled, ups[0].Weight)
	}
}

func TestCreateRouteExtraAtomic(t *testing.T) {
	a := modelAdminApp(t)
	if err := a.GDB.AutoMigrate(&database.ProviderExtraModel{}); err != nil {
		t.Fatal(err)
	}
	p := createTestProvider(t, a, "proxy")
	for _, name := range []string{"one", "two"} {
		body := fmt.Sprintf(`{"model_id":%q,"initial_route":{"provider_id":%d,"upstream_model":"@cf/meta/model","add_extra":true}}`, name, p.ID)
		w := callModelCreate(t, a, "admin", body)
		if w.Code != http.StatusCreated {
			t.Fatalf("create: %s", w.Body.String())
		}
	}
	var extras []database.ProviderExtraModel
	if err := a.GDB.Find(&extras).Error; err != nil || len(extras) != 1 || extras[0].UpstreamModelID != "@cf/meta/model" {
		t.Fatalf("extras: %+v: %v", extras, err)
	}
	if err := a.GDB.Exec(`CREATE TRIGGER reject_route BEFORE INSERT ON route_upstreams BEGIN SELECT RAISE(ABORT, 'reject'); END`).Error; err != nil {
		t.Fatal(err)
	}
	w := callModelCreate(t, a, "admin", fmt.Sprintf(`{"model_id":"failed","initial_route":{"provider_id":%d,"upstream_model":"must-rollback","add_extra":true}}`, p.ID))
	if w.Code < 400 {
		t.Fatalf("expected failure: %d", w.Code)
	}
	var n int64
	if err := a.GDB.Model(&database.ProviderExtraModel{}).Count(&n).Error; err != nil || n != 1 {
		t.Fatalf("rollback: %d %v", n, err)
	}
}

// A create without a route is allowed — the model is simply unserved — and must
// not create an empty route row.
func TestModelCreateWithoutInitialRoute(t *testing.T) {
	a := modelAdminApp(t)
	w := callModelCreate(t, a, "admin", `{"model_id":"manual-only"}`)
	if w.Code != http.StatusCreated {
		t.Fatalf("create answered %d: %s", w.Code, w.Body.String())
	}

	m := loadModelColumn(t, a, "manual-only")
	var routes []database.Route
	a.GDB.Where("exposed_model_id = ?", m.ID).Find(&routes)
	if len(routes) != 0 {
		t.Fatalf("a routeless create must not write a route, found %d", len(routes))
	}
}

// A duplicate id must answer 409 and write nothing at all: the existing row and
// its route must be untouched, and no second upstream may appear.
func TestModelCreateDuplicateIsConflictAndWritesNothing(t *testing.T) {
	a := modelAdminApp(t)
	p := createTestProvider(t, a, "acme")
	existing := seedRouteWithUpstreams(t, a.GDB, "taken", p.ID)
	name := "Original"
	a.GDB.Model(&database.ExposedModel{}).Where("model_id = ?", "taken").Update("display_name", name)

	body := fmt.Sprintf(`{"model_id":"taken","display_name":"Overwriter",`+
		`"initial_route":{"provider_id":%d,"upstream_model":"evil-model"}}`, p.ID)
	w := callModelCreate(t, a, "admin", body)
	if w.Code != http.StatusConflict {
		t.Fatalf("duplicate create answered %d, want 409: %s", w.Code, w.Body.String())
	}

	var models []database.ExposedModel
	countRows(t, a, &models)
	if len(models) != 1 {
		t.Fatalf("duplicate create inserted a row: %d models", len(models))
	}
	var after database.ExposedModel
	if err := a.GDB.Where("model_id = ?", "taken").First(&after).Error; err != nil {
		t.Fatalf("existing model vanished: %v", err)
	}
	if after.DisplayName == nil || *after.DisplayName != "Original" {
		t.Fatalf("duplicate create overwrote metadata: %v", after.DisplayName)
	}

	// The pre-existing route must keep exactly its original upstream; the
	// rejected upstream_model must never appear.
	var ups []database.RouteUpstream
	a.GDB.Where("route_id = ?", existing.ID).Find(&ups)
	if len(ups) != 1 || ups[0].UpstreamModel != "up-0" {
		t.Fatalf("duplicate create mutated the route: %+v", ups)
	}
}

// An initial route pointing at an unknown provider is a 422 and must not leave a
// half-written model behind (atomicity of the create).
func TestModelCreateUnknownProviderRollsBack(t *testing.T) {
	a := modelAdminApp(t)
	body := `{"model_id":"ghost","initial_route":{"provider_id":9999,"upstream_model":"x"}}`
	w := callModelCreate(t, a, "admin", body)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("unknown provider answered %d, want 422: %s", w.Code, w.Body.String())
	}
	var models []database.ExposedModel
	countRows(t, a, &models)
	if len(models) != 0 {
		t.Fatalf("a rejected create left a model behind: %d", len(models))
	}
}

// An initial_route missing upstream_model is rejected before any write.
func TestModelCreatePartialInitialRouteRejected(t *testing.T) {
	a := modelAdminApp(t)
	p := createTestProvider(t, a, "acme")
	body := fmt.Sprintf(`{"model_id":"half","initial_route":{"provider_id":%d}}`, p.ID)
	w := callModelCreate(t, a, "admin", body)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("partial initial_route answered %d, want 422: %s", w.Code, w.Body.String())
	}
	var models []database.ExposedModel
	countRows(t, a, &models)
	if len(models) != 0 {
		t.Fatalf("a rejected initial_route wrote a model: %d", len(models))
	}
}

// A missing model_id is a 422, not an empty-id row.
func TestModelCreateMissingID(t *testing.T) {
	a := modelAdminApp(t)
	w := callModelCreate(t, a, "admin", `{"display_name":"x"}`)
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing model_id answered %d, want 422: %s", w.Code, w.Body.String())
	}
}

// The create route enforces the same staff gate as the rest of the write surface:
// a member is turned away before the handler runs.
func TestModelCreateRequiresStaff(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	// Seed the authenticated user, then run the real gate: this mirrors how the
	// session middleware populates core.GetUser before RequireStaff runs.
	r.Use(func(c *gin.Context) {
		c.Set(core.CtxUser, &core.UserView{User: &database.User{ID: 2, Sub: "m", Role: "member"}, Role: "member"})
		c.Next()
	})
	r.POST("/api/models", core.RequireStaff(), func(c *gin.Context) { c.Status(http.StatusCreated) })

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodPost, "/api/models", strings.NewReader(`{"model_id":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("member create answered %d, want 403", w.Code)
	}
}

// The response echoes the freshly created model like PUT does, so the create
// form can refresh its list from the single response.
func TestModelCreateReturnsEntryView(t *testing.T) {
	a := modelAdminApp(t)
	w := callModelCreate(t, a, "admin", `{"model_id":"viewable","display_name":"V"}`)
	out := decodeCreated(t, w)
	if out["model_id"] != "viewable" {
		t.Fatalf("response model_id = %v", out["model_id"])
	}
	if out["display_name"] != "V" {
		t.Fatalf("response display_name = %v", out["display_name"])
	}
}
