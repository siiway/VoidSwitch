package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

// logFilterTestApp builds an App over an in-memory database with a handful of
// request and audit rows, behind a router that injects one signed-in user.
func logFilterTestApp(t *testing.T, role string) (*App, *gin.Engine) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dsn := fmt.Sprintf("file:logfilter-%d?mode=memory&cache=shared", time.Now().UnixNano())
	// timestamptz is a text column under sqlite, which refuses to scan it back
	// into a time.Time; the test schema mirrors the production columns with
	// sqlite-native types instead.
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(
		&database.User{}, &database.VoidToken{}, &database.Setting{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	for _, ddl := range []string{
		`CREATE TABLE request_logs (
			id integer PRIMARY KEY AUTOINCREMENT,
			ts datetime NOT NULL,
			started_at datetime,
			finished_at datetime,
			first_token_ms real,
			req_status varchar(16),
			client_ip varchar(64),
			user_sub varchar(255),
			token_id integer,
			provider_name varchar(255),
			model varchar(255),
			upstream_model varchar(255),
			inbound_style varchar(32),
			upstream_style varchar(32),
			status_code integer,
			success boolean NOT NULL DEFAULT false,
			latency_ms real,
			prompt_tokens bigint NOT NULL DEFAULT 0,
			completion_tokens bigint NOT NULL DEFAULT 0,
			total_tokens bigint NOT NULL DEFAULT 0,
			stream boolean NOT NULL DEFAULT false,
			attempts integer NOT NULL DEFAULT 0,
			provider_attempts integer NOT NULL DEFAULT 0,
			network_attempts integer NOT NULL DEFAULT 0,
			error text,
			user_agent text,
			client_type varchar(32),
			conversation_id integer, message_id integer, run_id integer,
			is_opencode boolean NOT NULL DEFAULT false,
			opencode_plugin varchar(8),
			debug boolean NOT NULL DEFAULT false,
			log_level integer NOT NULL DEFAULT 0,
			session_id varchar(128),
			provider_id integer,
			key_id integer,
			proxy_id integer,
			req_method varchar(16),
			req_headers json,
			req_body text,
			resp_headers json,
			resp_body text,
			debug_attempts json,
			attempts_summary json,
			upstream_url text,
			proxy_url text
		)`,
		`CREATE TABLE audit_logs (
			id integer PRIMARY KEY AUTOINCREMENT,
			ts datetime NOT NULL,
			actor_sub varchar(255),
			actor_name varchar(255),
			action varchar(128) NOT NULL,
			scope varchar(16) NOT NULL,
			target_type varchar(64),
			target_id varchar(64),
			detail json,
			ip varchar(64),
			user_agent text,
			credential varchar(64),
			sensitive_ciphertext text
		)`,
	} {
		if err := db.Exec(ddl).Error; err != nil {
			t.Fatalf("create table: %v", err)
		}
	}

	user := database.User{Sub: "sub-alice", Role: role, Enabled: true, TeamIDs: database.JSONOf([]string{})}
	if err := db.Create(&user).Error; err != nil {
		t.Fatalf("create user: %v", err)
	}

	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	rows := []database.RequestLog{
		{TS: base, Success: true, StatusCode: intPtr(200), Model: strPtr("gpt-4o"), ProviderName: strPtr("acme"),
			UserSub: strPtr("sub-alice"), ClientIP: strPtr("10.0.0.1"), TotalTokens: 120, Attempts: 1,
			ReqStatus: strPtr("completed"), FirstTokenMs: f64Ptr(100)},
		{TS: base.Add(time.Minute), Success: false, StatusCode: intPtr(500), Model: strPtr("gpt-4o-mini"),
			ProviderName: strPtr("acme"), UserSub: strPtr("sub-alice"), ClientIP: strPtr("10.0.1.7"),
			TotalTokens: 40, Attempts: 3, ReqStatus: strPtr("error"), FirstTokenMs: f64Ptr(400)},
		{TS: base.Add(2 * time.Minute), Success: true, StatusCode: intPtr(201), Model: strPtr("claude-3"),
			ProviderName: strPtr("beta"), UserSub: strPtr("sub-alice"), ClientIP: strPtr("192.168.1.9"),
			TotalTokens: 900, Attempts: 1, ReqStatus: strPtr("completed"), FirstTokenMs: f64Ptr(250)},
	}
	for i := range rows {
		if err := db.Create(&rows[i]).Error; err != nil {
			t.Fatalf("create request log: %v", err)
		}
	}
	audits := []database.AuditLog{
		{TS: base, Action: "provider.update", Scope: "admin", TargetType: strPtr("provider"),
			TargetID: strPtr("1"), ActorSub: strPtr("sub-alice"), ActorName: strPtr("Alice"),
			Detail: database.JSON(`{}`), IP: strPtr("10.0.0.1")},
		{TS: base.Add(time.Minute), Action: "token.create", Scope: "self", TargetType: strPtr("void_token"),
			TargetID: strPtr("7"), ActorSub: strPtr("sub-alice"), ActorName: strPtr("Alice"),
			Detail: database.JSON(`{}`), IP: strPtr("10.0.0.2")},
	}
	for i := range audits {
		if err := db.Create(&audits[i]).Error; err != nil {
			t.Fatalf("create audit log: %v", err)
		}
	}

	app := &App{GDB: db}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(core.CtxUser, &core.UserView{User: &user, Role: role})
		c.Next()
	})
	r.GET("/api/admin/logs/requests", app.logsRequestsList)
	r.GET("/api/admin/logs/audit", app.logsAuditList)
	return app, r
}

