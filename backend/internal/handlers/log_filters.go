package handlers

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Server-side filtering, sorting and paging for the two log tables.
//
// The client sends its filter set as JSON in the repeated `filters` query
// parameter, one `{"field","operator","values"}` per condition, and the sort as
// `sort` / `dir`. Nothing the client names reaches SQL directly: a field must be
// in the table's whitelist (which maps it to a column and a type), and an
// operator must be one that type allows. An unknown field or operator is
// rejected with 400 rather than silently ignored, so a stale bookmark fails
// loudly instead of showing the wrong rows.
//
// The whole matching set is filtered and sorted before the page is cut, so a
// page is always a slice of the same ordered result and never repeats or skips
// a row between requests.

// Paging bounds shared by the log lists.
const (
	logPageSizeMin     = 1
	logPageSizeMax     = 500
	logPageSizeDefault = 50
)

type filterValueType int

const (
	filterText filterValueType = iota
	filterNumber
	filterTime
	filterBool
)

// logFilterField describes one filterable, sortable field of a log table.
type logFilterField struct {
	// Column is the SQL column the field reads, already a constant.
	Column string
	Type   filterValueType
	// TextColumn is set when the field is searched through a joined label
	// column (an actor's display name rather than their sub).
	TextColumn string
}

type logFilterCondition struct {
	Field    string   `json:"field"`
	Operator string   `json:"operator"`
	Values   []string `json:"values"`
}

// logSort is the order a list is returned in: newest id first unless the
// caller asked for something else. Id is always the tie-breaker, so equal
// values (two rows sharing a timestamp) keep a stable order across pages.
type logSort struct {
	Column    string
	Direction string
}

var (
	requestLogFields = map[string]logFilterField{
		"id":          {Column: "id", Type: filterNumber},
		"time":        {Column: "ts", Type: filterTime},
		"user":        {Column: "user_sub", Type: filterText, TextColumn: "user_name"},
		"token":       {Column: "token_id", Type: filterNumber, TextColumn: "token_name"},
		"model":       {Column: "model", Type: filterText},
		"provider":    {Column: "provider_name", Type: filterText},
		"client_ip":   {Column: "client_ip", Type: filterText},
		"req_status":  {Column: "req_status", Type: filterText},
		"status_code": {Column: "status_code", Type: filterNumber},
		"ttft":        {Column: "first_token_ms", Type: filterNumber},
		"duration":    {Column: "latency_ms", Type: filterNumber},
		"tokens":      {Column: "total_tokens", Type: filterNumber},
		"attempts":    {Column: "attempts", Type: filterNumber},
	}

	auditLogFields = map[string]logFilterField{
		"id":          {Column: "id", Type: filterNumber},
		"time":        {Column: "ts", Type: filterTime},
		"actor":       {Column: "actor_sub", Type: filterText, TextColumn: "actor_name"},
		"scope":       {Column: "scope", Type: filterText},
		"action":      {Column: "action", Type: filterText},
		"target_type": {Column: "target_type", Type: filterText},
		"target_id":   {Column: "target_id", Type: filterText},
		"ip":          {Column: "ip", Type: filterText},
		"user_agent":  {Column: "user_agent", Type: filterText},
		"credential":  {Column: "credential", Type: filterText},
	}
)

// operatorsByType is the whitelist of operators each field type accepts. It
// mirrors the FilterBuilder's own list: a type offers only what it can compare.
var operatorsByType = map[filterValueType][]string{
	filterText:   {"eq", "ne", "contains", "notContains", "prefix", "wildcard", "in", "notIn", "empty", "notEmpty"},
	filterNumber: {"eq", "ne", "lt", "lte", "gt", "gte", "in", "notIn", "empty", "notEmpty"},
	filterTime:   {"before", "after", "between", "empty", "notEmpty"},
	filterBool:   {"eq", "ne", "empty", "notEmpty"},
}

func operatorAllowed(t filterValueType, op string) bool {
	for _, candidate := range operatorsByType[t] {
		if candidate == op {
			return true
		}
	}
	return false
}

func unaryOperator(op string) bool { return op == "empty" || op == "notEmpty" }

func listOperator(op string) bool { return op == "in" || op == "notIn" }

