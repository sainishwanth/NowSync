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
	type key struct{ table, id string }
	entries, records := map[string]bool{}, map[key]bool{}
	count := uint32(0)
	for offset := uint32(0); offset == 0 || offset < count; offset += pageSize {
		reading, cancel := context.WithTimeout(ctx, h.wait.read)
		page, err := from.Updates(reading, r.UpdateSet.ID, offset, pageSize)
		cancel()
		if err != nil {
			return nil, err
		}
		if page.Access != "present" {
			return nil, &unavailable{page.Access}
		}
		if count = page.Count; count > maxRecords {
			return nil, domain.TooLarge
		}
		for _, e := range page.Entries {
			// An entry moves to another page when an earlier one is deleted or added.
			if entries[e.ID] {
				continue
			}
			entries[e.ID] = true
			if e.Table == nil {
				r.Unnamed++
				continue
			}
			if k := (key{*e.Table, *e.RecordID}); !records[k] {
				records[k] = true
				r.Records = append(r.Records, p.UpdateRecord{Table: k.table, RecordID: k.id, Name: e.Name})
			}
		}
	}
	// The instance counts every entry but shows only those that the user may read.
	if seen := uint32(len(entries)); seen < count {
		r.Hidden = count - seen
	}
	return r, nil
}
