package service

import (
	"context"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

// reportUpdates lists the records in the current update set of the signed-in user.
// It only reads. A page that fails fails the report, so a partial one is never shown.
func (h *hub) reportUpdates(ctx context.Context, m *member, origin string) (any, error) {
	browsers, err := h.providers(m, origin, "")
	if err != nil {
		return nil, err
	}
	// The user may have chosen another update set since the browser registered.
	_, from, err := readFrom(browsers, func(b *browser.Provider) (domain.Identity, error) {
		reading, cancel := context.WithTimeout(ctx, h.wait.identity)
		defer cancel()
		return b.Describe(reading)
	})
	if err != nil {
		return nil, err
	}
	now := from.Instance()
	if now.UpdateSet == nil {
		return nil, domain.SetUnknown
	}
	r := p.ReportUpdatesResult{Origin: now.Origin, User: now.User, UpdateSet: *now.UpdateSet, Records: []p.UpdateRecord{}}
	read := func(offset uint32) (p.ProviderUpdatesResult, error) {
		reading, cancel := context.WithTimeout(ctx, h.wait.read)
		defer cancel()
		page, err := from.Updates(reading, r.UpdateSet.ID, offset, pageSize)
		if err == nil && page.Access != "present" {
			err = &unavailable{page.Access}
		}
		if err == nil && page.Count > maxRecords {
			err = domain.TooLarge
		}
		return page, err
	}
	first, err := read(0)
	if err != nil {
		return nil, err
	}
	first, entries, err := wholeList(first, read,
		func(page p.ProviderUpdatesResult) (uint32, []p.UpdateEntry) { return page.Count, page.Entries }, func(e p.UpdateEntry) string { return e.ID })
	if err != nil {
		return nil, err
	}
	type key struct{ table, id string }
	records := map[key]bool{}
	for _, e := range entries {
		if e.Table == nil {
			r.Unnamed++
			continue
		}
		if k := (key{*e.Table, *e.RecordID}); !records[k] {
			records[k] = true
			r.Records = append(r.Records, p.UpdateRecord{Table: k.table, RecordID: k.id, Name: e.Name})
		}
	}
	// The instance counts every entry but shows only those that the user may read.
	r.Hidden = first.Count - uint32(len(entries))
	return r, nil
}
