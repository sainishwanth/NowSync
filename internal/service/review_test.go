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
	mu        sync.Mutex
	set       string // the updateSet member, empty when the instance does not show it
	entries   []string
	hidden    int      // entries that are counted but not shown
	offsets   []uint32 // of the pages of the list that were asked for
	change    func(page p.ProviderReviewPageParams)
	others    map[string]string // name to an entry of another set
	unseen    int               // matches per request that are counted but not shown
	surplus   int               // matches beyond the limit of a request
	otherCase int               // matches per request whose name has other letters
	fail      map[int]string    // number of the overlap request to its outcome, or "silent"
	failPage  int               // offset of the page of the list that fails
	asked     [][]string
}

const reviewSet = `{"id":"` + setA + `","name":"Greeting work","state":"in progress","isDefault":false,"scope":{"id":"global","name":"Global"}}`

func (s *reviewed) answer(params string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var q p.ProviderReviewPageParams
	if json.Unmarshal([]byte(params), &q) != nil {
		return refuse("invalid_params")("")
	}
	if s.change != nil {
		s.change(q)
	}
	reply := func(count int, set string, list []string) string {
		if strings.HasPrefix(set, "{") {
			set = `"updateSet":` + set
		}
		if set != "" {
			set += ","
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
		if s.otherCase > 0 {
			return reply(len(list)+s.unseen+s.surplus+s.otherCase, fmt.Sprintf(`"otherCase":%d`, s.otherCase), list)
		}
		return reply(len(list)+s.unseen+s.surplus, "", list)
	}
	// Nobody has a set with this ID.
	if q.UpdateSetID == noSet {
		return reply(0, "", nil)
	}
	s.offsets = append(s.offsets, q.Offset)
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
		s := &reviewed{set: reviewSet, entries: []string{entry(1, include(9), "targetName", "Another"), entry(2, "sys_script_"+id32(8), "type", "Business Rule"), entry(3, include(9))}}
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
	for i, e := range r.Entries[:min(len(r.Entries), 2500)] {
		if e.ID != id32(i+1) {
			t.Fatal(i, e.ID)
		}
	}
	if len(r.Entries) != 2500 || r.Hidden != 7 || !slices.Equal(kinds(r), []string{"hidden"}) {
		t.Fatal(len(r.Entries), r.Hidden, kinds(r))
	}
	// At most 50 names per request and 1000 in all.
	if r.Overlaps.Checked != 1000 || r.Overlaps.NotChecked != 1507 || r.Overlaps.Complete || len(r.Overlaps.Notes) != 2 || !strings.Contains(r.Overlaps.Notes[1], "at most 1000 names") {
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
		{"default name", set("Greeting work", " default "), []string{plain}, 0, []string{"default_name"}, "says that it is not a Default set"},
		{"default name without a flag", strings.Replace(set("Greeting work", "Default"), `"isDefault":false,`, "", 1), []string{plain}, 0, []string{"default_name"}, "does not show whether it is a Default set"},
		{"default name and flag", strings.Replace(set("Greeting work", "Default"), "false", "true", 1), []string{plain}, 0, []string{"default_set"}, "This is a Default update set"},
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
		{"an empty name", reviewSet, []string{strings.Replace(plain, include(9), "", 1)}, 0, []string{"no_single_record"}, "1 entry names no single record"},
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
	if o := c.reviewList(reviewAcme).Overlaps; o.Complete || len(o.Found) != 0 || len(o.Notes) != 1 || !strings.Contains(o.Notes[0], "2 more possible matches") || !strings.Contains(o.Notes[0], "not show") {
		t.Fatalf("%+v", o)
	}
	s.unseen, s.surplus = 0, 300
	if o := c.reviewList(reviewAcme).Overlaps; o.Complete || len(o.Notes) != 2 || !strings.Contains(o.Notes[1], "100 more candidates were not looked at") {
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

// The time for the overlaps is one for all requests. Each of them alone stays far below its own limit here.
func TestReviewStopsTheOverlapsAfterTheirTime(t *testing.T) {
	if limit := newHub(nil, Options{}).wait.overlaps; limit != time.Minute {
		t.Error("the contract promises 60 seconds, not", limit)
	}
	s := &reviewed{set: reviewSet}
	for i := range 1000 {
		s.entries = append(s.entries, entry(i+1, include(i+1)))
	}
	h, b, c := reviewParties(t, "cli", s)
	h.wait.overlaps = 300 * time.Millisecond
	b.on("provider.reviewPage", func(params string) string {
		if strings.Contains(params, `"names"`) {
			time.Sleep(100 * time.Millisecond)
		}
		return s.answer(params)
	})
	// 20 requests of 100 ms each.
	r := c.reviewList(reviewAcme)
	if o := r.Overlaps; len(r.Entries) != 1000 || o.Checked > 150 || o.Checked+o.NotChecked != 1000 || o.Complete || o.Outcome == nil || *o.Outcome != "timeout" || !strings.Contains(o.Notes[0], "took too long") {
		t.Fatalf("%d entries, %+v", len(r.Entries), o)
	}
}

// Without a current set, the question whether the user may read sets can fail for other reasons. The user needs to hear those.
func TestReviewWithoutASetPassesOnTheProblem(t *testing.T) {
	h, b, c := reviewParties(t, "cli", &reviewed{set: reviewSet, entries: []string{entry(1, include(9))}})
	b.on("provider.identity", result(instance(userA)))
	c.refused("review.list", reviewAcme, "set_unknown")
	for outcome, want := range map[string]string{"not_signed_in": "not_signed_in", "tab_unavailable": "tab_unavailable", "identity_changed": "identity_changed",
		"timeout": "timeout", "instance_unavailable": "instance_unavailable", "method_not_found": "provider_outdated"} {
		b.on("provider.reviewPage", refuse(outcome))
		c.refused("review.list", reviewAcme, want)
	}
	// Another browser of the user can still know the set and the operation.
	b.on("provider.reviewPage", refuse("method_not_found"))
	other := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity", "provider.reviewPage")
	other.on("provider.identity", result(inSet(userA, setA)))
	other.on("provider.reviewPage", (&reviewed{set: reviewSet, entries: []string{entry(1, include(9))}}).answer)
	other.ask("provider.register", inSet(userA, setA))
	b.ask("provider.register", instance(userA)) // the newest one is asked first
	if r := c.reviewList(reviewAcme); r.UpdateSet.ID != setA || len(r.Entries) != 1 {
		t.Fatalf("%+v", r)
	}
}

// More matches than the instance counted: they changed in between. That says nothing about the list.
func TestReviewOverlapsThatContradictTheirCount(t *testing.T) {
	s := &reviewed{set: reviewSet, others: map[string]string{include(1): overlapping(900, include(1)), include(51): overlapping(901, include(51))}}
	for i := range 120 {
		s.entries = append(s.entries, entry(i+1, include(i+1)))
	}
	_, b, c := reviewParties(t, "cli", s)
	// The second batch has one match. wrong tells how often its count does not fit.
	wrong, extra := 0, ""
	b.on("provider.reviewPage", func(params string) string {
		body := s.answer(params)
		if strings.Contains(params, include(51)) && wrong > 0 {
			wrong--
			body = strings.Replace(body, `"count":1,`, extra, 1)
		}
		return body
	})
	for _, extra = range []string{`"count":0,`, `"count":1,"otherCase":1,`} {
		s.asked, wrong = nil, 1
		if o := c.reviewList(reviewAcme).Overlaps; len(o.Found) != 2 || o.Checked != 120 || !o.Complete || len(s.asked) != 4 {
			t.Errorf("%s once: %d questions, %+v", extra, len(s.asked), o)
		}
		s.asked, wrong = nil, 100
		r := c.reviewList(reviewAcme)
		if o := r.Overlaps; len(r.Entries) != 120 || len(o.Found) != 1 || o.Checked != 50 || o.NotChecked != 70 || o.Complete || o.Outcome == nil || *o.Outcome != "list_changed" ||
			len(o.Notes) != 1 || !strings.Contains(o.Notes[0], "because entries were added or removed meanwhile") || len(s.asked) != 3 {
			t.Errorf("%s always: %d entries, %d questions, %+v", extra, len(r.Entries), len(s.asked), o)
		}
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

// Entries come and go while the pages are read. What was observed must not become a result.
func TestReviewOfAChangingList(t *testing.T) {
	rows := func(numbers ...int) (list []string) {
		for _, n := range numbers {
			list = append(list, entry(n, include(n)))
		}
		return list
	}
	upTo := func(from, to int) (numbers []int) {
		for n := from; n <= to; n++ {
			numbers = append(numbers, n)
		}
		return numbers
	}
	for _, x := range []struct {
		name          string
		before, after []int
		hidden        int // the same in both
	}{
		{"the first one is deleted", upTo(1, 1001), upTo(2, 1001), 0},
		{"one is added in front", upTo(2, 1501), upTo(1, 1501), 0},
		{"one is added in front and the last one deleted", upTo(2, 1501), upTo(1, 1500), 0},
		{"one is added at the end", upTo(1, 1500), upTo(1, 1501), 0},
		{"one is deleted from a list with hidden ones", upTo(1, 1500), upTo(2, 1500), 5},
		{"the second page is gone", upTo(1, 1001), upTo(1, 900), 0},
	} {
		s := &reviewed{set: reviewSet, entries: rows(x.before...), hidden: x.hidden}
		_, _, c := reviewParties(t, "cli", s)
		s.change = func(q p.ProviderReviewPageParams) {
			if q.Offset > 0 {
				s.entries = rows(x.after...)
			}
		}
		r := c.reviewList(reviewAcme)
		var got, want []string
		for _, e := range r.Entries {
			got = append(got, e.ID)
		}
		for _, n := range x.after {
			want = append(want, id32(n))
		}
		if !slices.Equal(got, want) || int(r.Hidden) != x.hidden || !slices.Equal(s.offsets[:min(len(s.offsets), 3)], []uint32{0, 1000, 0}) {
			t.Errorf("%s: %d entries, %d hidden, pages %v", x.name, len(got), r.Hidden, s.offsets)
		}
	}

	// It is read again only once. Then the user hears of it, without a partial list.
	for _, x := range []struct {
		name   string
		change func(s *reviewed, q p.ProviderReviewPageParams)
		pages  []uint32
	}{
		{"it changes again and again", func(s *reviewed, q p.ProviderReviewPageParams) {
			if q.Offset > 0 {
				s.entries = s.entries[1:]
			}
		}, []uint32{0, 1000, 0, 1000}},
		{"more entries than the count", func(s *reviewed, _ p.ProviderReviewPageParams) { s.hidden = -1 }, []uint32{0, 1000, 0, 1000}},
		{"more entries than the count on one page", func(s *reviewed, _ p.ProviderReviewPageParams) { s.entries, s.hidden = rows(1, 2), -1 }, []uint32{0, 0}},
		{"an entry twice on one page", func(s *reviewed, _ p.ProviderReviewPageParams) { s.entries = rows(1, 2, 2) }, []uint32{0, 0}},
		{"one page is out of order", func(s *reviewed, _ p.ProviderReviewPageParams) { s.entries = rows(1, 3, 2) }, []uint32{0, 0}},
		{"a later page starts before the end of the one before", func(s *reviewed, _ p.ProviderReviewPageParams) {
			s.entries = rows(append(upTo(2, 1001), 1)...)
		}, []uint32{0, 1000, 0, 1000}},
	} {
		s := &reviewed{set: reviewSet, entries: rows(upTo(1, 1500)...)}
		_, _, c := reviewParties(t, "cli", s)
		s.change = func(q p.ProviderReviewPageParams) { x.change(s, q) }
		c.refused("review.list", reviewAcme, "list_changed")
		if !slices.Equal(s.offsets, x.pages) || len(s.asked) != 0 {
			t.Errorf("%s: pages %v, then %d questions for overlaps", x.name, s.offsets, len(s.asked))
		}
	}
}

// A refusal anywhere in the list is a refusal of the review. One for the overlaps leaves the list.
func TestReviewOfADeniedTable(t *testing.T) {
	s := &reviewed{set: reviewSet}
	for i := range 1500 {
		s.entries = append(s.entries, entry(i+1, include(i+1)))
	}
	_, b, c := reviewParties(t, "cli", s)
	deny := func(part string) {
		b.on("provider.reviewPage", func(params string) string {
			var q p.ProviderReviewPageParams
			if json.Unmarshal([]byte(params), &q) != nil || !strings.Contains(params, part) {
				return s.answer(params)
			}
			return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":%d,"access":"denied","count":0,"entries":[]}`, q.Origin, userA, q.UpdateSetID, q.Offset)
		})
	}
	for _, part := range []string{`"offset":0`, `"offset":1000`} {
		deny(part)
		if data := c.refused("review.list", reviewAcme, "field_unavailable"); data.Access == nil || *data.Access != "denied" {
			t.Fatal(part, data)
		}
	}
	deny(`"names"`)
	if r := c.reviewList(reviewAcme); len(r.Entries) != 1500 || r.Overlaps.Complete || r.Overlaps.Checked != 0 || *r.Overlaps.Outcome != "field_unavailable" {
		t.Fatalf("%d %+v", len(r.Entries), r.Overlaps)
	}
	// Without access to update sets, the browser cannot name the current one either. That is not the same as having none.
	b.on("provider.identity", result(instance(userA)))
	c.refused("review.list", reviewAcme, "set_unknown")
	deny(`"offset":0`)
	if data := c.refused("review.list", reviewAcme, "field_unavailable"); data.Access == nil || *data.Access != "denied" {
		t.Fatal(data)
	}
}

// Hidden entries have names as well, and nobody looked for them.
func TestReviewCountsHiddenNamesAsNotChecked(t *testing.T) {
	s := &reviewed{set: reviewSet, hidden: 2}
	_, _, c := reviewParties(t, "cli", s)
	for shown := range 2 {
		o := c.reviewList(reviewAcme).Overlaps
		if o.Complete || int(o.Checked) != shown || o.NotChecked != 2 || o.Outcome != nil || len(o.Notes) != 1 || o.Notes[0] != "2 entries are hidden from you, so their names were not checked." {
			t.Fatalf("%d shown: %+v", shown, o)
		}
		s.entries = []string{entry(1, include(1))}
	}
}

// The instance ignores the case of a name. Such a row uses up a place in the answer, but it is neither a match nor hidden.
func TestReviewOverlapsInOtherCase(t *testing.T) {
	s := &reviewed{set: reviewSet, entries: []string{entry(1, include(1))}, otherCase: 1}
	_, _, c := reviewParties(t, "cli", s)
	if o := c.reviewList(reviewAcme).Overlaps; !o.Complete || len(o.Notes) != 0 || len(o.Found) != 0 {
		t.Fatalf("%+v", o)
	}
	s.unseen = 200
	if o := c.reviewList(reviewAcme).Overlaps; o.Complete || len(o.Notes) != 2 || !strings.HasPrefix(o.Notes[0], "199 more possible matches") || !strings.HasPrefix(o.Notes[1], "1 more candidate was not looked at") {
		t.Fatalf("%+v", o)
	}
}

func reviewSize(t *testing.T, r p.ReviewListResult) int {
	t.Helper()
	wire, err := json.Marshal(p.ReviewListReply{JSONRPC: "2.0", ID: []byte("9"), Result: r})
	if err != nil {
		t.Fatal(err)
	}
	return len(wire)
}

// The matches are an extra. They give way when they and the list do not fit into one message.
func TestReviewKeepsTheListWhenOverlapsDoNotFit(t *testing.T) {
	s := &reviewed{set: reviewSet}
	// All entries have one name, so there is one question, with as many matches as it can have.
	fill := func(extra int) {
		s.entries = nil
		for i := range 3000 {
			s.entries = append(s.entries, entry(i+1, include(1), "targetName", strings.Repeat("x", 2300)))
		}
		s.entries[0] = entry(1, include(1), "targetName", strings.Repeat("x", 2300+extra))
	}
	fill(0)
	_, b, c := reviewParties(t, "cli", s)
	b.on("provider.reviewPage", func(params string) string {
		var q p.ProviderReviewPageParams
		if json.Unmarshal([]byte(params), &q) != nil || q.Names == nil {
			return s.answer(params)
		}
		var rows []string
		for i := range 200 {
			rows = append(rows, overlapping(10_000+i, include(1)))
		}
		return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":0,"access":"present","count":200,"entries":[%s]}`, origin, userA, setA, strings.Join(rows, ","))
	})
	all := c.reviewList(reviewAcme)
	if len(all.Overlaps.Found) != 200 || !all.Overlaps.Complete {
		t.Fatal(len(all.Overlaps.Found), all.Overlaps.Notes)
	}
	room := p.MaxFrame - reviewSize(t, all)
	fill(room)
	if r := c.reviewList(reviewAcme); reviewSize(t, r) != p.MaxFrame || len(r.Overlaps.Found) != 200 || !r.Overlaps.Complete {
		t.Fatal(reviewSize(t, r), len(r.Overlaps.Found), r.Overlaps.Notes)
	}
	fill(room + 1)
	r := c.reviewList(reviewAcme)
	o := r.Overlaps
	if len(r.Entries) != 3000 || len(o.Found) != 199 || o.Found[198].ID != id32(10_198) || o.Complete || len(o.Notes) != 1 || !strings.HasPrefix(o.Notes[0], "1 possible overlap was left out") {
		t.Fatal(len(r.Entries), len(o.Found), o.Notes)
	}

	// The list fits as long as there is room for the notes on the overlaps.
	all.Overlaps = p.ReviewOverlaps{Found: []p.ReviewOverlap{}, Notes: []string{}}
	room = p.MaxFrame - noteRoom - reviewSize(t, all)
	fill(room)
	r = c.reviewList(reviewAcme)
	if o := r.Overlaps; len(r.Entries) != 3000 || len(o.Found) == 0 || len(o.Notes) != 1 || !strings.HasSuffix(o.Notes[0], "because the answer would be too large.") || !strings.HasPrefix(o.Notes[0], fmt.Sprintf("%d possible overlaps were left out", 200-len(o.Found))) {
		t.Fatal(len(r.Entries), len(o.Found), o.Notes)
	}
	fill(room + 1)
	c.refused("review.list", reviewAcme, "too_large")
}

// Every note at once has to fit into the room that is kept for them.
func TestReviewNotesFitIntoTheirRoom(t *testing.T) {
	s := &reviewed{set: reviewSet, hidden: 5000, unseen: 190, surplus: 4_000_000, fail: map[int]string{20: "instance_unavailable"}}
	for i := range 2000 {
		s.entries = append(s.entries, entry(2*i+1, include(i+1)), entry(2*i+2, "a view "+id32(i)))
	}
	_, _, c := reviewParties(t, "cli", s)
	o := c.reviewList(reviewAcme).Overlaps
	wire, err := json.Marshal(o)
	if err != nil || len(o.Notes) != 6 || len(wire)+200 > noteRoom {
		t.Fatal(err, len(wire), o.Notes)
	}
}

// The browser that names the current set may not be the one that can read it.
func TestReviewStaysWithTheSetThatItNamed(t *testing.T) {
	const chosen = "55555555555555555555555555555555"
	s := &reviewed{entries: []string{entry(1, include(9))}}
	h, _, c := reviewParties(t, "cli", s)
	old := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity")
	named := strings.ReplaceAll(strings.ReplaceAll(inSet(userA, setA), setA, chosen), "Greeting work", "Chosen work")
	old.on("provider.identity", result(named))
	old.on("provider.reviewPage", refuse("method_not_found"))
	old.ask("provider.register", named)
	r := c.reviewList(reviewAcme)
	if r.UpdateSet.ID != chosen || *r.UpdateSet.Name != "Chosen work" || len(r.Entries) != 1 {
		t.Fatalf("%+v", r.UpdateSet)
	}
	// Without an answer from the newest one, the other one names the set.
	old.on("provider.identity", refuse("not_signed_in"))
	if r := c.reviewList(reviewAcme); r.UpdateSet.ID != setA {
		t.Fatalf("%+v", r.UpdateSet)
	}
}
