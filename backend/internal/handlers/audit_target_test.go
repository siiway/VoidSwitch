package handlers

import (
	"fmt"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/database"
)

func TestEnrichAuditTargets(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:audittarget-%d?mode=memory&cache=shared", time.Now().UnixNano())), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&database.Provider{}, &database.User{}, &database.Node{}, &database.RoleGroup{}, &database.VoidToken{}, &database.ExposedModel{}); err != nil {
		t.Fatal(err)
	}
	provider := database.Provider{UUID: "u1", Name: "Acme", Slug: "acme", Type: "openai", Enabled: true,
		Models: database.JSONOf([]string{}), ModelMap: database.JSONOf(map[string]any{}), ModelRoutes: database.JSONOf([]any{}),
		ExtraHeaders: database.JSONOf(map[string]any{}), PassthroughModels: database.JSONOf([]string{}),
		UpstreamCooldownStatusCodes: database.JSONOf([]int{}), SelectiveIgnoreRules: database.JSONOf([]any{}), UpstreamRetryAfterHeaders: database.JSONOf([]string{})}
	db.Create(&provider)
	user := database.User{Sub: "sub-u", Username: strPtr("nt"), Role: "admin", Enabled: true, TeamIDs: database.JSONOf([]string{})}
	db.Create(&user)
	node := database.Node{URL: "https://node.example", Type: "http", Enabled: true, Status: "active"}
	db.Create(&node)
	group := database.RoleGroup{Name: "Ops"}
	db.Create(&group)

	app := &App{GDB: db}
	pid, uid, nid, gid := fmt.Sprint(provider.ID), fmt.Sprint(user.ID), fmt.Sprint(node.ID), fmt.Sprint(group.ID)
	items := []auditLogView{
		{TargetType: strPtr("provider"), TargetID: strPtr(pid)},
		{TargetType: strPtr("user"), TargetID: strPtr(uid)},
		{TargetType: strPtr("node"), TargetID: strPtr(nid)},
		{TargetType: strPtr("role_group"), TargetID: strPtr(gid)},
		{TargetType: strPtr("provider"), TargetID: strPtr("9999")},
	}
	app.enrichAuditTargets(items)
	if items[0].TargetLabel == nil || *items[0].TargetLabel != "Acme" {
		t.Fatalf("provider label = %v", items[0].TargetLabel)
	}
	if items[1].TargetLabel == nil || *items[1].TargetLabel != "nt#"+uid {
		t.Fatalf("user label = %v", items[1].TargetLabel)
	}
	if items[2].TargetLabel == nil || *items[2].TargetLabel != "https://node.example" {
		t.Fatalf("node label = %v", items[2].TargetLabel)
	}
	if items[3].TargetLabel == nil || *items[3].TargetLabel != "Ops" {
		t.Fatalf("role group label = %v", items[3].TargetLabel)
	}
	if items[4].TargetLabel != nil {
		t.Fatalf("missing target should have no label: %v", *items[4].TargetLabel)
	}
}
