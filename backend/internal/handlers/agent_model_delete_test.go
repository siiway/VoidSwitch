package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

func seedPassthroughProvider(t *testing.T, db *gorm.DB, slug string, models []string) database.Provider {
	t.Helper()
	p := database.Provider{
		UUID: "u-" + slug, Name: slug, Slug: slug, Type: "openai",
		Enabled: true, PassthroughEnabled: true,
		Models:                      database.JSONOf([]string{}),
		ModelMap:                    database.JSONOf(map[string]any{}),
		ModelRoutes:                 database.JSONOf([]any{}),
		ExtraHeaders:                database.JSONOf(map[string]any{}),
		PassthroughModels:           database.JSONOf(models),
		UpstreamCooldownStatusCodes: database.JSONOf([]int{}),
		UpstreamRetryAfterHeaders:   database.JSONOf([]string{}),
		SelectiveIgnoreRules:        database.JSONOf([]any{}),
	}
	if err := db.Create(&p).Error; err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	return p
}

func callModelDelete(t *testing.T, app *App, modelID string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodDelete, "/api/v1/models/"+modelID, nil)
	c.Params = gin.Params{{Key: "model_id", Value: modelID}}
	app.modelDeleteByPublicID(c)
	// gin buffers the status until the body is flushed; the real engine does this
	// at the end of the request.
	c.Writer.WriteHeaderNow()
	return w
}

// A pure passthrough id has no metadata row; deleting it must still strip the
// provider's whitelist entry instead of answering 404.
func TestModelDeleteByPublicIDRemovesPassthroughEntry(t *testing.T) {
	db := newTestDB(t)
	p := seedPassthroughProvider(t, db, "murasame-vip", []string{"gemini-3.7-flash-high", "gemini-3.8-flash-high"})
	app := &App{GDB: db}

	w := callModelDelete(t, app, "murasame-vip/gemini-3.7-flash-high")
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}

	var after database.Provider
	db.First(&after, p.ID)
	var list []string
	database.DecodeJSON(after.PassthroughModels, &list)
	if len(list) != 1 || list[0] != "gemini-3.8-flash-high" {
		t.Fatalf("whitelist = %v, want only gemini-3.8-flash-high", list)
	}
}

// An edited passthrough id carries a metadata row and a whitelist entry; one
// delete must clear both, or the model reappears on the next catalog build.
func TestModelDeleteByPublicIDRemovesRowAndEntry(t *testing.T) {
	db := newTestDB(t)
	p := seedPassthroughProvider(t, db, "oc-zen", []string{"big-pickle"})
	db.Create(&database.ExposedModel{
		ModelID:             "oc-zen/big-pickle",
		Enabled:             true,
		OpenCodeConfig:      database.JSONOf(map[string]any{}),
		OpenCodeConfigV2:    database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}),
		Modalities:          database.JSONOf(map[string]any{}),
	})
	app := &App{GDB: db}

	w := callModelDelete(t, app, "oc-zen/big-pickle")
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}

	var rows int64
	db.Model(&database.ExposedModel{}).Where("model_id = ?", "oc-zen/big-pickle").Count(&rows)
	if rows != 0 {
		t.Fatalf("metadata row survived the delete")
	}
	var after database.Provider
	db.First(&after, p.ID)
	var list []string
	database.DecodeJSON(after.PassthroughModels, &list)
	if len(list) != 0 {
		t.Fatalf("whitelist = %v, want empty", list)
	}
}

// A routed model (metadata row only) is deleted the same way.
func TestModelDeleteByPublicIDRemovesPlainModel(t *testing.T) {
	db := newTestDB(t)
	db.Create(&database.ExposedModel{
		ModelID:             "deepseek-v4-pro",
		Enabled:             true,
		OpenCodeConfig:      database.JSONOf(map[string]any{}),
		OpenCodeConfigV2:    database.JSONOf(map[string]any{}),
		AllowedRoleGroupIDs: database.JSONOf([]int{}),
		Capabilities:        database.JSONOf(map[string]any{}),
		Modalities:          database.JSONOf(map[string]any{}),
	})
	app := &App{GDB: db}

	w := callModelDelete(t, app, "deepseek-v4-pro")
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	var rows int64
	db.Model(&database.ExposedModel{}).Where("model_id = ?", "deepseek-v4-pro").Count(&rows)
	if rows != 0 {
		t.Fatalf("metadata row survived the delete")
	}
}

// An id that exists nowhere is still a 404, so a typo is not reported as work.
func TestModelDeleteByPublicIDUnknownIs404(t *testing.T) {
	db := newTestDB(t)
	seedPassthroughProvider(t, db, "oc-zen", []string{"big-pickle"})
	app := &App{GDB: db}

	if w := callModelDelete(t, app, "oc-zen/nope"); w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	if w := callModelDelete(t, app, "ghost-model"); w.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
}
