package service

import (
	"encoding/json/v2"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// saved is one fictional record. Like the instance, it has one revision for all its fields.
type saved struct {
	mu       sync.Mutex
	table    string
	revision int
	fields   map[string]string
	entry    int // revision of its update-set entry
	reads    int
	updates  []p.ProviderUpdateParams
	captured []p.ProviderCaptureParams
}

func (s *saved) set(field, text string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fields[field] = text
	s.revision++
}

func (s *saved) browser(t *testing.T, h *hub, production bool) *party {
	b := connect(t, h, "browser", "provider.read", "provider.identity", "provider.register", "provider.update", "provider.capture", "field.open")
	i := `{"origin":"` + origin + `","user":{"id":"` + userA + `","name":"Dev"},"production":` + strconv.FormatBool(production) +
		`,"scope":{"id":"` + userB + `","name":"Acme App"},"updateSet":{"id":"` + userB + `","name":"Work","state":"in progress","isDefault":false}}`
	head := `"result":{"origin":"` + origin + `","table":"` + s.table + `","recordId":"` + recID + `"`
	b.on("provider.identity", result(i))
	b.on("provider.read", func(params string) string {
		var q p.ProviderReadParams
		if json.Unmarshal([]byte(params), &q) != nil || q.Table != s.table || len(q.Fields) != 1 {
			return refuse("invalid_params")("")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.reads++
		text, _ := json.Marshal(s.fields[q.Fields[0]])
		return head + `,"userId":"` + userA + `","name":"Acme greeting","revision":"` + strconv.Itoa(s.revision) +
			`","scope":{"id":"` + userB + `","name":"x_acme_app"},"fields":[{"field":"` + q.Fields[0] + `","access":"present","text":` + string(text) + `}]}`
	})
	b.on("provider.update", func(params string) string {
		var q p.ProviderUpdateParams
		if json.Unmarshal([]byte(params), &q) != nil {
			return refuse("invalid_params")("")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.updates = append(s.updates, q)
		s.fields[q.Field] = q.Text
		s.revision++
		s.entry++
		return head + `,"revision":"` + strconv.Itoa(s.revision) + `","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}`
	})
	b.on("provider.capture", func(params string) string {
		var q p.ProviderCaptureParams
		if json.Unmarshal([]byte(params), &q) != nil {
			return refuse("invalid_params")("")
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.captured = append(s.captured, q)
		if s.entry == 0 {
			return head + `,"entries":[]}`
		}
		return head + `,"entries":[{"id":"` + recID + `","updateSetId":"` + userB + `","revision":"` + strconv.Itoa(s.entry) +
			`","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}]}`
	})
	if _, ok := b.ask("provider.register", i).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return b
}

func openParams(table, field string) string {
	return `{"origin":"` + origin + `","table":"` + table + `","recordId":"` + recID + `","field":"` + field + `","preferredEditor":"none"}`
}

func (c *party) openField(table, field string) p.FieldOpenResult {
	c.t.Helper()
	r, ok := c.ask("field.open", openParams(table, field)).(*p.FieldOpenReply)
	if !ok {
		c.t.Fatal("refused", table, field)
	}
	return r.Result
}

var catalog = []struct{ table, field, file string }{
	{"sys_script", "script", "Acme greeting.script.js"},
	{"sys_script_client", "script", "Acme greeting.script.js"},
	{"sp_widget", "script", "Acme greeting.script.js"},
	{"sp_widget", "template", "Acme greeting.template.html"},
	{"sp_widget", "css", "Acme greeting.css.css"},
	{"sys_ui_script", "script", "Acme greeting.script.js"},
	{"sys_script_fix", "script", "Acme greeting.script.js"},
	{"sp_widget", "client_script", "Acme greeting.client_script.js"},
	{"sp_widget", "link", "Acme greeting.link.js"},
	{"sys_ui_action", "script", "Acme greeting.script.js"},
	{"catalog_script_client", "script", "Acme greeting.script.js"},
}

func allowPush(t *testing.T, h *hub) {
	configure(t, h, config.Config{Push: map[string]config.Push{origin: {Enabled: true}}})
}

func TestCatalogFields(t *testing.T) {
	for _, f := range catalog {
		t.Run(f.table+"."+f.field, func(t *testing.T) {
			h := hubFor(t)
			allowPush(t, h)
			first, second, mine := "\ufeff/* λ */\r\n\ta\n\n", "/* two */\r\n", "/* mine λ */\r\nno newline at the end"
			s := &saved{table: f.table, revision: 7, fields: map[string]string{f.field: first}}
			b := s.browser(t, h, false)
			opened := b.openField(f.table, f.field)
			if want := filepath.Join(h.options.Workspace, "acmedev", "x_acme_app", f.table, f.file); opened.Path != want || opened.State != "created" {
				t.Fatal(opened.Path, opened.State)
			}
			if text(t, opened.Path) != first {
				t.Fatal("open changed bytes")
			}

			c := cliFor(t, h)
			s.set(f.field, second)
			if got := c.refresh(opened.Path); got.State != "updated" || text(t, opened.Path) != second {
				t.Fatalf("%+v", got)
			}
			edit(t, opened.Path, mine)
			if got := c.refresh(opened.Path); got.State != "local_changes" || text(t, opened.Path) != mine {
				t.Fatalf("%+v", got)
			}
			d, ok := c.ask("field.diff", pathParams(opened.Path)).(*p.FieldDiffReply)
			if !ok || d.Result.Base != second || d.Result.Local != mine || d.Result.Remote != second {
				t.Fatalf("%+v", d)
			}

			r := review(c, stage(c, opened.Handle, "op").JobID)
			if r.ReviewID == nil || len(s.updates) != 0 {
				t.Fatal(r.Preconditions, len(s.updates))
			}
			j := commit(c, r)
			if j.State != "verified" || *j.Capture != "proven" {
				t.Fatal(j.State, j.Problems)
			}
			if len(s.updates) != 1 || s.updates[0].Table != f.table || s.updates[0].RecordID != recID || s.updates[0].Field != f.field || s.updates[0].Text != mine {
				t.Fatalf("%+v", s.updates)
			}
			for _, q := range s.captured {
				if q.Table != f.table || q.RecordID != recID || q.UpdateSetID != userB {
					t.Fatalf("%+v", q)
				}
			}
		})
	}
}

func TestCatalogPushStaysOff(t *testing.T) {
	for _, f := range catalog {
		for _, tc := range []struct {
			reason     string
			production bool
		}{{"push_disabled", false}, {"production", true}} {
			t.Run(f.table+"."+f.field+" "+tc.reason, func(t *testing.T) {
				h := hubFor(t)
				if tc.production {
					allowPush(t, h)
				}
				s := &saved{table: f.table, revision: 7, fields: map[string]string{f.field: "before"}}
				opened := s.browser(t, h, tc.production).openField(f.table, f.field)
				edit(t, opened.Path, "after")
				c := cliFor(t, h)
				r := review(c, stage(c, opened.Handle, "op").JobID)
				if r.ReviewID != nil || !slices.Equal(r.Preconditions, []string{tc.reason}) || len(s.updates) != 0 {
					t.Fatal(r.Preconditions, len(s.updates))
				}
			})
		}
	}
}

// These open like the others, but no approval, setting or command pushes them yet.
func TestCatalogOpensWithoutPush(t *testing.T) {
	for _, f := range []struct{ table, field, file string }{
		{"sysauto_script", "script", "Acme greeting.script.js"},
		{"sys_ui_page", "html", "Acme greeting.html.html"},
		{"sys_ui_macro", "xml", "Acme greeting.xml.xml"},
		{"sys_ws_operation", "operation_script", "Acme greeting.operation_script.js"},
		{"sp_header_footer", "template", "Acme greeting.template.html"},
	} {
		t.Run(f.table+"."+f.field, func(t *testing.T) {
			h := hubFor(t)
			allowPush(t, h)
			s := &saved{table: f.table, revision: 7, fields: map[string]string{f.field: "before"}}
			opened := s.browser(t, h, false).openField(f.table, f.field)
			if filepath.Base(opened.Path) != f.file {
				t.Error(opened.Path)
			}
			edit(t, opened.Path, "after")
			c := cliFor(t, h)
			r := review(c, stage(c, opened.Handle, "op").JobID)
			if r.ReviewID != nil || !slices.Equal(r.Preconditions, []string{"field_read_only"}) || len(s.updates) != 0 {
				t.Fatal(r.Preconditions, len(s.updates))
			}
		})
	}
}

func TestCatalogRefusesOthers(t *testing.T) {
	for _, f := range [][2]string{{"sys_script", "condition"}, {"sys_script", "template"}, {"sys_script_client", "css"}, {"sys_ui_script", "description"},
		{"sp_widget", "option_schema"}, {"sp_widget", "name"}, {"sys_ui_page", "script"}, {"sys_ws_operation", "script"}, {"sys_user", "script"}} {
		h := hubFor(t)
		s := &saved{table: f[0], revision: 7, fields: map[string]string{f[1]: "text"}}
		b := s.browser(t, h, false)
		b.refused("field.open", openParams(f[0], f[1]), "unsupported_field")
		if entries, _ := os.ReadDir(h.options.Workspace); len(entries) != 0 || s.reads != 0 || len(s.updates) != 0 {
			t.Error("touched a refused field", f)
		}
	}
}

// All five files of a widget share one record and therefore one revision.
func TestWidget(t *testing.T) {
	const blue = ".greeting { color: blue; }"
	h := hubFor(t)
	allowPush(t, h)
	fields := map[string]string{
		"script": "server()", "template": "<p>{{c.data.greeting}}</p>", "css": ".greeting { color: red; }",
		"client_script": "client()", "link": "link()",
	}
	s := &saved{table: "sp_widget", revision: 7, fields: map[string]string{}}
	for name, value := range fields {
		s.fields[name] = value
	}
	b := s.browser(t, h, false)
	files := map[string]p.FieldOpenResult{}
	for name := range fields {
		files[name] = b.openField("sp_widget", name)
	}
	for name, value := range fields {
		if text(t, files[name].Path) != value {
			t.Fatal("mixed up the files", name)
		}
	}
	if entries, err := os.ReadDir(filepath.Dir(files["css"].Path)); err != nil || len(entries) != len(fields) {
		t.Fatal(entries, err)
	}

	c := cliFor(t, h)
	edit(t, files["script"].Path, "next()")
	edit(t, files["css"].Path, blue)
	if j := commit(c, review(c, stage(c, files["script"].Handle, "script").JobID)); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	if len(s.updates) != 1 || s.updates[0].Field != "script" || s.fields["css"] != fields["css"] || text(t, files["css"].Path) != blue {
		t.Fatal("the push touched another field")
	}
	// That push moved the revision, so the other file has to be compared again first.
	if r := review(c, stage(c, files["css"].Handle, "css").JobID); r.ReviewID != nil || !slices.Contains(r.Preconditions, "stale_base") {
		t.Fatal(r.Preconditions)
	}
	q := pathParams(files["css"].Path)
	c.ask("field.diff", q)
	if _, ok := c.ask("conflict.resolve", strings.TrimSuffix(q, "}")+`,"keep":"local","remoteRevision":"8"}`).(*p.ConflictResolveReply); !ok {
		t.Fatal("not resolved")
	}
	if j := commit(c, review(c, stage(c, files["css"].Handle, "again").JobID)); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	if len(s.updates) != 2 || s.updates[1].Field != "css" || s.updates[1].Text != blue || s.fields["script"] != "next()" {
		t.Fatalf("%+v", s.updates)
	}
}
