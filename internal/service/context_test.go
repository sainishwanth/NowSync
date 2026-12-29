package service

import (
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
)

// Whichever browser registered first, the oldest report counts for the age and
// one browser that says production is enough.
func TestContextAgeAndProductionOfSeveralBrowsers(t *testing.T) {
	for _, production := range [][]bool{{true, false}, {false, true}} {
		h := hubFor(t)
		synctest.Test(t, func(t *testing.T) {
			for _, flag := range production {
				provider := browser.New(nil, "c", p.Instance{Origin: origin, Production: flag})
				h.registrations = append(h.registrations, registration{provider: provider})
				time.Sleep(time.Minute)
			}
			age := func(want uint32) {
				t.Helper()
				r, err := (&member{hub: h}).editorContext(origin)
				if err != nil || r.AgeSeconds == nil || *r.AgeSeconds != want || !r.Production {
					t.Fatalf("%+v %v, want age %d", r, err, want)
				}
			}
			age(120)
			first := h.registrations[0].provider
			first.Choose(first.Instance())
			time.Sleep(time.Second)
			age(61)
		})
	}
}

func TestEditorContext(t *testing.T) {
	h := hubFor(t)
	old := editorFor(t, h, "neovim")
	old.register("neovim")
	e := connect(t, h, "vscode", "editor.context", "context.changed")
	e.on("context.changed", silent)
	const query = `{"origin":"` + origin + `"}`
	get := func() p.EditorContextResult {
		t.Helper()
		return e.ask("editor.context", query).(*p.EditorContextReply).Result
	}
	change := func() {
		t.Helper()
		if got := e.request("context.changed"); got != query {
			t.Fatal(got)
		}
	}
	if r := get(); r.Connected || r.AgeSeconds != nil || r.User != nil {
		t.Fatal(r)
	}
	b := pushBrowser(t, h)
	change()
	if r := get(); !r.Connected || r.Ambiguous || r.AgeSeconds == nil ||
		r.Scope == nil || r.Scope.ID != "global" || r.User == nil || r.User.ID != userA ||
		r.UpdateSet == nil || r.UpdateSet.Name != "Work" || r.UpdateSet.IsDefault == nil || *r.UpdateSet.IsDefault {
		t.Fatal(r)
	}
	configure(t, h, config.Config{
		Push:          map[string]config.Push{origin: {Enabled: true}},
		NotProduction: map[string]config.Mark{origin: "2026-01-01T14:00:00Z"},
	})
	change()
	if r := get(); !r.PushEnabled || r.NotProductionSince == nil || *r.NotProductionSince != "2026-01-01" {
		t.Fatal("did not see local setting")
	}
	other := connect(t, h, "browser", "provider.register", "provider.read")
	other.ask("provider.register", strings.Replace(instance(userB), "false", "true", 1))
	change()
	if r := get(); !r.Ambiguous || r.User != nil || r.Scope != nil || r.UpdateSet != nil || !r.Production {
		t.Fatal(r)
	}
	other.conn.Close()
	change()
	if r := get(); r.Ambiguous || !r.Connected || r.Production {
		t.Fatal(r)
	}
	b.conn.Close()
	change()
	if r := get(); r.Connected || r.User != nil || r.AgeSeconds != nil {
		t.Fatal(r)
	}
	for _, client := range []*party{old, b, other} {
		select {
		case got := <-client.seen:
			t.Fatal("unexpected request", got)
		default:
		}
	}
	cliFor(t, h).refused("editor.context", query, "unsupported")
}

func TestContextDoesNotChooseBetweenSetsForTheSameAccount(t *testing.T) {
	h := hubFor(t)
	first := pushBrowser(t, h)
	second := pushBrowser(t, h)
	editor := connect(t, h, "neovim", "editor.context")
	read := func() p.EditorContextResult {
		t.Helper()
		return editor.ask("editor.context", `{"origin":"`+origin+`"}`).(*p.EditorContextReply).Result
	}
	if got := read(); got.Ambiguous || got.UpdateSet == nil {
		t.Fatal(got)
	}
	second.ask("provider.register", instance(userA))
	if got := read(); !got.Ambiguous || got.User != nil || got.UpdateSet != nil {
		t.Fatal(got)
	}
	first.ask("provider.register", instance(userA))
	if got := read(); got.Ambiguous || got.UpdateSet != nil || got.User == nil {
		t.Fatal(got)
	}
}
