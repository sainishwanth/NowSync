package service

import (
	"encoding/json/v2"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const second = "https://acmedevtest.service-now.com"

func elsewhere(s string) string { return strings.ReplaceAll(s, origin, second) }

// secondBrowser serves the same record on another instance to another account.
func secondBrowser(t *testing.T, h *hub, user, revision, text string) *party {
	t.Helper()
	b := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity", "provider.update", "provider.capture")
	b.on("provider.read", result(elsewhere(field(user, revision, text))))
	if _, ok := b.ask("provider.register", elsewhere(instance(user))).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return b
}

func compareParams(path, name, value string) string {
	q := pathParams(path)
	return q[:len(q)-1] + `,"` + name + `":"` + value + `"}`
}

func (c *party) compare(path, name, value string) p.FieldCompareResult {
	c.t.Helper()
	reply := c.ask("field.compare", compareParams(path, name, value))
	r, ok := reply.(*p.FieldCompareReply)
	if !ok {
		c.t.Fatalf("compare: %+v", reply)
	}
	return r.Result
}

// remembered opens a file, edits it and gives it one history entry.
func remembered(t *testing.T, h *hub, b *party) (path, id string) {
	t.Helper()
	f := b.open("none")
	edit(t, f.Path, "mine")
	n, err := strconv.ParseInt(f.Handle, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	if err = h.store.Remember(n, 0, "replaced", "5", domain.Freeze([]byte("older"))); err != nil {
		t.Fatal(err)
	}
	entries, err := h.store.History(n)
	if err != nil || len(entries) != 1 {
		t.Fatal(entries, err)
	}
	return f.Path, strconv.FormatInt(entries[0].ID, 10)
}

func TestCompareHistory(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path, id := remembered(t, h, b)
	f, err := h.files.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	b.request("provider.read")
	c := cliFor(t, h)
	got := c.compare(path, "historyId", id)
	entries, err := h.store.History(f.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Local != "mine" || got.Other != "older" || got.Path != path || got.Origin != origin || got.OtherOrigin != origin || got.Revision != "7" || got.OtherRevision != "5" {
		t.Fatalf("%+v", got)
	}
	if got.History == nil || got.History.ID != id || got.History.SavedAt != stamp(entries[0].Saved) || got.History.Source != "replaced" {
		t.Fatalf("%+v", got.History)
	}
	if len(b.seen) != 0 {
		t.Fatal("asked the browser")
	}
	unwritten(t, h, path, "mine", f)
}

func TestCompareHistoryRefused(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path, id := remembered(t, h, b)
	b.on("provider.read", result(strings.ReplaceAll(strings.ReplaceAll(field(userA, "1", "two"), recID, userB), "Greeting", "Farewell")))
	other := b.ask("field.open", strings.Replace(openWith("none"), recID, userB, 1)).(*p.FieldOpenReply).Result.Path
	c := cliFor(t, h)
	c.refused("field.compare", compareParams(path, "historyId", "99"), "history_not_found")
	c.refused("field.compare", compareParams(path, "historyId", "x"), "history_not_found")
	// An entry belongs to one file.
	c.refused("field.compare", compareParams(other, "historyId", id), "history_not_found")
	c.refused("field.compare", compareParams(h.options.Config, "historyId", id), "not_in_workspace")
	edit(t, path, "latin-1 \xfc")
	c.refused("field.compare", compareParams(path, "historyId", id), "file_unavailable")
	os.Remove(path)
	c.refused("field.compare", compareParams(path, "historyId", id), "file_unavailable")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("restored the file")
	}
}

func TestCompareOrigin(t *testing.T) {
	h := hubFor(t)
	a := browserFor(t, h, userA, "7", "one")
	path := a.open("none").Path
	a.request("provider.read")
	edit(t, path, "mine")
	f, err := h.files.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	b := secondBrowser(t, h, userB, "4", "theirs")
	got := cliFor(t, h).compare(path, "origin", second)
	if got.Local != "mine" || got.Other != "theirs" || got.Origin != origin || got.OtherOrigin != second || got.Revision != "7" || got.OtherRevision != "4" || got.History != nil {
		t.Fatalf("%+v", got)
	}
	var read p.ProviderReadParams
	if err = json.Unmarshal([]byte(b.request("provider.read")), &read); err != nil || read.Origin != second || read.Table != "sys_script_include" || read.RecordID != recID || !slices.Equal(read.Fields, []string{"script"}) {
		t.Fatal(read, err)
	}
	// One read there, and nothing else on either instance.
	if len(a.seen) != 0 || len(b.seen) != 0 {
		t.Fatal("asked for more than one read")
	}
	unwritten(t, h, path, "mine", f)
}

func TestCompareOriginRefused(t *testing.T) {
	h := hubFor(t)
	a := browserFor(t, h, userA, "7", "one")
	path := a.open("none").Path
	a.request("provider.read")
	f, err := h.files.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	c := cliFor(t, h)
	params := compareParams(path, "origin", second)
	c.refused("field.compare", params, "provider_unavailable")
	b := secondBrowser(t, h, userB, "4", "theirs")
	b.on("provider.read", result(elsewhere(`{`+target+`,"userId":"`+userB+`","fields":[{"field":"script","access":"missing"}]}`)))
	if data := c.refused("field.compare", params, "field_unavailable"); data.Access == nil || *data.Access != "missing" {
		t.Fatal(data)
	}
	b.request("provider.read")
	// Another record with the same name is not an answer.
	b.on("provider.read", result(elsewhere(strings.Replace(field(userB, "4", "theirs"), recID, userA, 1))))
	c.refused("field.compare", params, "invalid_reply")
	b.request("provider.read")
	if len(a.seen) != 0 || len(b.seen) != 0 {
		t.Fatal("looked for another record")
	}
	unwritten(t, h, path, "one", f)
	os.Remove(path)
	c.refused("field.compare", params, "file_unavailable")
	if len(b.seen) != 0 {
		t.Fatal("read the instance for a missing file")
	}
	secondBrowser(t, h, userA, "4", "theirs")
	edit(t, path, "one")
	c.refused("field.compare", params, "account_ambiguous")
}

// The file's own instance keeps the account that the file was opened with.
func TestCompareSameOrigin(t *testing.T) {
	h := hubFor(t)
	a := browserFor(t, h, userA, "7", "from a")
	path := a.open("none").Path
	browserFor(t, h, userB, "7", "from b")
	if got := cliFor(t, h).compare(path, "origin", origin); got.Other != "from a" {
		t.Fatalf("%+v", got)
	}
}

func TestCompareNeedsOneSide(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path, id := remembered(t, h, b)
	c := cliFor(t, h)
	c.refused("field.compare", pathParams(path), "invalid_params")
	both := compareParams(path, "historyId", id)
	c.refused("field.compare", both[:len(both)-1]+`,"origin":"`+second+`"}`, "invalid_params")
	b.refused("field.compare", both, "unsupported")
}

// A conflict can only be resolved against the server text that field.diff showed.
func TestCompareIsNoReview(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path, id := remembered(t, h, b)
	b.on("provider.read", result(field(userA, "8", "two")))
	c := cliFor(t, h)
	q := pathParams(path)
	resolve := q[:len(q)-1] + `,"keep":"local","remoteRevision":"8"}`
	c.compare(path, "historyId", id)
	c.compare(path, "origin", origin)
	c.refused("conflict.resolve", resolve, "stale_base")
	c.ask("field.diff", q)
	c.compare(path, "historyId", id)
	if r, ok := c.ask("conflict.resolve", resolve).(*p.ConflictResolveReply); !ok {
		t.Fatalf("a compare replaced the reviewed diff: %+v", r)
	}
}

// unwritten checks everything that a compare must leave alone.
func unwritten(t *testing.T, h *hub, path, want string, before any) {
	t.Helper()
	if text(t, path) != want {
		t.Fatal("wrote the file")
	}
	after, err := h.files.Resolve(path)
	if err != nil || any(after) != before {
		t.Fatalf("changed the base: %+v %v", after, err)
	}
	if jobs, err := h.store.Jobs(); err != nil || len(jobs) != 0 {
		t.Fatal("staged a push", jobs, err)
	}
	if _, err = os.Stat(h.options.Config); !os.IsNotExist(err) {
		t.Fatal("wrote the settings")
	}
	var files []string
	filepath.WalkDir(h.options.Workspace, func(name string, d os.DirEntry, _ error) error {
		if !d.IsDir() {
			files = append(files, name)
		}
		return nil
	})
	if len(files) != 1 || files[0] != path {
		t.Fatal("left other files", files)
	}
}
