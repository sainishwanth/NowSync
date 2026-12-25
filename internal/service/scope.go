package service

import (
	"context"
	"errors"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

const (
	pageSize = 1000
	// maxRecords bounds the work that a wrong count could cause.
	maxRecords = 100_000
)

// listScope names every supported field of one scope. It reads no script and writes
// nothing. A table that cannot be listed becomes a problem beside the others.
func (h *hub) listScope(ctx context.Context, m *member, q p.ScopeListParams) (any, error) {
	browsers, err := h.providers(m, q.Origin, "")
	if err != nil {
		return nil, err
	}
	scope, from, err := readFrom(browsers, func(b *browser.Provider) (p.ProviderScopeResult, error) {
		reading, cancel := context.WithTimeout(ctx, h.wait.read)
		defer cancel()
		return b.Scope(reading, q.Scope)
	})
	if err != nil {
		return nil, err
	}
	if scope.Access == "missing" {
		return nil, domain.ScopeNotFound
	}
	if scope.Access != "present" {
		return nil, &unavailable{scope.Access}
	}
	r := p.ScopeListResult{Scope: *scope.Scope, Fields: []p.ScopeField{}, Skipped: []p.TableCount{}, Problems: []p.ScopeProblem{}}
	for _, t := range scope.Tables {
		fields := domain.Fields(t.Table)
		if fields == nil {
			r.Skipped = append(r.Skipped, t)
			continue
		}
		records, err := h.listTable(ctx, from, t, scope.Scope.ID)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err != nil {
			r.Problems = append(r.Problems, listProblem(t.Table, err))
		}
		for _, record := range records {
			for _, field := range fields {
				r.Fields = append(r.Fields, p.ScopeField{Table: t.Table, RecordID: record.ID, Field: field, Name: record.Name})
			}
		}
	}
	return r, nil
}

// listTable also returns the records it found before an error.
func (h *hub) listTable(ctx context.Context, from *browser.Provider, t p.TableCount, scopeID string) (records []p.RecordName, err error) {
	if t.Count > maxRecords {
		return nil, domain.TooLarge
	}
	seen := map[string]bool{}
	for offset := uint32(0); offset < t.Count; offset += pageSize {
		reading, cancel := context.WithTimeout(ctx, h.wait.read)
		page, err := from.List(reading, t.Table, scopeID, offset, pageSize)
		cancel()
		if err != nil {
			return records, err
		}
		if page.Access != "present" {
			return records, &unavailable{page.Access}
		}
		for _, record := range page.Records {
			// A record moves to another page when an earlier one is deleted or added.
			if !seen[record.ID] {
				seen[record.ID] = true
				records = append(records, record)
			}
		}
	}
	if len(records) < int(t.Count) {
		return records, &unavailable{"hidden"}
	}
	return records, nil
}

func listProblem(table string, err error) p.ScopeProblem {
	r := p.ScopeProblem{Table: table, Outcome: "internal_error"}
	var outcome domain.Outcome
	var field *unavailable
	switch {
	case errors.As(err, &field):
		r.Outcome, r.Access = string(domain.FieldUnavailable), &field.access
	case errors.As(err, &outcome):
		r.Outcome = string(outcome)
	}
	return r
}