func intPtr(v int) *int         { return &v }
func f64Ptr(v float64) *float64 { return &v }

// logPage is the decoded body both list endpoints return.
type logPage struct {
	Items []struct {
		ID          int     `json:"id"`
		ActorSub    *string `json:"actor_sub"`
		StatusCode  *int    `json:"status_code"`
		TotalTokens int64   `json:"total_tokens"`
	} `json:"items"`
	Total  int64 `json:"total"`
	Limit  int   `json:"limit"`
	Offset int   `json:"offset"`
}

func fetchLogPage(t *testing.T, r *gin.Engine, path string, query url.Values) (int, logPage) {
	t.Helper()
	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodGet, path+"?"+query.Encode(), nil)
	r.ServeHTTP(w, req)
	var page logPage
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatalf("decode page: %v", err)
		}
	}
	return w.Code, page
}

// joinedConditions packs several conditions into the single `filters` value the
// dashboard sends (its API sets one value per parameter).
func joinedConditions(t *testing.T, list ...logFilterCondition) string {
	t.Helper()
	parts := make([]string, 0, len(list))
	for _, condition := range list {
		raw, err := json.Marshal(condition)
		if err != nil {
			t.Fatalf("encode condition: %v", err)
		}
		parts = append(parts, string(raw))
	}
	return strings.Join(parts, "&")
}

func conditions(t *testing.T, list ...logFilterCondition) url.Values {
	t.Helper()
	query := url.Values{}
	for _, condition := range list {
		raw, err := json.Marshal(condition)
		if err != nil {
			t.Fatalf("encode condition: %v", err)
		}
		query.Add("filters", string(raw))
	}
	return query
}

// TestRequestLogFiltersNarrowBeforePaging pins the contract the Logs page
// relies on: every condition is applied before the page is cut, and `total`
// counts the matching rows rather than the page.
func TestRequestLogFiltersNarrowBeforePaging(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")

	code, page := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "status_code", Operator: "gte", Values: []string{"500"}},
	))
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if page.Total != 1 || len(page.Items) != 1 {
		t.Fatalf("gte 500 matched total=%d items=%d, want 1/1", page.Total, len(page.Items))
	}
	if page.Items[0].StatusCode == nil || *page.Items[0].StatusCode != 500 {
		t.Fatalf("wrong row: %+v", page.Items[0])
	}

	// A text "contains" matches any row whose model has the substring, and the
	// page size is honoured even though more rows match the filter set.
	code, page = fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "model", Operator: "contains", Values: []string{"gpt"}},
	))
	if code != http.StatusOK || page.Total != 2 {
		t.Fatalf("contains gpt matched total=%d (status %d), want 2", page.Total, code)
	}
	if len(page.Items) != 2 {
		t.Fatalf("page carried %d rows, want 2", len(page.Items))
	}

	// Two conditions are ANDed: both must hold.
	code, page = fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "provider", Operator: "eq", Values: []string{"acme"}},
		logFilterCondition{Field: "status_code", Operator: "lt", Values: []string{"300"}},
	))
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("ANDed filters matched total=%d (status %d), want 1", page.Total, code)
	}
}

// TestJoinedFilterValue covers the single-parameter encoding: several conditions
// arrive in one value, separated by "&".
func TestJoinedFilterValue(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")
	code, page := fetchLogPage(t, r, "/api/admin/logs/requests", url.Values{
		"filters": []string{joinedConditions(t,
			logFilterCondition{Field: "provider", Operator: "eq", Values: []string{"acme"}},
			logFilterCondition{Field: "status_code", Operator: "gte", Values: []string{"400"}},
		)},
	})
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("joined conditions matched total=%d (status %d), want 1", page.Total, code)
	}
}

