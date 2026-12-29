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
	// Each table can be denied, missing, cut or complete. Only the latter two can have rows.
	unavailable := map[string]bool{}
	for _, group := range [][]string{page.Denied, page.Missing, page.More} {
		for _, table := range group {
			if _, seen := unavailable[table]; seen || len(domain.Fields(table)) == 0 {
				return nil, domain.InvalidReply
			}
			unavailable[table] = true
		}
	}
	for _, table := range page.More {
		unavailable[table] = false
	}
	result := p.ScriptFindResult{Origin: q.Origin, Matches: []p.ScriptFindMatch{}, Denied: page.Denied, Missing: page.Missing, More: page.More}
	counts := map[string]int{}
	for _, row := range page.Matches {
		counts[row.Table]++
		fields := domain.Fields(row.Table)
		if unavailable[row.Table] || len(fields) == 0 || counts[row.Table] > 50 {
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
