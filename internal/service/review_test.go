package service

import (
	"encoding/json/v2"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const reviewAcme = `{"origin":"` + origin + `"}`

// reviewed is a fictional instance with one update set and entries in other sets.
type reviewed struct {
	mu       sync.Mutex
	set      string // the updateSet member, empty when the instance does not show it
	entries  []string
	hidden   int               // entries that are counted but not shown
	others   map[string]string // name to an entry of another set
	unseen   int               // matches per request that are counted but not shown
	surplus  int               // matches beyond the limit of a request
	fail     map[int]string    // number of the overlap request to its outcome, or "silent"
	failPage int               // offset of the page of the list that fails
	asked    [][]string
}

const reviewSet = `{"id":"` + setA + `","name":"Greeting work","state":"in progress","isDefault":false,"scope":{"id":"global","name":"Global"}}`

func (s *reviewed) answer(params string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var q p.ProviderReviewPageParams
	if json.Unmarshal([]byte(params), &q) != nil {
		return refuse("invalid_params")("")
	}
	reply := func(count int, set string, list []string) string {
		if set != "" {
			set = `"updateSet":` + set + `,`
		}
		return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":%d,"access":"present","count":%d,%s"entries":[%s]}`,
			q.Origin, userA, q.UpdateSetID, q.Offset, count, set, strings.Join(list, ","))
	}
	if q.Names != nil {
		s.asked = append(s.asked, *q.Names)
		if outcome := s.fail[len(s.asked)]; outcome == "silent" {
			return ""
		} else if outcome != "" {
			return refuse(outcome)("")
		}
		var list []string
		for _, name := range *q.Names {
			if s.others[name] != "" {
				list = append(list, s.others[name])
			}
		}
		return reply(len(list)+s.unseen+s.surplus, "", list)
	}
	if s.failPage > 0 && int(q.Offset) == s.failPage {
		return refuse("timeout")("")
	}
	set := s.set
	if q.Offset > 0 {
		set = ""
	}
	from, to := min(int(q.Offset), len(s.entries)), min(int(q.Offset+q.Limit), len(s.entries))
	return reply(len(s.entries)+s.hidden, set, s.entries[from:to])
}

func reviewParties(t *testing.T, kind string, s *reviewed) (h *hub, b, c *party) {
	t.Helper()
	h = hubFor(t)
	b = connect(t, h, "browser", "provider.register", "provider.read", "provider.identity", "provider.reviewPage")
	b.seen = make(chan string, 4096)
	b.on("provider.identity", result(inSet(userA, setA)))
	b.on("provider.reviewPage", s.answer)
	if _, ok := b.ask("provider.register", instance(userA)).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return h, b, connect(t, h, kind, "review.list")
}

func (c *party) reviewList(params string) p.ReviewListResult {
	c.t.Helper()
	reply := c.ask("review.list", params)
	r, ok := reply.(*p.ReviewListReply)
	if !ok {
		c.t.Fatalf("review.list: %+v", reply)
	}
	return r.Result
}

func id32(n int) string { return fmt.Sprintf("%032x", n) }

