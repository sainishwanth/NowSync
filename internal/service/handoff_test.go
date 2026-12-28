package service

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// says changes what this browser answers about the instance from now on.
func (c *party) says(production bool) {
	was := c.answer("provider.identity")
	c.on("provider.identity", func(q string) string {
		text := strings.Replace(was(q), `"production":true`, `"production":false`, 1)
		if production {
			text = strings.Replace(text, `"production":false`, `"production":true`, 1)
		}
		return text
	})
}

func held(t *testing.T, s *saved, j p.Job, reasons ...string) {
	t.Helper()
	if j.State != "held" || !slices.Equal(j.Problems, reasons) || s.sent() != 0 {
		t.Fatalf("%s %v, sent %d; want held %v", j.State, j.Problems, s.sent(), reasons)
	}
}

// The mark and the decision of the review count at commit, whatever the stage knew.
func TestCommitMatchesItsReview(t *testing.T) {
	for name, change := range map[string]func(*hub, *party){
		"no longer production, mark removed": func(h *hub, b *party) { mark(t, h, stated); b.says(false) },
		"no longer production":               func(h *hub, b *party) { b.says(false) },
	} {
		for _, stagedAs := range []bool{false, true} {
			for _, again := range []string{"cli", "older"} {
				t.Run(name+" "+again, func(t *testing.T) {
					h := hubFor(t)
					mark(t, h, stated, origin)
					s := greeting("before")
					b := s.browser(t, h, stagedAs)
					f := b.openField(s.table, "script")
					edit(t, f.Path, "after")
					c := informed(t, h, "cli")
					j := stage(c, f.Handle, "op")
					b.says(true)
					r := review(c, j.JobID)
					if r.ReviewID == nil || !r.Production || r.NotProductionSince == nil {
						t.Fatalf("%+v", r)
					}
					change(h, b)
					if again == "older" {
						c = connect(t, h, "cli")
					}
					held(t, s, commit(c, r), "production")
				})
			}
		}
	}
}

// reviewed is a marked instance whose review waits for the answer.
func reviewed(t *testing.T) (*hub, *saved, *party, p.EditReviewResult) {
	t.Helper()
	h := hubFor(t)
	mark(t, h, stated, origin)
	s, _, handle := clone(t, h)
	c := informed(t, h, "cli")
	r := review(c, stage(c, handle, "op").JobID)
	if r.ReviewID == nil {
		t.Fatal(r.Preconditions)
	}
	return h, s, c, r
}

// lastMinute changes something when the job first has this state and the clock is read.
func lastMinute(h *hub, state domain.State, change func()) {
	was, done := h.now, false
	h.now = func() time.Time {
		if j, err := h.store.Job(1); err == nil && j.State == state && !done {
			done = true
			change()
		}
		return was()
	}
}

// The settings and the clock count until the update is handed to the browser.
func TestLastCheckBeforeTheHandoff(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*testing.T, *hub)
		reason string
	}{
		"mark removed":  {func(t *testing.T, h *hub) { mark(t, h, stated) }, "production"},
		"marked again":  {func(t *testing.T, h *hub) { mark(t, h, stated.Add(time.Hour), origin) }, "production"},
		"push disabled": {func(t *testing.T, h *hub) { var c config.Config; c.Mark(origin, stated); configure(t, h, c) }, "push_disabled"},
		"settings broken": {func(t *testing.T, h *hub) {
			if err := os.WriteFile(h.options.Config, []byte("{"), 0600); err != nil {
				t.Fatal(err)
			}
		}, "invalid_config"},
		"expired": {nil, "approval_expired"},
	} {
		t.Run(name+" after the checks", func(t *testing.T) {
			h, s, c, r := reviewed(t)
			if tc.change == nil {
				shift(h, domain.Ready, time.Hour)
			} else {
				lastMinute(h, domain.Ready, func() { tc.change(t, h) })
			}
			held(t, s, commit(c, r), tc.reason)
		})
		t.Run(name+" while it is dispatched", func(t *testing.T) {
			h, s, c, r := reviewed(t)
			if tc.change == nil {
				shift(h, domain.Dispatching, time.Hour)
			} else {
				lastMinute(h, domain.Dispatching, func() { tc.change(t, h) })
			}
			// A dispatched job is never sent again, so it ends here.
			if j := commit(c, r); j.State != "rejected" || !slices.Equal(j.Problems, []string{"not_sent", tc.reason}) || s.sent() != 0 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
		})
	}
}

