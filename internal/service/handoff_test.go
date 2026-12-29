package service

import (
	"os"
	"slices"
	"strings"
	"sync"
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

// reviewedPush is a marked instance whose review waits for the answer.
func reviewedPush(t *testing.T) (*hub, *saved, *party, p.EditReviewResult) {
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
			h, s, c, r := reviewedPush(t)
			if tc.change == nil {
				shift(h, domain.Ready, time.Hour)
			} else {
				lastMinute(h, domain.Ready, func() { tc.change(t, h) })
			}
			held(t, s, commit(c, r), tc.reason)
		})
		t.Run(name+" while it is dispatched", func(t *testing.T) {
			h, s, c, r := reviewedPush(t)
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
	h, s, c, r := reviewedPush(t)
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
		h, s, c, r := reviewedPush(t)
		h.now = func() time.Time { return time.Now().Add(-time.Hour) }
		held(t, s, commit(c, r), "approval_expired")
	})
	t.Run("during the checks", func(t *testing.T) {
		h, s, c, r := reviewedPush(t)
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
			h, s, c, r := reviewedPush(t)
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

// unmarked is a reviewed push without a mark. Both browsers say "not production"; b sends.
func unmarked(t *testing.T) (h *hub, s *saved, a, b, c *party, r p.EditReviewResult) {
	t.Helper()
	h, s = hubFor(t), greeting("before")
	mark(t, h, stated)
	a = s.browser(t, h, false)
	b = s.browser(t, h, false)
	f := b.openField(s.table, "script")
	edit(t, f.Path, "after")
	c = informed(t, h, "cli")
	r = review(c, stage(c, f.Handle, "op").JobID)
	if r.ReviewID == nil {
		t.Fatal(r.Preconditions)
	}
	return h, s, a, b, c, r
}

// The new account of another browser has not registered yet, so its answer cannot be used.
func TestAccountChangeInAnotherBrowserHoldsThePush(t *testing.T) {
	h, s, a, _, c, r := unmarked(t)
	was := a.answer("provider.identity")
	a.on("provider.identity", func(q string) string { return strings.Replace(was(q), userA, userB, 1) })
	var answers []p.InstanceInfo
	for _, b := range h.inspect(t.Context()).Browsers { // what "push enable" asks
		answers = append(answers, b.Instances...)
	}
	if production, _ := p.Production(answers, origin); !production {
		t.Error("push can be enabled")
	}
	held(t, s, commit(c, r), "production")

	// The extension registers the new account right after its answer.
	a.ask("provider.register", strings.TrimPrefix(a.answer("provider.identity")(""), `"result":`))
	if r = review(c, r.Job.JobID); r.ReviewID == nil {
		t.Fatal(r.Preconditions)
	}
	if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// A browser that registers after the others were asked counts with what it registered.
func TestBrowserJoinsAfterTheOthersWereAsked(t *testing.T) {
	// joins connects another browser while the writing one reads the record for the commit.
	joins := func(t *testing.T, h *hub, s *saved, b *party, production bool) {
		was := b.answer("provider.read")
		var once sync.Once
		b.on("provider.read", func(q string) string {
			once.Do(func() { s.browser(t, h, production) })
			return was(q)
		})
	}
	t.Run("production", func(t *testing.T) {
		h, s, _, b, c, r := unmarked(t)
		joins(t, h, s, b, true)
		held(t, s, commit(c, r), "production")
	})
	t.Run("not production", func(t *testing.T) {
		h, s, _, b, c, r := unmarked(t)
		joins(t, h, s, b, false)
		if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
	t.Run("the writing browser while it is dispatched", func(t *testing.T) {
		h, s, _, b, c, r := unmarked(t)
		lastMinute(h, domain.Dispatching, func() {
			b.says(true)
			b.ask("provider.register", strings.TrimPrefix(b.answer("provider.identity")(""), `"result":`))
		})
		if j := commit(c, r); j.State != "rejected" || !slices.Equal(j.Problems, []string{"not_sent", "production"}) || s.sent() != 0 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
	t.Run("production, with a mark", func(t *testing.T) {
		h, s, c, r := reviewedPush(t)
		lastMinute(h, domain.Ready, func() { s.browser(t, h, true) })
		if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
	// What a browser said earlier does not count when it was asked and could not answer.
	t.Run("asked without an answer", func(t *testing.T) {
		h, s := hubFor(t), greeting("before")
		mark(t, h, stated)
		s.browser(t, h, true).on("provider.identity", refuse("not_signed_in"))
		b := s.browser(t, h, false)
		f := b.openField(s.table, "script")
		edit(t, f.Path, "after")
		c := informed(t, h, "cli")
		if j := commit(c, review(c, stage(c, f.Handle, "op").JobID)); j.State != "verified" || s.sent() != 1 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	})
}

// Without a mark the update itself refuses an instance that has just turned production.
func TestUnmarkedPushStopsWhenTheWriterTurnsProduction(t *testing.T) {
	h, s, _, b, c, r := unmarked(t)
	lastMinute(h, domain.Dispatching, func() { b.says(true); h.inspect(t.Context()) })
	if j := commit(c, r); j.State != "rejected" || s.sent() != 0 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// A job that was staged as production stays so, also when the browser now says otherwise.
func TestStagedAsProductionNeedsTheMark(t *testing.T) {
	h := hubFor(t)
	mark(t, h, stated)
	s, b, handle := clone(t, h)
	c := informed(t, h, "cli")
	j := stage(c, handle, "op")
	b.says(false)
	r := review(c, j.JobID)
	blocked(t, s, r, "production")
	if r.Production {
		t.Fatal("the browser was not asked again")
	}
}