// entry is one that raises no point. More members replace those before them.
func entry(n int, name string, more ...string) string {
	members := map[string]any{"id": id32(n), "name": name, "type": "Script Include", "targetName": "Greeting", "action": "INSERT_OR_UPDATE",
		"scope": map[string]string{"id": "global", "name": "Global"}, "replaceOnUpgrade": false, "updatedBy": "dev.example", "updatedOn": "2026-01-02 03:04:05"}
	for i := 0; i < len(more); i += 2 {
		if delete(members, more[i]); more[i+1] != "" {
			members[more[i]] = more[i+1]
		}
	}
	b, err := json.Marshal(members)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func include(n int) string { return "sys_script_include_" + id32(n) }

func overlapping(n int, name string) string {
	return `{"id":"` + id32(n) + `","name":"` + name + `","updatedBy":"other.example","updatedOn":"2026-01-03 03:04:05","updateSet":{"id":"` + id32(0xbeef) + `","name":"Other work","state":"in progress","scope":{"id":"global","name":"Global"}}}`
}

func kinds(r p.ReviewListResult) []string {
	list := []string{}
	for _, point := range r.Attention {
		list = append(list, point.Kind)
	}
	return list
}

func TestReviewListsEveryEntry(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		s := &reviewed{set: reviewSet, entries: []string{entry(3, include(9)), entry(1, include(9), "targetName", "Another"), entry(2, "sys_script_"+id32(8), "type", "Business Rule")}}
		h, b, c := reviewParties(t, kind, s)
		r := c.reviewList(reviewAcme)
		if r.Origin != origin || r.User.ID != userA || r.UpdateSet.ID != setA || *r.UpdateSet.Name != "Greeting work" || *r.UpdateSet.IsDefault || *r.UpdateSet.Scope.Name != "Global" || r.Hidden != 0 {
			t.Fatalf("%s: %+v", kind, r)
		}
		// Two entries of one record stay two. They are in order of type and target.
		var ids []string
		for _, e := range r.Entries {
			ids = append(ids, e.ID)
		}
		if !slices.Equal(ids, []string{id32(2), id32(1), id32(3)}) {
			t.Fatal(kind, ids)
		}
		e := r.Entries[2]
		if *e.Name != include(9) || *e.Type != "Script Include" || *e.TargetName != "Greeting" || *e.Action != "INSERT_OR_UPDATE" || *e.Table != "sys_script_include" || *e.RecordID != id32(9) ||
			*e.UpdatedBy != "dev.example" || *e.UpdatedOn != "2026-01-02 03:04:05" || *e.ReplaceOnUpgrade || !slices.Equal(e.Fields, []string{"script"}) {
			t.Fatalf("%s: %+v", kind, e)
		}
		if len(r.Attention) != 0 || len(r.Overlaps.Found) != 0 || !r.Overlaps.Complete || r.Overlaps.Checked != 2 || len(r.Overlaps.Notes) != 0 {
			t.Fatalf("%s: %+v %+v", kind, r.Attention, r.Overlaps)
		}
		if files, _ := os.ReadDir(h.options.Workspace); len(files) != 0 {
			t.Fatal("wrote a file")
		}
		if jobs, err := h.store.Jobs(); err != nil || len(jobs) != 0 {
			t.Fatal("staged a push", err)
		}
		b.refused("review.list", reviewAcme, "unsupported")
	}
}

func TestReviewOrder(t *testing.T) {
	s := &reviewed{set: reviewSet, entries: []string{entry(1, include(1), "type", ""), strings.Replace(entry(2, include(2)), `"Script Include"`, `""`, 1),
		entry(3, include(3), "type", "", "targetName", "Another"), entry(4, include(4), "type", "Z")}}
	_, _, c := reviewParties(t, "cli", s)
	var ids []string
	for _, e := range c.reviewList(reviewAcme).Entries {
		ids = append(ids, e.ID)
	}
	// An empty type is not a type that is not shown.
	if !slices.Equal(ids, []string{id32(4), id32(2), id32(3), id32(1)}) {
		t.Fatal(ids)
	}
}

func TestReviewOfANamedSet(t *testing.T) {
	const setB = "55555555555555555555555555555555"
	s := &reviewed{set: strings.Replace(reviewSet, setA, setB, 1), entries: []string{entry(1, include(9))}}
	_, b, c := reviewParties(t, "cli", s)
	// It works without a current set as well.
	b.on("provider.identity", result(instance(userA)))
	named := `{"origin":"` + origin + `","updateSetId":"` + setB + `"}`
	if r := c.reviewList(named); r.UpdateSet.ID != setB || len(r.Entries) != 1 {
		t.Fatalf("%+v", r)
	}
	c.refused("review.list", reviewAcme, "set_unknown")
	// The instance answers the same for a wrong ID and for a set that it hides.
	s.set, s.entries = "", nil
	c.refused("review.list", named, "set_unknown")
}

// The current set was read with the session, so a set that cannot be read again still has its name.
func TestReviewKeepsWhatTheSessionKnows(t *testing.T) {
	_, _, c := reviewParties(t, "cli", &reviewed{entries: []string{entry(1, include(9))}})
	r := c.reviewList(reviewAcme)
	if *r.UpdateSet.Name != "Greeting work" || *r.UpdateSet.State != "in progress" || !slices.Equal(kinds(r), []string{"set_unclear"}) {
		t.Fatalf("%+v %+v", r.UpdateSet, r.Attention)
	}
}

