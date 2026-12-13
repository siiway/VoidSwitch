package handlers

import (
	"fmt"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// TestTokenAllowlistGatesStaff proves a staff owner's identity-group exemption
// for model access does not bypass the token's own allow-list: a staff token
// restricted to one model cannot call another, even though the person could call
// everything directly. This is the "intersect owner's access with the token
// allow-list" rule, exercised through modelAllowedForToken (the first gate in
// checkGatewayAccess).
func TestTokenAllowlistGatesStaff(t *testing.T) {
	token := &database.VoidToken{AllowedModels: database.JSONOf([]string{"allowed-model"})}
	if !modelAllowedForToken(token, "allowed-model") {
		t.Fatal("the allow-listed model must pass")
	}
	if modelAllowedForToken(token, "other-model") {
		t.Fatal("a staff token restricted to one model must not permit another")
	}

	// Empty list means "every model the owner can reach" — but that reach is
	// still gated downstream by role groups; here the token gate is open.
	open := &database.VoidToken{AllowedModels: database.JSONOf([]string{})}
	if !modelAllowedForToken(open, "anything") {
		t.Fatal("an empty allow-list must not block the token gate")
	}

	// A corrupted column fails closed: it never widens to "allow everything".
	broken := &database.VoidToken{AllowedModels: database.JSON([]byte(`{"not":"a list"}`))}
	if modelAllowedForToken(broken, "anything") {
		t.Fatal("a malformed allow-list must deny, never widen")
	}
}

// TestGatewayUserViewCarriesRoleGroups proves the gateway builds a UserView from
// the token owner (role + memberships), so gates run as the owner, not an editor.
func TestGatewayUserViewCarriesRoleGroups(t *testing.T) {
	db, err := gorm.Open(
		sqlite.Open(fmt.Sprintf("file:gwuv-%d?mode=memory&cache=shared", time.Now().UnixNano())),
		&gorm.Config{},
	)
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, derr := db.DB(); derr == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&database.RoleGroupMembership{}, &database.RoleGroupAdminship{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	db.Create(&database.RoleGroupMembership{UserID: 5, RoleGroupID: 11, Source: "manual"})
	db.Create(&database.RoleGroupMembership{UserID: 5, RoleGroupID: 12, Source: "manual"})

	a := &App{GDB: db}
	user := &database.User{ID: 5, Sub: "s", Role: "member", Enabled: true}
	uv := a.gatewayUserView(user)
	if uv.Role != "member" {
		t.Fatalf("role = %q, want member", uv.Role)
	}
	if len(uv.GroupIDs) != 2 {
		t.Fatalf("group ids = %v, want 2 memberships", uv.GroupIDs)
	}
	if uv.IsStaff() {
		t.Fatal("a member must not be treated as staff")
	}
	_ = core.CtxUser
}
