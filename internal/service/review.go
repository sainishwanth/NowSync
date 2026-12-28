package service

import (
	"cmp"
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

const (
	// maxReview keeps the answer within one message.
	maxReview = 10_000
	// All names of one request travel in one address, so their length counts as well.
	maxNames, maxNameBytes = 50, 4000
	// maxChecked bounds the names that one review looks for in other update sets,
	// and maxMatches the entries that each request for them returns.
	maxChecked, maxMatches = 1000, 200
)

var (
	// recordName is how the platform names the entry of one record.
	recordName = regexp.MustCompile(`^([a-z][a-z0-9_]{0,79})_([a-f0-9]{32})$`)
	// queryName is QueryName of the contract: nothing in it can change a query.
	queryName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}$`)
)

// reviewList lists every entry of one update set, with what a person should look at
// before handing it over. It only reads. A page that fails fails the review, but a
// failed look into other update sets does not.
func (h *hub) reviewList(ctx context.Context, m *member, q p.ReviewListParams) (any, error) {
	browsers, err := h.providers(m, q.Origin, "")
	if err != nil {
		return nil, err
	}
	// The user may have chosen another update set since the browser registered. The first
	// page is part of the choice of a browser, because an older one cannot read it.
	var now p.Instance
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
		if now.UpdateSet == nil {
			return p.ProviderReviewPageResult{}, domain.SetUnknown
		}
		return h.reviewPage(ctx, b, now.UpdateSet.ID, 0)
	})
	if err != nil {
		return nil, err
	}
	r := p.ReviewListResult{Origin: now.Origin, User: now.User, Entries: []p.ReviewEntry{}}
	switch current := now.UpdateSet; {
	case page.UpdateSet != nil:
		r.UpdateSet = *page.UpdateSet
	case current != nil && current.ID == page.UpdateSetID:
		r.UpdateSet = p.ReviewSet{ID: current.ID, Name: &current.Name, State: &current.State, IsDefault: current.IsDefault}
	default:
		return nil, domain.SetUnknown
	}
	seen := map[string]bool{}
	for offset := uint32(0); ; {
		for _, e := range page.Entries {
			// An entry moves to another page when an earlier one is deleted or added.
			if !seen[e.ID] {
				seen[e.ID] = true
				r.Entries = append(r.Entries, reviewEntry(e))
			}
		}
		if offset += pageSize; offset >= page.Count {
			break
		}
		if page, err = h.reviewPage(ctx, from, r.UpdateSet.ID, offset); err != nil {
			return nil, err
		}
	}
	// The instance counts every entry but shows only those that the user may read.
	if visible := uint32(len(seen)); visible < page.Count {
		r.Hidden = page.Count - visible
	}
	slices.SortFunc(r.Entries, func(a, b p.ReviewEntry) int {
		return cmp.Or(byText(a.Type, b.Type), byText(a.TargetName, b.TargetName), byText(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	r.Attention = attention(r)
	r.Overlaps = h.overlaps(ctx, from, r)
	return r, ctx.Err()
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
	isDefault := strings.EqualFold(strings.TrimSpace(shown(set.Name)), "Default") || set.IsDefault != nil && *set.IsDefault
	var unclear []string
	if isDefault {
		add("default_set", "This is a Default update set. It collects changes that were made while no other set was chosen.")
	} else if set.IsDefault == nil {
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
		if shown(e.Name) != "" && e.Table == nil {
			unnamed++
		}
		if shown(e.Name) == "" || shown(e.Action) == "" || e.Scope == nil {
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
		reading, done := context.WithTimeout(ctx, h.wait.read)
		page, err := from.ReviewPage(reading, r.UpdateSet.ID, 0, maxMatches, batch)
		done()
		if err == nil && page.Access != "present" {
			err = &unavailable{page.Access}
		}
		if err != nil {
			outcome := listProblem("", err).Outcome
			o.Outcome = &outcome
			o.Notes = append(o.Notes, fmt.Sprintf("The check stopped early, because %s. Names not checked for this reason: %d.", stopped(outcome), len(names)))
			break
		}
		names = names[len(batch):]
		o.Checked += uint32(len(batch))
		returned := min(int(page.Count), maxMatches)
		unseen += max(0, returned-len(page.Entries))
		surplus += int(page.Count) - returned
		for _, e := range page.Entries {
			if !seen[e.ID] {
				seen[e.ID] = true
				o.Found = append(o.Found, p.ReviewOverlap{ID: e.ID, Name: *e.Name, UpdateSet: *e.UpdateSet, UpdatedBy: e.UpdatedBy, UpdatedOn: e.UpdatedOn})
			}
		}
	}
	note(unseen, "more match exists that the instance does not show to you.", "more matches exist that the instance does not show to you.")
	note(surplus, "match was left out, because there are too many.", "matches were left out, because there are too many.")
	slices.SortFunc(o.Found, func(a, b p.ReviewOverlap) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	o.NotChecked = uint32(odd + total - int(o.Checked))
	o.Complete = len(o.Notes) == 0
	return o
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
	}
	return "the instance or the browser gave no usable answer"
}