func TestReviewPages(t *testing.T) {
	s := &reviewed{set: reviewSet, hidden: 7}
	for i := range 2500 {
		s.entries = append(s.entries, entry(i+1, include(i+1)))
	}
	_, _, c := reviewParties(t, "cli", s)
	r := c.reviewList(reviewAcme)
	if len(r.Entries) != 2500 || r.Hidden != 7 || !slices.Equal(kinds(r), []string{"hidden"}) {
		t.Fatal(len(r.Entries), r.Hidden, kinds(r))
	}
	// At most 50 names per request and 1000 in all.
	if r.Overlaps.Checked != 1000 || r.Overlaps.NotChecked != 1500 || r.Overlaps.Complete || len(r.Overlaps.Notes) != 1 || !strings.Contains(r.Overlaps.Notes[0], "at most 1000 names") {
		t.Fatalf("%+v", r.Overlaps)
	}
	if len(s.asked) != 20 || slices.ContainsFunc(s.asked, func(names []string) bool { return len(names) > 50 }) {
		t.Fatal(len(s.asked))
	}
	// A later page that fails must not leave a partial review.
	s.failPage = 2000
	c.refused("review.list", reviewAcme, "timeout")
}

func TestReviewPoints(t *testing.T) {
	s := &reviewed{}
	_, _, c := reviewParties(t, "cli", s)
	set := func(from, to string) string { return strings.Replace(reviewSet, from, to, 1) }
	plain := entry(1, include(9))
	for _, x := range []struct {
		name, set string
		entries   []string
		hidden    int
		kinds     []string
		text      string
	}{
		{"nothing", reviewSet, []string{plain}, 0, []string{}, ""},
		{"empty", reviewSet, nil, 0, []string{}, ""},
		{"default flag", set("false", "true"), []string{plain}, 0, []string{"default_set"}, "Default"},
		{"default name", set("Greeting work", " default "), []string{plain}, 0, []string{"default_set"}, "Default"},
		{"unknown flag", set(`"isDefault":false,`, ""), []string{plain}, 0, []string{"set_unclear"}, "whether it is a Default set"},
		{"closed", set("in progress", "complete"), []string{plain}, 0, []string{"set_not_in_progress"}, "not in progress"},
		{"unknown state", set(`"state":"in progress",`, ""), []string{plain}, 0, []string{"set_unclear"}, "its state"},
		{"unknown application", set(`,"scope":{"id":"global","name":"Global"}`, ""), []string{plain}, 0, []string{"set_unclear"}, "its application"},
		{"one delete", reviewSet, []string{plain, entry(2, include(8), "action", "DELETE")}, 0, []string{"deletes"}, "1 entry has the action DELETE"},
		{"two deletes", reviewSet, []string{entry(1, include(7), "action", "DELETE"), entry(2, include(8), "action", "DELETE")}, 0, []string{"deletes"}, "2 entries have the action DELETE"},
		{"another application", set(`"id":"global"`, `"id":"`+id32(5)+`"`), []string{plain}, 0, []string{"other_scope"}, "1 entry belongs to another application"},
		{"hidden", reviewSet, []string{plain}, 1, []string{"hidden"}, "1 entry is hidden"},
		{"all hidden", reviewSet, nil, 3, []string{"hidden"}, "3 entries are hidden"},
		{"no record", reviewSet, []string{entry(1, "sys_dictionary_x_acme_app_greeting_text")}, 0, []string{"no_single_record"}, "1 entry names no single record"},
		{"no name", reviewSet, []string{entry(1, "", "name", "")}, 0, []string{"fields_not_shown"}, "1 entry does not show"},
		{"no action", reviewSet, []string{entry(1, include(9), "action", "")}, 0, []string{"fields_not_shown"}, "does not show"},
		{"no application", reviewSet, []string{entry(1, include(9), "scope", "")}, 0, []string{"fields_not_shown"}, "does not show"},
	} {
		s.mu.Lock()
		s.set, s.entries, s.hidden = x.set, x.entries, x.hidden
		s.mu.Unlock()
		r := c.reviewList(reviewAcme)
		if !slices.Equal(kinds(r), x.kinds) {
			t.Errorf("%s: %+v", x.name, r.Attention)
		} else if x.text != "" && !strings.Contains(r.Attention[0].Text, x.text) {
			t.Errorf("%s: %q", x.name, r.Attention[0].Text)
		}
	}
}

