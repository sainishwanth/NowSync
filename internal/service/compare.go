package service

import (
	"context"
	"slices"
	"unicode/utf8"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// compare puts a file beside a saved version or beside the same record on a named
// instance. It only reads, and it does not count as the review that
// conflict.resolve asks for.
func (h *hub) compare(ctx context.Context, m *member, q p.FieldCompareParams) (any, error) {
	if (q.HistoryID == nil) == (q.Origin == nil) {
		return nil, errParams
	}
	f, err := h.files.Resolve(q.Path)
	if err != nil {
		return nil, err
	}
	local, state, err := h.files.Local(f)
	if err != nil {
		return nil, err
	}
	if state == workspace.Missing || !utf8.Valid(local.Bytes()) {
		return nil, domain.FileUnavailable
	}
	r := p.FieldCompareResult{Handle: handle(f), Path: workspace.File(f), Origin: f.Target.QueueKey().Origin, Revision: f.Revision, Local: string(local.Bytes())}
	if q.HistoryID != nil {
		err = h.besideHistory(&r, f, *q.HistoryID)
	} else {
		err = h.besideOrigin(ctx, m, &r, f, *q.Origin)
	}
	if err != nil {
		return nil, err
	}
	return r, nil
}

func (h *hub) besideHistory(r *p.FieldCompareResult, f store.Projection, key string) error {
	entries, err := h.store.History(f.ID)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(entries, func(v store.History) bool { return historyEntry(v).ID == key })
	if i < 0 {
		return domain.Outcome("history_not_found")
	}
	entry := historyEntry(entries[i])
	r.Other, err = h.store.HistoryText(f.ID, entries[i].ID)
	r.OtherOrigin, r.OtherRevision, r.History = r.Origin, entry.Revision, &entry
	return err
}

// besideOrigin asks for the same sys_id only. A record that has the same name but
// another sys_id is a different record.
func (h *hub) besideOrigin(ctx context.Context, m *member, r *p.FieldCompareResult, f store.Projection, origin string) error {
	record := f.Target.QueueKey()
	t, err := domain.NewTarget(origin, record.Table, record.SysID, f.Target.Field())
	if err != nil {
		return errParams
	}
	// Accounts have other ids on other instances, so only the file's own instance
	// can be held to the account that the file was opened with.
	principal := ""
	if origin == record.Origin {
		principal = f.Principal
	}
	from, err := h.providers(m, origin, principal)
	if err != nil {
		return err
	}
	remote, _, err := h.fetchFrom(ctx, from, t)
	if err != nil {
		return err
	}
	r.Other, r.OtherOrigin, r.OtherRevision = string(remote.Value.Bytes()), origin, remote.Revision
	return nil
}