func TestRequestLogFilterTimeAndEmpty(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")
	status, _ := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "duration", Operator: "empty"},
	))
	if status != http.StatusOK {
		t.Fatalf("duration empty filter returned %d", status)
	}

	// Times are the local `datetime-local` strings the page sends, read as UTC
	// by the parser, so a window covers what the picker showed.
	code, page := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "time", Operator: "between", Values: []string{"2026-12-01T12:00", "2026-12-01T12:01"}},
	))
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("between matched total=%d (status %d), want 1", page.Total, code)
	}

	// "is not empty" over a nullable column returns the rows that carry a value.
	code, page = fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "client_ip", Operator: "notEmpty"},
	))
	if code != http.StatusOK || page.Total != 3 {
		t.Fatalf("notEmpty client_ip matched total=%d (status %d), want 3", page.Total, code)
	}
}

func TestRequestLogFilterTextMatchesUserName(t *testing.T) {
	app, r := logFilterTestApp(t, "admin")
	name := "Alice Cooper"
	if err := app.GDB.Model(&database.User{}).Where("sub = ?", "sub-alice").
		Update("username", name).Error; err != nil {
		t.Fatalf("rename user: %v", err)
	}
	for _, needle := range []string{"cooper", "Alice Cooper#"} {
		code, page := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
			logFilterCondition{Field: "user", Operator: "contains", Values: []string{needle}},
		))
		if code != http.StatusOK || page.Total != 3 {
			t.Fatalf("%q matched total=%d (status %d), want 3", needle, page.Total, code)
		}
	}
}

// TestRequestLogFilterWhitelistRejects pins the failure mode for a field or
// operator the server does not know: a 400, never a silently unfiltered list.
func TestRequestLogFilterWhitelistRejects(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")

	cases := []url.Values{
		conditions(t, logFilterCondition{Field: "password", Operator: "eq", Values: []string{"x"}}),
		conditions(t, logFilterCondition{Field: "model", Operator: "gte", Values: []string{"x"}}),
		conditions(t, logFilterCondition{Field: "id", Operator: "contains", Values: []string{"1"}}),
		conditions(t, logFilterCondition{Field: "id", Operator: "eq", Values: []string{"abc"}}),
		conditions(t, logFilterCondition{Field: "model", Operator: "eq", Values: []string{}}),
	}
	for i, query := range cases {
		code, _ := fetchLogPage(t, r, "/api/admin/logs/requests", query)
		if code != http.StatusBadRequest {
			t.Fatalf("case %d answered %d, want 400", i, code)
		}
	}

	// Malformed JSON and an unknown sort column fail the same way.
	bad := url.Values{"filters": []string{"{not json"}}
	if code, _ := fetchLogPage(t, r, "/api/admin/logs/requests", bad); code != http.StatusBadRequest {
		t.Fatalf("malformed filter answered %d, want 400", code)
	}
	sort := conditions(t)
	sort.Set("sort", "some_column")
	if code, _ := fetchLogPage(t, r, "/api/admin/logs/requests", sort); code != http.StatusBadRequest {
		t.Fatalf("unknown sort answered %d, want 400", code)
	}
	sort.Set("sort", "tokens")
	sort.Set("dir", "sideways")
	if code, _ := fetchLogPage(t, r, "/api/admin/logs/requests", sort); code != http.StatusBadRequest {
		t.Fatalf("unknown direction answered %d, want 400", code)
	}
}

func TestRequestLogSortAndLimit(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")

	query := conditions(t)
	query.Set("sort", "tokens")
	query.Set("dir", "asc")
	code, page := fetchLogPage(t, r, "/api/admin/logs/requests", query)
	if code != http.StatusOK || len(page.Items) != 3 {
		t.Fatalf("sorted list answered %d with %d rows", code, len(page.Items))
	}
	if page.Items[0].TotalTokens != 40 || page.Items[2].TotalTokens != 900 {
		t.Fatalf("ascending token order is %d…%d", page.Items[0].TotalTokens, page.Items[2].TotalTokens)
	}

	// The page is a slice of that same order, so page two continues where page
	// one stopped instead of repeating a row.
	query.Set("limit", "1")
	query.Set("offset", "1")
	_, second := fetchLogPage(t, r, "/api/admin/logs/requests", query)
	if second.Limit != 1 || len(second.Items) != 1 || second.Items[0].TotalTokens != 120 {
		t.Fatalf("second page is %+v (limit %d)", second.Items, second.Limit)
	}

	// A page size beyond the cap is clamped rather than honoured.
	query.Set("limit", "100000")
	_, clamped := fetchLogPage(t, r, "/api/admin/logs/requests", query)
	if clamped.Limit != logPageSizeMax {
		t.Fatalf("limit clamped to %d, want %d", clamped.Limit, logPageSizeMax)
	}
}

