package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"fmt"
	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/diff"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"io"
	"os"
	"regexp"
	"strings"

	"github.com/mattn/go-isatty"
	"github.com/sainishwanth/NowSync/internal/config"
)

// terminal reports whether a person sees what is written to w.
var terminal = func(w io.Writer) bool {
	f, ok := w.(*os.File)
	return ok && (isatty.IsTerminal(f.Fd()) || isatty.IsCygwinTerminal(f.Fd()))
}

func (a app) confirm() bool {
	if a.yes {
		return true
	}
	if !isatty.IsTerminal(os.Stdin.Fd()) {
		fmt.Fprintln(a.stderr, "Non-interactive use requires --yes")
		return false
	}
	fmt.Fprint(a.stderr, "Continue? [y/N] ")
	answer, e := bufio.NewReader(os.Stdin).ReadString('\n')
	return e == nil && strings.EqualFold(strings.TrimSpace(answer), "y")
}

var instanceOrigin = regexp.MustCompile(`^https://[a-z0-9][a-z0-9-]{0,62}\.service-now\.com$`)

func (a app) setPush() int {
	origin := a.args[0]
	if !instanceOrigin.MatchString(origin) {
		fmt.Fprintln(a.stderr, "Invalid instance origin")
		return 2
	}
	enable := a.action == "enable"
	if enable {
		if _, e := fmt.Fprintf(a.out, "Enable checked push for %s? An overlapping change between the last read and update can be overwritten. The revision check can only detect overlap afterwards. Production stays read-only.\n", origin); e != nil || !a.confirm() {
			return 9
		}
	}
	c, e := config.Load(a.places.Config)
	if e != nil {
		return a.fail(e, 1)
	}
	if c.Push == nil {
		c.Push = map[string]config.Push{}
	}
	s := c.Push[origin]
	s.Enabled = enable
	c.Push[origin] = s
	if e = config.Save(a.places.Config, c); e != nil {
		return a.fail(e, 1)
	}
	return a.print(s, fmt.Sprintf("%s checked push enabled=%t", origin, enable))
}

func receipt(j p.Job) string {
	value, capture := "unknown", "unknown"
	if j.Value != nil {
		value = *j.Value
	}
	if j.Capture != nil {
		capture = *j.Capture
	}
	return fmt.Sprintf("Job %s %s %s %s.%s %s\nValue: %s\nCapture: %s", j.JobID, j.State, j.Origin, j.Table, j.Field, strings.Join(j.Problems, ", "), value, capture)
}
func (a app) report(j p.Job) int {
	code := a.print(j, receipt(j))
	for _, outcome := range j.Problems {
		if text, ok := advice[outcome]; ok && !a.json {
			fmt.Fprintf(a.stderr, "%s: %s; %s\n", outcome, text[0], text[1])
		}
	}
	if j.State != "verified" {
		return 9
	}
	return code
}
func (a app) pushCommand(ctx context.Context, c *client.Client) int {
	call := func(name string, q any) (any, error) { return c.PushCall(ctx, name, q) }
	switch a.name {
	case "jobs":
		v, e := call("job.list", p.JobListParams{})
		if e != nil {
			return a.failed(e)
		}
		jobs := v.(*p.JobListReply).Result.Jobs
		var lines []string
		for _, j := range jobs {
			lines = append(lines, receipt(j))
		}
		return a.print(jobs, strings.Join(lines, "\n"))
	case "job":
		v, e := call("job.reconcile", p.JobReconcileParams{JobID: a.id})
		if e != nil {
			return a.failed(e)
		}
		return a.report(v.(*p.JobReconcileReply).Result)
	}
	path, e := a.absolute()
	if e != nil {
		return a.fail(e, 1)
	}
	switch a.name {
	case "history":
		if a.id != "" {
			v, e := call("history.read", p.HistoryReadParams{Path: path, ID: a.id})
			if e != nil {
				return a.failed(e)
			}
			text := v.(*p.HistoryReadReply).Result.Text
			// Redirected, this is how a saved version becomes a file again.
			if terminal(a.out) {
				text = diff.Visible(text)
			}
			if _, e = io.WriteString(a.out, text); e != nil {
				return 1
			}
			return 0
		}
		v, e := call("history.list", p.HistoryListParams{Path: path})
		if e != nil {
			return a.failed(e)
		}
		for _, item := range v.(*p.HistoryListReply).Result.Entries {
			fmt.Fprintln(a.out, item.ID, item.SavedAt, item.Source, "revision", item.Revision)
		}
		return 0
	case "conflict":
		r, e := c.Diff(ctx, path)
		if e != nil {
			return a.failed(e)
		}
		// A person decides by this and by the review of a push, also through a pager.
		if _, e = io.WriteString(a.out, diff.Readable("server "+r.RemoteRevision, path, r.Remote, r.Local)); e != nil {
			return 1
		}
		v, e := call("conflict.resolve", p.ConflictResolveParams{Path: path, Keep: a.action, RemoteRevision: r.RemoteRevision})
		if e != nil {
			return a.failed(e)
		}
		state := v.(*p.ConflictResolveReply).Result.State
		if state == "modified" {
			fmt.Fprintln(a.out, "Kept local changes. Run nowsync push to submit them.")
		} else {
			fmt.Fprintln(a.out, "Synced at revision", r.RemoteRevision)
		}
		return 0
	}
	v, e := call("edit.stage", p.EditStageParams{Path: &path, Intent: "explicit", OperationID: rand.Text()})
	if e != nil {
		return a.failed(e)
	}
	id := v.(*p.EditStageReply).Result.JobID
	v, e = call("edit.review", p.EditReviewParams{JobID: id})
	if e != nil {
		return a.failed(e)
	}
	r := v.(*p.EditReviewReply).Result
	scope, set := "unknown", "unknown"
	if r.Scope != nil {
		scope = r.Scope.Name + " " + r.Scope.ID
	}
	if r.UpdateSet != nil {
		set = r.UpdateSet.Name + " " + r.UpdateSet.ID + " " + r.UpdateSet.State
	}
	_, e = fmt.Fprintf(a.out, "Checked push %s %s/%s.%s revision %s\nUser: %s %s\nScope: %s\nUpdate set: %s\nProduction: %t\n%s", r.Job.Origin, r.Job.Table, r.Job.RecordID, r.Job.Field, r.RemoteRevision, r.User.Name, r.User.ID, scope, set, r.Production, diff.Readable("server "+r.RemoteRevision, path, r.Remote, r.Local))
	if e != nil {
		return 1
	}
	if r.ReviewID == nil || len(r.Preconditions) > 0 {
		return a.report(r.Job)
	}
	if !a.confirm() {
		if _, e = call("edit.cancel", p.EditCancelParams{JobID: id}); e != nil {
			return a.failed(e)
		}
		return 9
	}
	v, e = call("edit.commit", p.EditCommitParams{JobID: id, ReviewID: *r.ReviewID})
	if e != nil {
		fmt.Fprintln(a.stderr, "Check job", id, "before another push.")
		return a.failed(e)
	}
	return a.report(v.(*p.EditCommitReply).Result)
}