// parseLogFilters reads the `filters` parameter. Each value is one condition;
// the dashboard cannot repeat a parameter, so it may instead send several
// conditions joined with "&" in a single value. A malformed condition is an
// error, not an omitted filter.
func parseLogFilters(c *gin.Context) ([]logFilterCondition, error) {
	var out []logFilterCondition
	var raw_conditions []string
	for _, value := range c.QueryArray("filters") {
		for _, part := range strings.Split(value, "&") {
			if part = strings.TrimSpace(part); part != "" {
				raw_conditions = append(raw_conditions, part)
			}
		}
	}
	for _, raw := range raw_conditions {
		var condition logFilterCondition
		if err := json.Unmarshal([]byte(raw), &condition); err != nil {
			return nil, fmt.Errorf("malformed filter: %v", err)
		}
		condition.Field = strings.TrimSpace(condition.Field)
		condition.Operator = strings.TrimSpace(condition.Operator)
		out = append(out, condition)
	}
	return out, nil
}

// applyLogFilters narrows q by every condition, ANDed.
func applyLogFilters(q *gorm.DB, fields map[string]logFilterField, conditions []logFilterCondition) (*gorm.DB, error) {
	for _, condition := range conditions {
		field, ok := fields[condition.Field]
		if !ok {
			return nil, fmt.Errorf("unknown filter field: %s", condition.Field)
		}
		if !operatorAllowed(field.Type, condition.Operator) {
			return nil, fmt.Errorf("operator %q is not allowed on %s", condition.Operator, condition.Field)
		}
		next, err := applyLogFilter(q, condition.Field, field, condition)
		if err != nil {
			return nil, err
		}
		q = next
	}
	return q, nil
}

func applyLogFilter(q *gorm.DB, name string, field logFilterField, condition logFilterCondition) (*gorm.DB, error) {
	column := quoteIdentifier(field.Column)
	op := condition.Operator
	if unaryOperator(op) {
		if field.Type != filterText {
			if op == "empty" {
				return q.Where(column + " IS NULL"), nil
			}
			return q.Where(column + " IS NOT NULL"), nil
		}
		if op == "empty" {
			return q.Where("(" + column + " IS NULL OR " + column + " = '')"), nil
		}
		return q.Where("(" + column + " IS NOT NULL AND " + column + " <> '')"), nil
	}

	values := make([]string, 0, len(condition.Values))
	for _, v := range condition.Values {
		if v = strings.TrimSpace(v); v != "" {
			values = append(values, v)
		}
	}
	if len(values) == 0 {
		return nil, fmt.Errorf("filter on %s needs a value", name)
	}

	switch field.Type {
	case filterTime:
		times := make([]time.Time, 0, len(values))
		for _, v := range values {
			t, err := parseFilterTime(v)
			if err != nil {
				return nil, fmt.Errorf("filter on %s: %v", name, err)
			}
			times = append(times, t)
		}
		switch op {
		case "before":
			return q.Where(column+" < ?", times[0]), nil
		case "after":
			return q.Where(column+" >= ?", times[0]), nil
		default:
			if len(times) != 2 {
				return nil, fmt.Errorf("filter on %s: between needs two times", name)
			}
			if times[0].After(times[1]) {
				times[0], times[1] = times[1], times[0]
			}
			return q.Where(column+" >= ? AND "+column+" < ?", times[0], times[1]), nil
		}

	case filterNumber:
		numbers := make([]int64, 0, len(values))
		for _, v := range values {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil {
				return nil, fmt.Errorf("filter on %s: %q is not a number", name, v)
			}
			numbers = append(numbers, n)
		}
		switch op {
		case "eq":
			return q.Where(column+" = ?", numbers[0]), nil
		case "ne":
			return q.Where("("+column+" IS NULL OR "+column+" <> ?)", numbers[0]), nil
		case "lt":
			return q.Where(column+" < ?", numbers[0]), nil
		case "lte":
			return q.Where(column+" <= ?", numbers[0]), nil
		case "gt":
			return q.Where(column+" > ?", numbers[0]), nil
		case "gte":
			return q.Where(column+" >= ?", numbers[0]), nil
		case "in":
			return q.Where(column+" IN ?", numbers), nil
		default:
			return q.Where("("+column+" IS NULL OR "+column+" NOT IN ?)", numbers), nil
		}

	case filterBool:
		b, err := strconv.ParseBool(values[0])
		if err != nil {
			return nil, fmt.Errorf("filter on %s: %q is not a boolean", name, values[0])
		}
		if op == "ne" {
			return q.Where(column+" <> ?", b), nil
		}
		return q.Where(column+" = ?", b), nil
	}

	// Text: a label column (a user's name) is searched alongside the raw value,
	// so typing a person's name matches the rows they acted in.
	targets := []string{column}
	if field.TextColumn == "user_name" {
		targets = append(targets, `(SELECT COALESCE(NULLIF(username,''),name,sub) || '#' || CAST(id AS text) FROM users WHERE users.sub = request_logs.user_sub)`)
	} else if field.TextColumn != "" {
		targets = append(targets, quoteIdentifier(field.TextColumn))
	}
	like := func(pattern string) *gorm.DB {
		clauses := make([]string, 0, len(targets))
		args := make([]any, 0, len(targets))
		for _, target := range targets {
			clauses = append(clauses, `LOWER(CAST(`+target+` AS text)) LIKE LOWER(?) ESCAPE '\'`)
			args = append(args, pattern)
		}
		return q.Where("("+strings.Join(clauses, " OR ")+")", args...)
	}

	switch op {
	case "eq":
		return q.Where(column+" = ?", values[0]), nil
	case "ne":
		return q.Where("("+column+" IS NULL OR "+column+" <> ?)", values[0]), nil
	case "contains":
		return like(likePattern(values[0], "%", "%")), nil
	case "notContains":
		clauses := make([]string, 0, len(targets))
		args := make([]any, 0, len(targets))
		for _, target := range targets {
			clauses = append(clauses, `(CAST(`+target+` AS text) IS NULL OR LOWER(CAST(`+target+` AS text)) NOT LIKE LOWER(?) ESCAPE '\')`)
			args = append(args, likePattern(values[0], "%", "%"))
		}
		return q.Where(strings.Join(clauses, " AND "), args...), nil
	case "prefix":
		return like(likePattern(values[0], "", "%")), nil
	case "wildcard":
		return like(wildcardPattern(values[0])), nil
	case "in":
		if field.TextColumn != "" {
			return q.Where("("+column+" IN ? OR "+quoteIdentifier(field.TextColumn)+" IN ?)", values, values), nil
		}
		return q.Where(column+" IN ?", values), nil
	default: // notIn
		if field.TextColumn != "" {
			return q.Where(
				"("+column+" IS NULL OR "+column+" NOT IN ?) AND ("+
					quoteIdentifier(field.TextColumn)+" IS NULL OR "+
					quoteIdentifier(field.TextColumn)+" NOT IN ?)",
				values, values,
			), nil
		}
		return q.Where("("+column+" IS NULL OR "+column+" NOT IN ?)", values), nil
	}
}

