package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/diff"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"io"
	"os"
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
	typed, person := keyboard()
	if !person {
		fmt.Fprintln(a.stderr, "Non-interactive use requires --yes")
		return false
	}
	fmt.Fprint(a.stderr, "Continue? [y/N] ")
	answer, e := bufio.NewReader(typed).ReadString('\n')
	return e == nil && strings.EqualFold(strings.TrimSpace(answer), "y")
}

var instanceOrigin = config.Instance

func (a app) setPush() int {
	origin := a.args[0]
	if !instanceOrigin.MatchString(origin) {
		fmt.Fprintln(a.stderr, "Invalid instance origin")
		return 2
	}
	enable := a.action == "enable"
	c, e := config.Load(a.places.Config)
	if e != nil {
		return a.fail(e, 1)
	}
	if enable {
		if a.blockedByProduction(origin, c) {
			return a.fail(errors.New("Push not enabled. NowSync treats "+origin+" as production.\nFor a known development or test instance, first run: nowsync push not-production "+origin), 9)
		}
		if _, e := fmt.Fprintf(a.out, "Enable checked push for %[1]s? An overlapping change between the last read and update can be overwritten. The revision check can only detect overlap afterwards. While NowSync treats an instance as production, it stays read-only unless you mark it with nowsync push not-production %[1]s\nEvery push is checked again.\n", origin); e != nil || !a.confirm() {
			return 9
		}
	}
	var s config.Push
	code, marked := 1, c.NotProduction[origin] != ""
	_, e = config.Update(a.places.Config, func(c *config.Config) error {
		if enable && marked && c.NotProduction[origin] == "" {
			code = 9
			return errors.New("Push not enabled. The mark of " + origin + " as not production was removed while the question was open. Nothing was changed.")
		}
		if c.Push == nil {
			c.Push = map[string]config.Push{}
		}
		s = c.Push[origin]
		s.Enabled = enable
		c.Push[origin] = s
		return nil
	})
	if e != nil {
		return a.fail(e, code)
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

// movedText says that the record changed and this field has the text of the base. The last
// change is all that the instance names, also when there were several.
func movedText(m p.RecordMoved, now string) string {
	text := "The record changed: revision " + m.FromRevision + ", now " + now + ". This field on the instance matches your base exactly."
	if m.UpdatedBy == nil && m.UpdatedOn == nil {
		return text
	}
	text += " Last change"
	if m.UpdatedBy != nil {
		text += " by " + *m.UpdatedBy
	}
	if m.UpdatedOn != nil {
		text += " on " + *m.UpdatedOn + " UTC"
	}
	return text + "."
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
	statement := ""
	if r.NotProductionSince != nil {
		statement = marked(*r.NotProductionSince) + "\n"
	}
	if r.RecordMoved != nil {
		statement += movedText(*r.RecordMoved, r.RemoteRevision) + "\n"
	}
	_, e = fmt.Fprintf(a.out, "Checked push %s %s/%s.%s revision %s\nUser: %s %s\nScope: %s\nUpdate set: %s\nTreat as production: %t\n%s%s", r.Job.Origin, r.Job.Table, r.Job.RecordID, r.Job.Field, r.RemoteRevision, r.User.Name, r.User.ID, scope, set, r.Production, statement, diff.Readable("server "+r.RemoteRevision, path, r.Remote, r.Local))
	if e != nil {
		return 1
	}
	if r.ReviewID == nil || len(r.Preconditions) > 0 {
		return a.report(r.Job)
	}
	allowed := pushable(r)
	// The question goes to stderr. Whoever answers it there must see the mark there too.
	if statement != "" && !a.yes && !terminal(a.out) {
		fmt.Fprint(a.stderr, statement)
	}
	if !allowed || !a.confirm() {
		if _, e = call("edit.cancel", p.EditCancelParams{JobID: id}); e != nil {
			return a.failed(e)
		}
		if !allowed {
			return a.fail(&p.Refusal{Data: p.ErrorData{Outcome: "production"}}, 9)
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