// The service only reads the settings, so a command that keeps their lock cannot stop it.
func TestSettingsLockDoesNotHoldUpAPush(t *testing.T) {
	h, s, c, r := reviewed(t)
	lock, err := paths.Lock(h.options.Config+".lock", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// shift moves the clock while the job has this state.
func shift(h *hub, state domain.State, by time.Duration) {
	h.now = func() time.Time {
		now := time.Now()
		if j, err := h.store.Job(1); err == nil && j.State == state {
			now = now.Add(by)
		}
		return now
	}
}

func TestClockSetBackEndsTheReview(t *testing.T) {
	t.Run("before the answer", func(t *testing.T) {
		h, s, c, r := reviewed(t)
		h.now = func() time.Time { return time.Now().Add(-time.Hour) }
		held(t, s, commit(c, r), "approval_expired")
	})
	t.Run("during the checks", func(t *testing.T) {
		h, s, c, r := reviewed(t)
		shift(h, domain.Ready, -time.Hour)
		held(t, s, commit(c, r), "approval_expired")
	})
}

// The same moment, or the same second, is not the same mark.
func TestMarkIsComparedAsItIsStored(t *testing.T) {
	for name, at := range map[string]time.Time{
		"same second":       stated.Add(900 * time.Millisecond),
		"next nanosecond":   stated.Add(1),
		"another time zone": stated.UTC(),
	} {
		t.Run(name, func(t *testing.T) {
			h, s, c, r := reviewed(t)
			mark(t, h, at, origin)
			held(t, s, commit(c, r), "production")
		})
	}
}

// One browser that says "production" is enough, whichever of them would send.
func TestAnyBrowserCanSayProduction(t *testing.T) {
	setup := func(t *testing.T, h *hub, s *saved) (first *party, handle string) {
		first = s.browser(t, h, true)
		b := s.browser(t, h, false) // the newest one sends
		f := b.openField(s.table, "script")
		edit(t, f.Path, "after")
		return first, f.Handle
	}
	t.Run("without a mark", func(t *testing.T) {
		h, s := hubFor(t), greeting("before")
		mark(t, h, stated)
		_, handle := setup(t, h, s)
		c := informed(t, h, "cli")
		r := review(c, stage(c, handle, "op").JobID)
		blocked(t, s, r, "production")
		if !r.Production {
			t.Fatal("the review hides the reason")
		}
	})
	t.Run("with a mark", func(t *testing.T) {
		h, s := hubFor(t), greeting("before")
		mark(t, h, stated, origin)
		_, handle := setup(t, h, s)
		c := informed(t, h, "cli")
		r := review(c, stage(c, handle, "op").JobID)
		if r.ReviewID == nil || !r.Production || r.NotProductionSince == nil {
			t.Fatalf("%+v", r)
		}
		if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
	t.Run("after the review", func(t *testing.T) {
		h, s := hubFor(t), greeting("before")
		mark(t, h, stated)
		first, handle := setup(t, h, s)
		first.says(false)
		c := informed(t, h, "cli")
		r := review(c, stage(c, handle, "op").JobID)
		if r.ReviewID == nil {
			t.Fatal(r.Preconditions)
		}
		first.says(true)
		held(t, s, commit(c, r), "production")
	})
	t.Run("an old answer is none", func(t *testing.T) {
		h, s := hubFor(t), greeting("before")
		mark(t, h, stated)
		first, handle := setup(t, h, s)
		first.on("provider.identity", refuse("not_signed_in"))
		c := informed(t, h, "cli")
		r := review(c, stage(c, handle, "op").JobID)
		if r.ReviewID == nil || r.Production {
			t.Fatal(r.Preconditions)
		}
	})
}