// Only a supported field of a record that should still exist can be opened.
func TestReviewNamesTheFieldsToOpen(t *testing.T) {
	s := &reviewed{set: reviewSet, entries: []string{entry(1, "sp_widget_"+id32(9)), entry(2, "sys_dictionary_"+id32(9)), entry(3, include(9), "action", "DELETE")}}
	_, _, c := reviewParties(t, "cli", s)
	for _, e := range c.reviewList(reviewAcme).Entries {
		if want := map[string]int{id32(1): 5, id32(2): 0, id32(3): 0}[e.ID]; len(e.Fields) != want {
			t.Error(*e.Name, e.Fields)
		}
	}
}

func TestReviewOverlaps(t *testing.T) {
	odd := []string{"a^b", "a,b", "Default view", "javascript:x", "x\x1b[2K", strings.Repeat("x", 161)}
	s := &reviewed{set: reviewSet, entries: []string{entry(1, include(1)), entry(2, include(1)), entry(3, include(2)), entry(4, "", "name", "")},
		others: map[string]string{include(1): overlapping(100, include(1))}}
	for i, name := range odd {
		s.entries = append(s.entries, entry(10+i, name))
	}
	_, _, c := reviewParties(t, "cli", s)
	o := c.reviewList(reviewAcme).Overlaps
	if len(o.Found) != 1 || o.Found[0].Name != include(1) || *o.Found[0].UpdateSet.Name != "Other work" || *o.Found[0].UpdateSet.Scope.Name != "Global" || *o.Found[0].UpdatedBy != "other.example" || *o.Found[0].UpdatedOn != "2026-01-03 03:04:05" {
		t.Fatalf("%+v", o)
	}
	if len(s.asked) != 1 || len(s.asked[0]) != 2 {
		t.Fatal("asked for", s.asked)
	}
	if o.Checked != 2 || o.NotChecked != 7 || o.Complete || len(o.Notes) != 1 || !strings.HasPrefix(o.Notes[0], "7 names were not checked") {
		t.Fatalf("%+v", o)
	}
	for _, note := range o.Notes {
		if strings.Contains(note, "view") || strings.Contains(note, "\x1b") {
			t.Fatal("text of the instance in a note")
		}
	}
}

func TestReviewOverlapsThatAreNotShown(t *testing.T) {
	s := &reviewed{set: reviewSet, entries: []string{entry(1, include(1))}, unseen: 2}
	_, _, c := reviewParties(t, "cli", s)
	if o := c.reviewList(reviewAcme).Overlaps; o.Complete || len(o.Found) != 0 || len(o.Notes) != 1 || !strings.Contains(o.Notes[0], "2 more matches") || !strings.Contains(o.Notes[0], "not show") {
		t.Fatalf("%+v", o)
	}
	s.unseen, s.surplus = 0, 300
	if o := c.reviewList(reviewAcme).Overlaps; o.Complete || len(o.Notes) != 2 || !strings.Contains(o.Notes[1], "100 matches were left out") {
		t.Fatalf("%+v", o)
	}
}

// Whatever goes wrong with the overlaps, the list and the matches so far stay.
func TestReviewSurvivesFailedOverlaps(t *testing.T) {
	for outcome, want := range map[string]string{"timeout": "timeout", "tab_unavailable": "tab_unavailable", "too_large": "too_large", "instance_unavailable": "instance_unavailable",
		"identity_changed": "identity_changed", "silent": "timeout"} {
		s := &reviewed{set: reviewSet, fail: map[int]string{2: outcome}, others: map[string]string{include(1): overlapping(900, include(1))}}
		for i := range 120 {
			s.entries = append(s.entries, entry(i+1, include(i+1)))
		}
		h, _, c := reviewParties(t, "cli", s)
		h.wait.overlaps = time.Second
		r := c.reviewList(reviewAcme)
		o := r.Overlaps
		if len(r.Entries) != 120 || len(o.Found) != 1 || o.Checked != 50 || o.NotChecked != 70 || o.Complete || o.Outcome == nil || *o.Outcome != want || len(o.Notes) != 1 || !strings.Contains(o.Notes[0], "stopped") {
			t.Errorf("%s: %d entries, %+v", outcome, len(r.Entries), o)
		}
		if len(s.asked) != 2 {
			t.Error(outcome, "went on after a failure", len(s.asked))
		}
	}
	// So does a match that was not asked for.
	s := &reviewed{set: reviewSet, entries: []string{entry(1, include(1))}, others: map[string]string{include(1): overlapping(9, include(7))}}
	_, _, c := reviewParties(t, "cli", s)
	if o := c.reviewList(reviewAcme).Overlaps; len(o.Found) != 0 || *o.Outcome != "invalid_reply" {
		t.Fatalf("%+v", o)
	}
}

