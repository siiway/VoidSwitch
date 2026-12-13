package services

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/siiway/voidswitch/internal/database"
)

type PassthroughMapping struct {
	Exposed  string `json:"exposed"`
	Upstream string `json:"upstream"`
	Pool     string `json:"pool"`
	Raw      string `json:"raw,omitempty"`
}

func (m PassthroughMapping) Legacy() string {
	if m.Raw != "" {
		return m.Raw
	}
	out := m.Exposed
	if m.Upstream != m.Exposed {
		out += " => " + m.Upstream
	}
	if m.Pool != "" {
		out += " @ " + m.Pool
	}
	return out
}

func legacyMapping(s string) PassthroughMapping {
	exposed, upstream, pool := ParsePassthroughEntry(s)
	return PassthroughMapping{Exposed: exposed, Upstream: upstream, Pool: pool, Raw: s}
}

func ReadMappings(raw database.JSON) []PassthroughMapping {
	var rows []json.RawMessage
	if json.Unmarshal(raw, &rows) != nil {
		return nil
	}
	result := make([]PassthroughMapping, 0, len(rows))
	for _, row := range rows {
		var s string
		if json.Unmarshal(row, &s) == nil {
			result = append(result, legacyMapping(s))
			continue
		}
		var m PassthroughMapping
		if json.Unmarshal(row, &m) != nil {
			return nil
		}
		result = append(result, m)
	}
	return result
}

func LegacyMappings(entries []PassthroughMapping) ([]string, []string) {
	out := make([]string, 0, len(entries))
	warnings := []string{}
	for _, m := range entries {
		s := m.Legacy()
		parsed := legacyMapping(s)
		if m.Exposed == "" || m.Upstream == "" || parsed.Exposed != m.Exposed || parsed.Upstream != m.Upstream || parsed.Pool != m.Pool || strings.HasPrefix(m.Upstream, "@cf/") || strings.HasPrefix(m.Exposed, "@cf/") || strings.Count(s, "=>") > 1 {
			warnings = append(warnings, s)
		}
		out = append(out, s)
	}
	return out, warnings
}

func EncodeMappings(current database.JSON, legacy *[]string, structured *[]PassthroughMapping) (database.JSON, error) {
	if structured != nil && legacy != nil {
		return nil, errors.New("supply only one passthrough representation")
	}
	if structured == nil {
		if legacy == nil {
			return current, nil
		}
		old, warnings := LegacyMappings(ReadMappings(current))
		if slices.Equal(*legacy, old) {
			return current, nil
		}
		if len(warnings) > 0 {
			return nil, errors.New("use the updated model manager to edit passthrough mappings")
		}
		rows := make([]PassthroughMapping, 0, len(*legacy))
		for _, s := range *legacy {
			rows = append(rows, legacyMapping(s))
		}
		return database.JSONOf(rows), nil
	}
	rows := slices.Clone(*structured)
	seen := map[string]bool{}
	for i := range rows {
		m := &rows[i]
		m.Exposed = strings.TrimSpace(m.Exposed)
		m.Upstream = strings.TrimSpace(m.Upstream)
		m.Pool = strings.TrimSpace(m.Pool)
		if m.Upstream == "" {
			m.Upstream = m.Exposed
		}
		if m.Exposed == "" || m.Upstream == "" || seen[m.Exposed] {
			return nil, errors.New("passthrough aliases must be nonempty and unique")
		}
		seen[m.Exposed] = true
		if parsed := legacyMapping(m.Raw); parsed != *m {
			m.Raw = ""
		}
	}
	return database.JSONOf(rows), nil
}

func KeepMappings(raw database.JSON, remove func(string) bool) (database.JSON, int) {
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil {
		return raw, 0
	}
	mappings := ReadMappings(raw)
	if len(mappings) != len(entries) {
		return raw, 0
	}
	kept := make([]json.RawMessage, 0, len(entries))
	for i, m := range mappings {
		if !remove(m.Exposed) {
			kept = append(kept, entries[i])
		}
	}
	return database.JSONOf(kept), len(entries) - len(kept)
}
