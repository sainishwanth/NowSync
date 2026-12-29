package service

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

// List registrations without asking every browser to refresh its identity.
func (h *hub) scriptOrigins() p.ScriptOriginsResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	origins := []string{}
	for _, reg := range h.registrations {
		origins = append(origins, reg.provider.Instance().Origin)
	}
	slices.Sort(origins)
	return p.ScriptOriginsResult{Origins: slices.Compact(origins)}
}

func (h *hub) find(ctx context.Context, m *member, q p.ScriptFindParams) (any, error) {
	text := strings.TrimSpace(q.Text)
	if utf8.RuneCountInString(text) < 2 {
		return nil, errParams
	}
	from, err := h.providers(m, q.Origin, "")
	if err != nil {
		return nil, err
	}
	page, _, err := readFrom(from, func(b *browser.Provider) (p.ProviderFindResult, error) {
		reading, cancel := context.WithTimeout(ctx, h.wait.read)
		defer cancel()
		return b.Find(reading, text)
	})
	if err != nil {
		return nil, err
	}
	// Coverage is a partition. More and hidden are annotations on searched tables.
	// An extension may have a different catalog, so only compare known tables.
	result := p.ScriptFindResult{Origin: q.Origin, Matches: []p.ScriptFindMatch{}}
	seen := map[string]bool{}
	copyTables := func(src []string, dst *[]string, annotation bool) bool {
		*dst = []string{}
		for _, table := range src {
			if len(domain.Fields(table)) == 0 {
				continue
			}
			if annotation {
				if !slices.Contains(result.Searched, table) || slices.Contains(*dst, table) {
					return false
				}
			} else if seen[table] {
				return false
			}
			seen[table] = true
			*dst = append(*dst, table)
		}
		return true
	}
	if !copyTables(page.Searched, &result.Searched, false) || !copyTables(page.Denied, &result.Denied, false) ||
		!copyTables(page.Missing, &result.Missing, false) || !copyTables(page.Unsearched, &result.Unsearched, false) ||
		!copyTables(page.More, &result.More, true) || !copyTables(page.Hidden, &result.Hidden, true) {
		return nil, domain.InvalidReply
	}
	for _, table := range domain.Tables() {
		if !seen[table] {
			result.Unsearched = append(result.Unsearched, table)
		}
	}
	counts := map[string]int{}
	for _, row := range page.Matches {
		fields := domain.Fields(row.Table)
		if len(fields) == 0 {
			continue
		}
		counts[row.Table]++
		if !slices.Contains(result.Searched, row.Table) || counts[row.Table] > 50 {
			return nil, domain.InvalidReply
		}
		match := p.ScriptFindMatch{Table: row.Table, RecordID: row.RecordID, Kind: row.Kind, Name: row.Name, Scope: row.Scope}
		for _, field := range fields {
			d, _ := domain.Describe(row.Table, field)
			match.Fields = append(match.Fields, p.ScriptField{Field: field, Writable: d.Writable})
		}
		result.Matches = append(result.Matches, match)
	}
	return result, nil
}