// Long names make smaller requests, because all of them travel in one address.
func TestReviewBoundsTheLengthOfARequest(t *testing.T) {
	s := &reviewed{set: reviewSet}
	for i := range 60 {
		s.entries = append(s.entries, entry(i+1, fmt.Sprintf("%0160d", i)))
	}
	_, _, c := reviewParties(t, "cli", s)
	if o := c.reviewList(reviewAcme).Overlaps; o.Checked != 60 || !o.Complete {
		t.Fatalf("%+v", o)
	}
	for _, names := range s.asked {
		if len(strings.Join(names, ",")) > 4000 {
			t.Error(len(names), "names in one request")
		}
	}
}

func TestReviewRefusals(t *testing.T) {
	s := &reviewed{set: reviewSet}
	_, b, c := reviewParties(t, "cli", s)
	good := s.answer(`{"origin":"` + origin + `","updateSetId":"` + setA + `","offset":0,"limit":1000}`)
	answer := func(from, to string) {
		t.Helper()
		body := strings.Replace(good, from, to, 1)
		if body == good {
			t.Fatal("no change", from)
		}
		b.on("provider.reviewPage", func(string) string { return body })
	}
	answer(`"access":"present"`, `"access":"denied"`)
	if data := c.refused("review.list", reviewAcme, "field_unavailable"); data.Access == nil || *data.Access != "denied" {
		t.Fatal(data)
	}
	answer(`"count":0`, fmt.Sprintf(`"count":%d`, maxReview+1))
	c.refused("review.list", reviewAcme, "too_large")
	answer(`"updateSetId":"`+setA, `"updateSetId":"`+userB)
	c.refused("review.list", reviewAcme, "invalid_reply")
	answer(userA, userB)
	c.refused("review.list", reviewAcme, "identity_changed")
	for _, outcome := range []string{"not_signed_in", "tab_unavailable", "timeout", "instance_unavailable"} {
		b.on("provider.reviewPage", refuse(outcome))
		c.refused("review.list", reviewAcme, outcome)
	}
	// An extension from before this operation loses nothing else.
	b.on("provider.reviewPage", refuse("method_not_found"))
	c.refused("review.list", reviewAcme, "provider_outdated")
	c.refused("review.list", strings.Replace(reviewAcme, "acmedev", "acmedevtest", 1), "provider_unavailable")
}

func TestOlderExtensionLosesOnlyTheReview(t *testing.T) {
	h := hubFor(t)
	b, c, r := push(t, h, greeting("before"), "after")
	b.on("provider.reviewPage", refuse("method_not_found"))
	b.on("provider.updates", entries(1, 1))
	connect(t, h, "cli", "review.list").refused("review.list", reviewAcme, "provider_outdated")
	if got := connect(t, h, "cli", "report.updates").report(); len(got.Records) != 1 {
		t.Fatal(got)
	}
	if j := commit(c, r); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
}

// Of two browsers of the user, the one that knows the operation is used.
func TestReviewUsesTheBrowserThatCan(t *testing.T) {
	h, _, c := reviewParties(t, "cli", &reviewed{set: reviewSet, entries: []string{entry(1, include(9))}})
	old := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity")
	old.on("provider.identity", result(inSet(userA, setA)))
	old.on("provider.reviewPage", refuse("method_not_found"))
	old.ask("provider.register", inSet(userA, setA))
	if r := c.reviewList(reviewAcme); len(r.Entries) != 1 {
		t.Fatalf("%+v", r)
	}
}
