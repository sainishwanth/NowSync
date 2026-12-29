package service

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

var stated = time.Date(2026, 12, 28, 1, 30, 0, 0, time.FixedZone("IST", 19800))

// mark allows pushes and stores the statement of the user for these instances.
func mark(t *testing.T, h *hub, at time.Time, origins ...string) {
	c := config.Config{Push: map[string]config.Push{origin: {Enabled: true}}}
	for _, o := range origins {
		c.Mark(o, at)
	}
	configure(t, h, c)
}

// informed is a client that shows the statement in its review.
func informed(t *testing.T, h *hub, kind string) *party { return connect(t, h, kind, p.NotProduction) }

// clone is an instance that its browser calls production, with one edited file.
func clone(t *testing.T, h *hub) (s *saved, b *party, handle string) {
	t.Helper()
	s = greeting("before")
	b = s.browser(t, h, true)
	f := b.openField(s.table, "script")
	if !f.Production {
		t.Fatal("the browser is told something else than the instance reports")
	}
	edit(t, f.Path, "after")
	return s, b, f.Handle
}

func blocked(t *testing.T, s *saved, r p.EditReviewResult, reasons ...string) {
	t.Helper()
	if r.ReviewID != nil || r.NotProductionSince != nil || !slices.Equal(r.Preconditions, reasons) || s.sent() != 0 {
		t.Fatal(r.Job.State, r.Preconditions, s.sent())
	}
}

func TestMarkedInstanceIsPushed(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		t.Run(kind, func(t *testing.T) {
			h := hubFor(t)
			mark(t, h, stated, origin)
			s, _, handle := clone(t, h)
			c := informed(t, h, kind)
			status := c.ask("push.status", `{"origin":"`+origin+`"}`).(*p.PushStatusReply).Result
			if !status.Enabled || status.NotProductionSince == nil || *status.NotProductionSince != "2026-12-28" {
				t.Fatalf("%+v", status)
			}
			r := review(c, stage(c, handle, "op").JobID)
			// The review still tells that it counts as production.
			if r.ReviewID == nil || !r.Production || r.NotProductionSince == nil || *r.NotProductionSince != "2026-12-28" {
				t.Fatalf("%+v", r)
			}
			if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
		})
	}
}

// Without the capability a client would not show the statement. So it gets the old refusal.
func TestMarkIsNothingToAnOlderClient(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		t.Run(kind, func(t *testing.T) {
			h := hubFor(t)
			mark(t, h, stated, origin)
			s, _, handle := clone(t, h)
			old := connect(t, h, kind)
			blocked(t, s, review(old, stage(old, handle, "op").JobID), "production")

			// Nor can it send what another client has reviewed.
			c := informed(t, h, "cli")
			r := review(c, stage(c, handle, "again").JobID)
			if r.ReviewID == nil {
				t.Fatal(r.Preconditions)
			}
			if j := commit(old, r); j.State != "held" || !slices.Equal(j.Problems, []string{"production"}) || s.sent() != 0 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
		})
	}
}

func TestMarkIsForOneInstanceAndNeedsPush(t *testing.T) {
	h := hubFor(t)
	mark(t, h, stated, "https://acmedevtest.service-now.com")
	s, _, handle := clone(t, h)
	c := informed(t, h, "cli")
	blocked(t, s, review(c, stage(c, handle, "op").JobID), "production")

	var only config.Config
	only.Mark(origin, stated)
	configure(t, h, only)
	r := review(c, stage(c, handle, "again").JobID)
	if r.ReviewID != nil || !slices.Equal(r.Preconditions, []string{"push_disabled"}) || s.sent() != 0 {
		t.Fatal(r.Preconditions, s.sent())
	}
}

// Only the statement that the user saw in the review counts, and only while it stands.
func TestMarkIsCheckedBeforeSending(t *testing.T) {
	for name, change := range map[string]func(*testing.T, *hub){
		"removed":           func(t *testing.T, h *hub) { mark(t, h, stated) },
		"made again":        func(t *testing.T, h *hub) { mark(t, h, stated.Add(time.Second), origin) },
		"another instance":  func(t *testing.T, h *hub) { mark(t, h, stated, "https://acmedevtest.service-now.com") },
		"push also refused": func(t *testing.T, h *hub) { configure(t, h, config.Config{}) },
	} {
		t.Run(name, func(t *testing.T) {
			h := hubFor(t)
			mark(t, h, stated, origin)
			s, _, handle := clone(t, h)
			c := informed(t, h, "cli")
			staged := stage(c, handle, "waiting")
			r := review(c, stage(c, handle, "op").JobID)
			if r.ReviewID == nil {
				t.Fatal(r.Preconditions)
			}
			change(t, h)
			if j := commit(c, r); j.State != "held" || !slices.Contains(j.Problems, "production") || s.sent() != 0 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
			if name == "made again" {
				return
			}
			if r = review(c, staged.JobID); r.ReviewID != nil || !slices.Contains(r.Preconditions, "production") || s.sent() != 0 {
				t.Fatal(r.Preconditions, s.sent())
			}
		})
	}
	t.Run("settings that cannot be read", func(t *testing.T) {
		h := hubFor(t)
		mark(t, h, stated, origin)
		s, _, handle := clone(t, h)
		c := informed(t, h, "cli")
		r := review(c, stage(c, handle, "op").JobID)
		if err := os.WriteFile(h.options.Config, []byte(`{"notProduction":{"*":"2026-12-28T00:00:00Z"}}`), 0600); err != nil {
			t.Fatal(err)
		}
		if j := commit(c, r); j.State != "held" || !slices.Equal(j.Problems, []string{"invalid_config"}) || s.sent() != 0 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
}

// A review that did not show the statement cannot be sent with its help.
func TestInstanceTurnsProductionAfterReview(t *testing.T) {
	h := hubFor(t)
	mark(t, h, stated, origin)
	s := greeting("before")
	b := s.browser(t, h, false)
	f := b.openField(s.table, "script")
	edit(t, f.Path, "after")
	c := informed(t, h, "cli")
	r := review(c, stage(c, f.Handle, "op").JobID)
	if r.ReviewID == nil || r.Production || r.NotProductionSince != nil {
		t.Fatalf("%+v", r)
	}
	was := b.answer("provider.identity")
	b.on("provider.identity", func(q string) string {
		return strings.Replace(was(q), `"production":false`, `"production":true`, 1)
	})
	if j := commit(c, r); j.State != "held" || !slices.Equal(j.Problems, []string{"production"}) || s.sent() != 0 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// The browser can neither learn about the statement nor make it.
func TestBrowserCannotMark(t *testing.T) {
	if slices.Contains(available("browser"), p.Capability{Name: p.NotProduction, Version: 1}) {
		t.Fatal("offered to the browser")
	}
	h := hubFor(t)
	allowPush(t, h)
	s, b, handle := clone(t, h)
	// Unknown members of a reply or a registration are ignored.
	was := b.answer("provider.identity")
	b.on("provider.identity", func(q string) string {
		return strings.Replace(was(q), `"production":true`, `"production":true,"notProductionSince":"2026-12-28"`, 1)
	})
	if _, ok := b.ask("provider.register", strings.TrimPrefix(b.answer("provider.identity")(""), `"result":`)).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	c := informed(t, h, "cli")
	blocked(t, s, review(c, stage(c, handle, "op").JobID), "production")
}