func TestAuditLogFiltersAndSort(t *testing.T) {
	_, r := logFilterTestApp(t, "admin")

	code, page := fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "scope", Operator: "eq", Values: []string{"admin"}},
	))
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("scope filter matched total=%d (status %d), want 1", page.Total, code)
	}

	// `in` over a choice field is the multi-select the FilterBuilder produces.
	code, page = fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "action", Operator: "in", Values: []string{"provider.update", "token.create"}},
	))
	if code != http.StatusOK || page.Total != 2 {
		t.Fatalf("action in matched total=%d (status %d), want 2", page.Total, code)
	}

	code, page = fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "actor", Operator: "contains", Values: []string{"ali"}},
	))
	if code != http.StatusOK || page.Total != 2 {
		t.Fatalf("actor contains matched total=%d (status %d), want 2", page.Total, code)
	}

	code, _ = fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "detail", Operator: "eq", Values: []string{"{}"}},
	))
	if code != http.StatusBadRequest {
		t.Fatalf("non-filterable audit field answered %d, want 400", code)
	}
}

// TestAuditLogMemberScopeSurvivesFilters keeps the two together: the visibility
// predicate is applied before a filter narrows, so a member cannot widen their
// view by filtering.
func TestAuditLogMemberScopeSurvivesFilters(t *testing.T) {
	app, r := logFilterTestApp(t, "user")
	other := database.AuditLog{TS: time.Now().UTC(), Action: "user.update", Scope: "admin",
		TargetType: strPtr("user"), TargetID: strPtr("999"), ActorSub: strPtr("sub-bob"),
		ActorName: strPtr("Bob"), Detail: database.JSON(`{}`)}
	if err := app.GDB.Create(&other).Error; err != nil {
		t.Fatalf("create audit log: %v", err)
	}

	code, page := fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "action", Operator: "contains", Values: []string{"update"}},
	))
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if page.Total != 1 {
		t.Fatalf("member saw %d rows across the filtered set, want 1", page.Total)
	}
	for _, item := range page.Items {
		if item.ActorSub != nil && *item.ActorSub == "sub-bob" {
			t.Fatalf("member saw another actor's row")
		}
	}
}

// TestLikePatternEscapesMetacharacters: a literal % or _ in a filter value must
// match itself rather than act as a wildcard.
func TestLikePatternEscapesMetacharacters(t *testing.T) {
	if got := likePattern("100%", "%", "%"); got != `%100\%%` {
		t.Fatalf("percent escaped as %q", got)
	}
	if got := likePattern("a_b", "%", "%"); got != `%a\_b%` {
		t.Fatalf("underscore escaped as %q", got)
	}
	if got := likePattern(`c:\x`, "%", "%"); got != `%c:\\x%` {
		t.Fatalf("backslash escaped as %q", got)
	}
}

func TestLogWildcardFilters(t *testing.T) {
	app, r := logFilterTestApp(t, "admin")
	for _, tc := range []struct {
		field   string
		pattern string
		want    int64
	}{
		{"model", "GPT-?O*", 2},
		{"model", "gpt", 0},
		{"model", "*", 3},
		{"model", "gpt%", 0},
		{"model", "gpt_4o", 0},
		{"user", "*ALICE*", 3},
	} {
		code, page := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
			logFilterCondition{Field: tc.field, Operator: "wildcard", Values: []string{tc.pattern}},
		))
		if code != http.StatusOK || page.Total != tc.want {
			t.Errorf("%s %q: status=%d total=%d want=%d", tc.field, tc.pattern, code, page.Total, tc.want)
		}
	}
	if got := wildcardPattern(`a%_\?*.[x]`); got != `a\%\_\\_%.[x]` {
		t.Fatalf("escaped wildcard: %q", got)
	}
	code, _ := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "id", Operator: "wildcard", Values: []string{"*"}},
	))
	if code != http.StatusBadRequest {
		t.Fatalf("numeric wildcard: %d", code)
	}
	if err := app.GDB.Model(&database.RequestLog{}).Where("id = ?", 1).Update("status_code", nil).Error; err != nil {
		t.Fatal(err)
	}
	code, page := fetchLogPage(t, r, "/api/admin/logs/requests", conditions(t,
		logFilterCondition{Field: "status_code", Operator: "empty"},
	))
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("numeric empty: status=%d total=%d", code, page.Total)
	}
	code, page = fetchLogPage(t, r, "/api/admin/logs/audit", conditions(t,
		logFilterCondition{Field: "action", Operator: "wildcard", Values: []string{"PROVIDER.*"}},
	))
	if code != http.StatusOK || page.Total != 1 {
		t.Fatalf("audit wildcard: status=%d total=%d", code, page.Total)
	}
}