// likePattern escapes LIKE's own metacharacters so a literal "%" or "_" in the
// input matches itself, then applies the surrounding wildcards.
func likePattern(value, before, after string) string {
	escaped := strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(value)
	return before + escaped + after
}

func wildcardPattern(value string) string {
	return strings.NewReplacer("*", "%", "?", "_").Replace(likePattern(value, "", ""))
}

func parseFilterTime(value string) (time.Time, error) {
	if t, ok := parseTimeParam(value); ok {
		return t, nil
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04", "2006-01-02 15:04"} {
		if t, err := time.Parse(layout, value); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("%q is not a time", value)
}

// parseLogSort reads `sort` / `dir`. An unknown column or direction is an error;
// no sort means newest first.
func parseLogSort(c *gin.Context, fields map[string]logFilterField, defaultColumn string) (logSort, error) {
	column := strings.TrimSpace(c.Query("sort"))
	direction := strings.ToLower(strings.TrimSpace(c.DefaultQuery("dir", "desc")))
	if direction != "asc" && direction != "desc" {
		return logSort{}, fmt.Errorf("dir must be asc or desc")
	}
	if column == "" {
		return logSort{Column: defaultColumn, Direction: direction}, nil
	}
	field, ok := fields[column]
	if !ok {
		return logSort{}, fmt.Errorf("unknown sort field: %s", column)
	}
	return logSort{Column: field.Column, Direction: direction}, nil
}

// order applies the sort with the id as a stable tie-breaker.
func (s logSort) order(q *gorm.DB) *gorm.DB {
	column := quoteIdentifier(s.Column)
	expr := column + " " + s.Direction
	if s.Column != "id" {
		// NULLs last in both directions, so an empty cell never floats to the
		// top of a page.
		expr += " NULLS LAST, id " + s.Direction
	}
	return q.Order(expr)
}

// parseLimit reads the requested page size, clamped to the accepted range.
func parseLimit(c *gin.Context, fallback int) int {
	limit, err := strconv.Atoi(strings.TrimSpace(c.Query("limit")))
	if err != nil || limit <= 0 {
		limit = fallback
	}
	if limit < logPageSizeMin {
		limit = logPageSizeMin
	}
	if limit > logPageSizeMax {
		limit = logPageSizeMax
	}
	return limit
}

// quoteIdentifier wraps a known column name for SQL. Column names here come
// from the whitelist constants above, never from the request.
func quoteIdentifier(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}
