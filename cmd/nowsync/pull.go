package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"

	"github.com/sainishwanth/NowSync/internal/client"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// maxReads is how many fields a pull reads at the same time.
const maxReads = 4

var scopeName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,99}$`)

// pulled is what happened to one field.
type pulled struct {
	p.ScopeField
	Result  string `json:"result"` // opened, kept, failed or cancelled
	State   string `json:"state,omitempty"`
	Path    string `json:"path,omitempty"`
	Outcome string `json:"outcome,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

func (f pulled) String() string {
	label := f.Table + " " + f.RecordID + " " + f.Field
	if f.Name != nil {
		label = f.Table + " " + *f.Name + " (" + f.RecordID + ") " + f.Field
	}
	switch f.Result {
	case "opened":
		return "opened: " + label + ": " + f.State + " " + f.Path
	case "kept":
		return "kept: " + label + ": " + f.Reason + " " + f.Path
	}
	return f.Result + ": " + label + ": " + f.Reason
}

type pullReport struct {
	Origin   string           `json:"origin"`
	Scope    string           `json:"scope"`
	Fields   []pulled         `json:"fields"`
	Skipped  []p.TableCount   `json:"skipped"`
	Problems []p.ScopeProblem `json:"problems"`
}

// pull reads every supported field of one scope into the workspace. It never pushes.
func (a app) pull(ctx context.Context, c *client.Client) int {
	// going ends with the first interrupt. Reads that were sent use ctx and finish.
	going, release := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer release()
	unregister := context.AfterFunc(going, func() {
		release() // A second interrupt ends the process at once.
		fmt.Fprintln(a.stderr, "Cancelled: no new reads; waiting for those already sent. Interrupt again to leave now.")
	})
	defer unregister()

	origin, scope := a.args[0], a.args[1]
	list, e := c.ListScope(going, p.ScopeListParams{Origin: origin, Scope: scope})
	if e != nil && going.Err() != nil {
		return a.fail(errors.New("cancelled before any field was read"), 1)
	}
	if e != nil {
		return a.failed(e)
	}
	report := pullReport{origin, scope, make([]pulled, len(list.Fields)), list.Skipped, list.Problems}
	written := true
	line := func(text string) {
		if !a.json {
			_, e := fmt.Fprintln(a.out, text)
			written = written && e == nil
		}
	}
	for _, t := range list.Skipped {
		line(fmt.Sprintf("skipped: %s: NowSync does not support this table (records: %d)", t.Table, t.Count))
	}
	for _, x := range list.Problems {
		line("failed: " + x.Table + ": " + notListed(x))
	}

	var mu sync.Mutex // guards everything below, and the output
	next := 0
	take := func() (int, bool) {
		mu.Lock()
		defer mu.Unlock()
		if next == len(list.Fields) || going.Err() != nil {
			return 0, false
		}
		next++
		return next - 1, true
	}
	var wg sync.WaitGroup
	for range min(maxReads, len(list.Fields)) {
		wg.Go(func() {
			r := reader{origin: origin}
			defer r.close()
			for i, ok := take(); ok; i, ok = take() {
				got := r.read(ctx, list.Fields[i])
				mu.Lock()
				report.Fields[i] = got
				line(got.String())
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	for i := next; i < len(list.Fields); i++ {
		report.Fields[i] = pulled{ScopeField: list.Fields[i], Result: "cancelled", Reason: "not read"}
		line(report.Fields[i].String())
	}

	counts := map[string]int{}
	for _, f := range report.Fields {
		counts[f.Result]++
	}
	complete := counts["opened"] == len(report.Fields) && len(report.Problems) == 0
	line(summary(report, counts, complete))
	if a.json {
		written = a.print(report, "") == 0
	}
	if !complete || !written {
		return 1
	}
	return 0
}

func summary(r pullReport, counts map[string]int, complete bool) string {
	in := " supported fields of " + r.Scope + " on " + r.Origin
	if complete {
		if len(r.Fields) == 0 {
			return "Nothing to open: no" + in
		}
		return fmt.Sprintf("Opened all %d%s", len(r.Fields), in)
	}
	text := fmt.Sprintf("Opened %d of %d%s", counts["opened"], len(r.Fields), in)
	var rest []string
	for _, result := range []string{"kept", "failed", "cancelled"} {
		if counts[result] > 0 {
			rest = append(rest, fmt.Sprintf("%s: %d", result, counts[result]))
		}
	}
	if len(r.Problems) > 0 {
		rest = append(rest, fmt.Sprintf("tables not listed completely: %d", len(r.Problems)))
	}
	return text + "; " + strings.Join(rest, ", ")
}

func notListed(x p.ScopeProblem) string {
	if x.Access != nil {
		if *x.Access == "hidden" {
			return "the instance does not show every record of this table; check your roles"
		}
		return "access to this table was refused; check your roles"
	}
	problem, next := reason(p.ErrorData{Outcome: x.Outcome})
	return "cannot list the records: " + problem + "; " + next
}

// reader sends one request at a time over its own connection.
type reader struct {
	origin string
	c      *client.Client
}

func (r *reader) close() {
	if r.c != nil {
		r.c.Close()
		r.c = nil
	}
}

// read sends one request and never repeats it.
func (r *reader) read(ctx context.Context, f p.ScopeField) pulled {
	result := pulled{ScopeField: f, Result: "failed"}
	var e error
	if r.c == nil {
		// Probe does not start a service that was stopped during the pull.
		if r.c, e = client.Probe(ctx); e != nil {
			r.c = nil
			result.Reason = explain(e)
			return result
		}
	}
	none := "none" // Only the file is written; no editor opens.
	got, e := r.c.Open(ctx, p.FieldOpenParams{Origin: r.origin, Table: f.Table, RecordID: f.RecordID, Field: f.Field, PreferredEditor: &none})
	if e != nil {
		result.Reason = explain(e)
		var refusal *p.Refusal
		if errors.As(e, &refusal) {
			result.Outcome = refusal.Data.Outcome
		} else {
			// A late reply on this connection could be taken for the next one.
			r.close()
		}
		return result
	}
	result.Result, result.State, result.Path = "opened", got.State, got.Path
	if got.State == "local_changes" {
		result.Result, result.Reason = "kept", keptBecause(got.Cause)
	}
	return result
}
