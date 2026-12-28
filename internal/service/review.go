package service

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

const (
	// maxReview bounds the work of one review. The answer also has to fit into one message.
	maxReview = 10_000
	// All names of one request travel in one address, so their length counts as well.
	maxNames, maxNameBytes = 50, 4000
	// maxChecked bounds the names that one review looks for in other update sets,
	// and maxMatches the entries that each request for them returns.
	maxChecked, maxMatches = 1000, 200
	// noteRoom is kept free for the notes on the overlaps, so that they never displace the list.
	noteRoom = 2048
)

var (
	// recordName is how the platform names the entry of one record.
	recordName = regexp.MustCompile(`^([a-z][a-z0-9_]{0,79})_([a-f0-9]{32})$`)
	// queryName is QueryName of the contract: nothing in it can change a query.
	queryName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}$`)
)

// noSet is the ID of no record. It is only for asking whether the user may read entries at all.
const noSet = "00000000000000000000000000000000"

// reviewList lists every entry of one update set, with what a person should look at
// before handing it over. It only reads. A page that fails fails the review, but a
// failed look into other update sets does not. size tells how long the answer is.
func (h *hub) reviewList(ctx context.Context, m *member, q p.ReviewListParams, size func(p.ReviewListResult) int) (any, error) {
	browsers, err := h.providers(m, q.Origin, "")
	if err != nil {
		return nil, err
	}
	// The user may have chosen another update set since the browser registered. The first
	// page is part of the choice of a browser, because an older one cannot read it.
	var now p.Instance
	var chosen *p.UpdateSet
	page, from, err := readFrom(browsers, func(b *browser.Provider) (p.ProviderReviewPageResult, error) {
		asking, cancel := context.WithTimeout(ctx, h.wait.identity)
		defer cancel()
		if _, err := b.Describe(asking); err != nil {
			return p.ProviderReviewPageResult{}, err
		}
		now = b.Instance()
		if q.UpdateSetID != nil {
			return h.reviewPage(ctx, b, *q.UpdateSetID, 0)
		}
		// Once a browser has named the current set, the review stays with it. The next
		// browser may read another one from its session.
		if chosen == nil {
			chosen = now.UpdateSet
		}
		if chosen == nil {
			return p.ProviderReviewPageResult{}, h.whyNoSet(ctx, b)
		}
		return h.reviewPage(ctx, b, chosen.ID, 0)
	})
	if err != nil {
		return nil, err
	}
	page, rows, err := h.reviewRows(ctx, from, page)
	if err != nil {
		return nil, err
	}
	r := p.ReviewListResult{Origin: now.Origin, User: now.User, Entries: []p.ReviewEntry{}}
	if chosen == nil {
		chosen = now.UpdateSet
	}
	switch {
	case page.UpdateSet != nil:
		r.UpdateSet = *page.UpdateSet
	case chosen != nil && chosen.ID == page.UpdateSetID:
		r.UpdateSet = p.ReviewSet{ID: chosen.ID, Name: &chosen.Name, State: &chosen.State, IsDefault: chosen.IsDefault}
	default:
		return nil, domain.SetUnknown
	}
	for _, row := range rows {
		r.Entries = append(r.Entries, reviewEntry(row))
	}
	// The instance counts every entry but shows only those that the user may read.
	r.Hidden = page.Count - uint32(len(rows))
	slices.SortFunc(r.Entries, func(a, b p.ReviewEntry) int {
		return cmp.Or(byText(a.Type, b.Type), byText(a.TargetName, b.TargetName), byText(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	r.Attention = attention(r)
	r.Overlaps = p.ReviewOverlaps{Found: []p.ReviewOverlap{}, Notes: []string{}}
	if size(r) > p.MaxFrame-noteRoom {
		return nil, domain.TooLarge
	}
	r.Overlaps = h.overlaps(ctx, from, r)
	fitOverlaps(&r, size)
	return r, ctx.Err()
}

// whyNoSet tells a user who may not read update sets from one without a current set.
// The browser cannot name the set to either of them. Any other problem is passed on:
// it says nothing about the set, and another browser may do better.
func (h *hub) whyNoSet(ctx context.Context, b *browser.Provider) error {
	if _, err := h.reviewPage(ctx, b, noSet, 0); err != nil {
		return err
	}
	return domain.SetUnknown
}

// reviewRows reads the pages after the first one, as wholeList does.
func (h *hub) reviewRows(ctx context.Context, from *browser.Provider, first p.ProviderReviewPageResult) (p.ProviderReviewPageResult, []p.ReviewRow, error) {
	return wholeList(first, func(offset uint32) (p.ProviderReviewPageResult, error) {
		return h.reviewPage(ctx, from, first.UpdateSetID, offset)
	}, func(page p.ProviderReviewPageResult) (uint32, []p.ReviewRow) { return page.Count, page.Entries }, func(row p.ReviewRow) string { return row.ID })
}

// wholeList reads the pages after the first one. Entries can come and go meanwhile, so
// that a page repeats or skips some. When that shows, the list is read once more from
// the start. It returns the first page of the reading that the entries are from.
func wholeList[P, E any](first P, read func(offset uint32) (P, error), look func(P) (count uint32, entries []E), id func(E) string) (P, []E, error) {
	for again := false; ; again = true {
		if again {
			var err error
			if first, err = read(0); err != nil {
				return first, nil, err
			}
		}
		entries, err := scanList(first, read, look, id)
		if err != domain.ListChanged || again {
			return first, entries, err
		}
	}
}

// scanList fails with ListChanged when the pages do not fit together. It cannot see
// every change: one entry less and one more can leave the count and the order alone.
func scanList[P, E any](page P, read func(offset uint32) (P, error), look func(P) (count uint32, entries []E), id func(E) string) ([]E, error) {
	var all []E
	total, _ := look(page)
	last := ""
	for offset := uint32(0); ; {
		count, entries := look(page)
		if count != total || len(entries) > int(total-offset) {
			return nil, domain.ListChanged
		}
		for _, entry := range entries {
			// The entries are in order of the ID, so none can come twice.
			if id(entry) <= last {
				return nil, domain.ListChanged
			}
			last = id(entry)
			all = append(all, entry)
		}
		if offset += pageSize; offset >= total {
			return all, nil
		}
		var err error
		if page, err = read(offset); err != nil {
			return nil, err
		}
	}
}

// fitOverlaps leaves out matches until the answer fits into one message. The list stays whole.
func fitOverlaps(r *p.ReviewListResult, size func(p.ReviewListResult) int) {
	if size(*r) <= p.MaxFrame {
		return
	}
	o := &r.Overlaps
	all, notes := o.Found, o.Notes
	leave := func(n int) {
		text := "1 possible overlap was left out, because the answer would be too large."
		if n > 1 {
			text = fmt.Sprintf("%d possible overlaps were left out, because the answer would be too large.", n)
		}
		o.Found, o.Notes, o.Complete = all[:len(all)-n], append(slices.Clone(notes), text), false
	}
	leave(len(all))
	room := p.MaxFrame - size(*r)
	kept := 0
	for ; kept < len(all); kept++ {
		wire, err := json.Marshal(all[kept])
		if room -= len(wire) + 1; err != nil || room < 0 {
			break
		}
	}
	leave(len(all) - kept)
}

func (h *hub) reviewPage(ctx context.Context, from *browser.Provider, set string, offset uint32) (p.ProviderReviewPageResult, error) {
	reading, cancel := context.WithTimeout(ctx, h.wait.read)
	defer cancel()
	page, err := from.ReviewPage(reading, set, offset, pageSize, nil)
	if err == nil && page.Access != "present" {
		err = &unavailable{page.Access}
	}
	if err == nil && page.Count > maxReview {
		err = domain.TooLarge
	}
	return page, err
}

// byText puts empty texts after the others, and those that are not shown last.
func byText(a, b *p.Text) int {
	rank := func(s *p.Text) int {
		if s == nil {
			return 2
		}
		if *s == "" {
			return 1
		}
		return 0
	}
	return cmp.Or(cmp.Compare(rank(a), rank(b)), cmp.Compare(shown(a), shown(b)))
}

// shown is empty for a text that the instance did not show.
func shown(s *p.Text) string {
	if s == nil {
		return ""
	}
	return *s
}

func reviewEntry(row p.ReviewRow) p.ReviewEntry {
	e := p.ReviewEntry{ID: row.ID, Name: row.Name, Type: row.Type, TargetName: row.TargetName, Action: row.Action, Scope: row.Scope,
		ReplaceOnUpgrade: row.ReplaceOnUpgrade, UpdatedBy: row.UpdatedBy, UpdatedOn: row.UpdatedOn, Fields: []string{}}
	// The table column of an entry is empty for a record, so only its name tells the table.
	if named := recordName.FindStringSubmatch(shown(row.Name)); named != nil {
		e.Table, e.RecordID = &named[1], &named[2]
		if !deletes(e) {
			e.Fields = append(e.Fields, domain.Fields(named[1])...)
		}
	}
	return e
}

func deletes(e p.ReviewEntry) bool { return shown(e.Action) == "DELETE" }

// attention names what a person should look at. It knows only the list, not the
// records, so it never says that a set is safe. No text of the instance gets in here.
func attention(r p.ReviewListResult) []p.ReviewPoint {
	points := []p.ReviewPoint{}
	add := func(kind p.ReviewPointKind, text string) {
		points = append(points, p.ReviewPoint{Kind: kind, Text: text})
	}
	set := r.UpdateSet
	// Only the flag tells that a set is a Default set. Somebody can give this name to any set.
	named := strings.EqualFold(strings.TrimSpace(shown(set.Name)), "Default")
	var unclear []string
	switch {
	case set.IsDefault != nil && *set.IsDefault:
		add("default_set", "This is a Default update set. It collects changes that were made while no other set was chosen.")
	case named && set.IsDefault != nil:
		add("default_name", "The update set is named Default, but the instance says that it is not a Default set. Check that it is the right one.")
	case named:
		add("default_name", "The update set is named Default, and the instance does not show whether it is a Default set. Check it in ServiceNow.")
	case set.IsDefault == nil:
		unclear = append(unclear, "whether it is a Default set")
	}
	if shown(set.State) == "" {
		unclear = append(unclear, "its state")
	} else if *set.State != "in progress" {
		add("set_not_in_progress", "The update set is not in progress.")
	}
	if set.Scope == nil {
		unclear = append(unclear, "its application")
	}
	if len(unclear) > 0 {
		add("set_unclear", "The instance does not show this about the update set, so it was not checked: "+strings.Join(unclear, ", ")+".")
	}
	var deleted, foreign, unnamed, unshown int
	for _, e := range r.Entries {
		if deletes(e) {
			deleted++
		}
		if e.Scope != nil && set.Scope != nil && e.Scope.ID != set.Scope.ID {
			foreign++
		}
		// An empty name is shown and names no record. One that is not shown may name one.
		if e.Name != nil && e.Table == nil {
			unnamed++
		}
		if e.Name == nil || shown(e.Action) == "" || e.Scope == nil {
			unshown++
		}
	}
	count := func(kind p.ReviewPointKind, n int, one, many string) {
		if n == 1 {
			add(kind, "1 entry "+one)
		} else if n > 1 {
			add(kind, fmt.Sprintf("%d entries %s", n, many))
		}
	}
	count("deletes", deleted, "has the action DELETE.", "have the action DELETE.")
	count("other_scope", foreign, "belongs to another application than the update set.", "belong to another application than the update set.")
	count("hidden", int(r.Hidden), "is hidden from you, so this review does not cover it.", "are hidden from you, so this review does not cover them.")
	count("no_single_record", unnamed, "names no single record, such as a dictionary entry or a form layout.", "name no single record, such as dictionary entries or form layouts.")
	count("fields_not_shown", unshown, "does not show its name, action or application, so the checks can miss something.", "do not show their name, action or application, so the checks can miss something.")
	return points
}

// overlaps looks for the names of the entries in other update sets in progress. The
// same name is only a candidate for a conflict. Every limit and failure becomes a note.
func (h *hub) overlaps(ctx context.Context, from *browser.Provider, r p.ReviewListResult) p.ReviewOverlaps {
	o := p.ReviewOverlaps{Found: []p.ReviewOverlap{}, Notes: []string{}}
	note := func(n int, one, many string) {
		if n == 1 {
			o.Notes = append(o.Notes, "1 "+one)
		} else if n > 1 {
			o.Notes = append(o.Notes, fmt.Sprintf("%d %s", n, many))
		}
	}
	note(int(r.Hidden), "entry is hidden from you, so its name was not checked.", "entries are hidden from you, so their names were not checked.")
	var names []string
	known := map[string]bool{}
	odd := 0
	for _, e := range r.Entries {
		name := shown(e.Name)
		if name != "" && known[name] {
			continue
		}
		known[name] = true
		if queryName.MatchString(name) {
			names = append(names, name)
		} else {
			odd++
		}
	}
	note(odd, "name was not checked, because it is not shown or has a form that NowSync does not put into a query.",
		"names were not checked, because they are not shown or have a form that NowSync does not put into a query.")
	total := len(names)
	names = names[:min(total, maxChecked)]
	if left := total - len(names); left > 0 {
		o.Notes = append(o.Notes, fmt.Sprintf("NowSync checks at most %d names, so it left out %d.", maxChecked, left))
	}

	ctx, cancel := context.WithTimeout(ctx, h.wait.overlaps)
	defer cancel()
	unseen, surplus := 0, 0
	seen := map[string]bool{}
	for len(names) > 0 {
		batch := firstNames(names)
		page, err := h.overlapPage(ctx, from, r.UpdateSet.ID, batch)
		if err != nil {
			outcome := listProblem("", err).Outcome
			o.Outcome = &outcome
			o.Notes = append(o.Notes, fmt.Sprintf("The check stopped early, because %s. Names not checked for this reason: %d.", stopped(outcome), len(names)))
			break
		}
		names = names[len(batch):]
		o.Checked += uint32(len(batch))
		// The instance ignores the case of a name. A row with another case is no match, but it took a place in the answer.
		// Nobody looked at the names of the rows that are not shown, so those are only possible matches.
		returned := min(int(page.Count), maxMatches)
		unseen += returned - inOtherCase(page) - len(page.Entries)
		surplus += int(page.Count) - returned
		for _, e := range page.Entries {
			if !seen[e.ID] {
				seen[e.ID] = true
				o.Found = append(o.Found, p.ReviewOverlap{ID: e.ID, Name: *e.Name, UpdateSet: *e.UpdateSet, UpdatedBy: e.UpdatedBy, UpdatedOn: e.UpdatedOn})
			}
		}
	}
	note(unseen, "more possible match exists that the instance does not show to you.", "more possible matches exist that the instance does not show to you.")
	note(surplus, "more candidate was not looked at, because there are too many.", "more candidates were not looked at, because there are too many.")
	slices.SortFunc(o.Found, func(a, b p.ReviewOverlap) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	o.NotChecked = r.Hidden + uint32(odd+total-int(o.Checked))
	o.Complete = len(o.Notes) == 0
	return o
}

// overlapPage asks for the entries with these names in other sets. The browser counts them
// before it reads them. More rows than counted mean that they changed in between, so it
// asks once more and then fails with ListChanged.
func (h *hub) overlapPage(ctx context.Context, from *browser.Provider, set string, names []string) (p.ProviderReviewPageResult, error) {
	for again := false; ; again = true {
		reading, done := context.WithTimeout(ctx, h.wait.read)
		page, err := from.ReviewPage(reading, set, 0, maxMatches, names)
		done()
		if err == nil && page.Access != "present" {
			err = &unavailable{page.Access}
		}
		if err != nil || inOtherCase(page)+len(page.Entries) <= int(page.Count) {
			return page, err
		}
		if again {
			return page, domain.ListChanged
		}
	}
}

func inOtherCase(page p.ProviderReviewPageResult) int {
	if page.OtherCase == nil {
		return 0
	}
	return int(*page.OtherCase)
}

// firstNames takes as many names as fit into one request, at least one.
func firstNames(names []string) []string {
	length := 0
	for i, name := range names {
		if length += len(name) + 1; i == maxNames || i > 0 && length > maxNameBytes {
			return names[:i]
		}
	}
	return names
}

func stopped(outcome string) string {
	switch domain.Outcome(outcome) {
	case domain.Timeout:
		return "it took too long"
	case domain.IdentityChanged:
		return "the signed-in user changed"
	case domain.FieldUnavailable:
		return "the instance refused it"
	case domain.NotSignedIn, domain.TabUnavailable, domain.ProviderDisconnected:
		return "the browser lost its signed-in page"
	case domain.ListChanged:
		return "entries were added or removed meanwhile"
	}
	return "the instance or the browser gave no usable answer"
}
