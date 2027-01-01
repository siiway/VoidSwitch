package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// announcementTestApp seeds three announcements — one for everyone, one for
// group 2, one for group 3 — and returns the sqlite-backed App.
func announcementTestApp(t *testing.T) *App {
	t.Helper()
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:announce-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.Announcement{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	rows := []database.Announcement{
		{Title: "everyone", Body: "all", CreatedByRole: "admin",
			TargetRoleGroupIDs: database.JSONOf([]int{})},
		{Title: "mine", Body: "two", CreatedByRole: "admin",
			TargetRoleGroupIDs: database.JSONOf([]int{2})},
		{Title: "other", Body: "three", CreatedByRole: "admin",
			TargetRoleGroupIDs: database.JSONOf([]int{3})},
	}
	for i := range rows {
		if err := db.Create(&rows[i]).Error; err != nil {
			t.Fatalf("seed announcement: %v", err)
		}
	}
	return &App{GDB: db}
}

func callAnnouncementsList(t *testing.T, a *App, role string, groups []int) []map[string]any {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/announcements", nil)
	c.Set(core.CtxUser, &core.UserView{
		User: &database.User{ID: 7, Sub: "u-sub", Role: role}, Role: role, GroupIDs: groups,
	})
	a.announcementsList(c)
	if w.Code != http.StatusOK {
		t.Fatalf("list answered %d: %s", w.Code, w.Body.String())
	}
	var out []map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("list returned invalid JSON: %v (%s)", err, w.Body.String())
	}
	return out
}

func announcementTitles(list []map[string]any) map[string]bool {
	titles := make(map[string]bool, len(list))
	for _, item := range list {
		if title, ok := item["title"].(string); ok {
			titles[title] = true
		}
	}
	return titles
}

// TestAnnouncementsListFiltersByRoleGroup pins the targeting contract: a member
// only receives the untargeted announcement plus the ones aimed at their groups,
// while staff still see everything so they can manage it.
func TestAnnouncementsListFiltersByRoleGroup(t *testing.T) {
	app := announcementTestApp(t)

	cases := []struct {
		name   string
		role   string
		groups []int
		want   map[string]bool
	}{
		{"member-in-target", "member", []int{2}, map[string]bool{"everyone": true, "mine": true}},
		{"member-in-other", "member", []int{3}, map[string]bool{"everyone": true, "other": true}},
		{"member-in-both", "member", []int{2, 3},
			map[string]bool{"everyone": true, "mine": true, "other": true}},
		{"member-no-groups", "member", nil, map[string]bool{"everyone": true}},
		{"admin-sees-all", "admin", []int{2},
			map[string]bool{"everyone": true, "mine": true, "other": true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := announcementTitles(callAnnouncementsList(t, app, tc.role, tc.groups))
			if len(got) != len(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			for title := range tc.want {
				if !got[title] {
					t.Fatalf("got %v, want %v", got, tc.want)
				}
			}
		})
	}
}

func TestAnnouncementImagesOnlyOwners(t *testing.T) {
	a := announcementTestApp(t)
	gin.SetMode(gin.TestMode)
	call := func(role, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/announcements",
			strings.NewReader(`{"title":"t","body":`+fmt.Sprintf("%q", body)+`}`))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Set(core.CtxUser, &core.UserView{
			User: &database.User{ID: 7, Sub: "u-sub", Role: role}, Role: role,
		})
		a.announcementCreate(c)
		return w
	}
	if w := call("admin", "hello ![img](https://example.test/a.png)"); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("admin image: %d %s", w.Code, w.Body.String())
	}
	if w := call("admin", "hello <img src=\"https://example.test/a.png\">"); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("admin html img: %d %s", w.Code, w.Body.String())
	}
	if w := call("admin", "plain **markdown** text"); w.Code != http.StatusCreated {
		t.Fatalf("admin plain: %d %s", w.Code, w.Body.String())
	}
	for _, role := range []string{"owner", "co-owner"} {
		if w := call(role, "pic ![img](https://example.test/a.png)"); w.Code != http.StatusCreated {
			t.Fatalf("%s image: %d %s", role, w.Code, w.Body.String())
		}
	}
}
