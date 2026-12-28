package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/diff"
	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/nativehost"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/relay"
)

func (a app) open(ctx context.Context, c *client.Client) int {
	t, e := domain.NewTarget(a.args[0], a.table, a.args[1], a.field)
	if e != nil {
		return a.fail(errors.New("use an origin like https://example.service-now.com and a sys_id with 32 characters"), 2)
	}
	r := t.QueueKey()
	got, e := c.Open(ctx, p.FieldOpenParams{Origin: r.Origin, Table: r.Table, RecordID: r.SysID, Field: t.Field()})
	if e != nil {
		return a.failed(e)
	}
	text := got.Path
	if got.State == "local_changes" {
		text += "\nYour local edits were kept; compare them with: nowsync diff"
	}
	editor := "the editor"
	if got.Editor != nil {
		editor = *got.Editor
	}
	switch got.Route {
	case "delivered":
		text += "\nOpened in " + editor
	case "launched":
		text += "\nStarting " + editor
	case "choose":
		text += "\nNo default editor is set; choose one with: nowsync config set default-editor " + strings.Join(config.Editors, "|")
	case "not_configured":
		text += "\n" + editor + " is not running; to start it from here use: nowsync config set editor." + editor + " <program> {file}"
	case "not_found":
		text += "\nThe program for " + editor + " was not found; check: nowsync config get editor." + editor
	case "no_answer":
		text += "\n" + editor + " did not confirm that it opened the file"
	}
	return a.print(got, text)
}

// absolute makes a file independent of the service's working directory.
func (a app) absolute() (string, error) { return filepath.Abs(a.args[0]) }

func keptBecause(cause *string) string {
	if cause != nil && *cause == "unsaved" {
		return "an editor has unsaved edits"
	}
	if cause != nil && *cause == "no_answer" {
		return "an editor did not say whether it has unsaved edits"
	}
	return "the file has local edits"
}

func (a app) refresh(ctx context.Context, c *client.Client) int {
	file, e := a.absolute()
	if e != nil {
		return a.fail(e, 1)
	}
	got, e := c.Refresh(ctx, file)
	if e != nil {
		return a.failed(e)
	}
	if got.State != "local_changes" {
		return a.print(got, fmt.Sprintf("%s: %s (revision %s)", got.State, got.Path, got.Revision))
	}
	why := keptBecause(got.Cause)
	server := "The server version has not changed."
	if got.RemoteChanged {
		server = "The server has a newer version; compare with: nowsync diff"
	}
	a.print(got, fmt.Sprintf("kept: %s (%s)\n%s", got.Path, why, server))
	return 1
}

func (a app) diff(ctx context.Context, c *client.Client) int {
	file, e := a.absolute()
	if e != nil {
		return a.fail(e, 9)
	}
	if a.id != "" || a.with != "" {
		return a.compare(ctx, c, file)
	}
	got, e := c.Diff(ctx, file)
	if e != nil {
		return a.diffFailed(e)
	}
	return a.showDiff(got, "server (revision "+got.RemoteRevision+")", got.Path, got.Remote, got.Local)
}

func (a app) compare(ctx context.Context, c *client.Client, file string) int {
	q, side := p.FieldCompareParams{Path: file}, a.with
	if a.id != "" {
		q.HistoryID, side = &a.id, "history "+a.id
	} else {
		q.Origin = &a.with
	}
	got, e := c.Compare(ctx, q)
	var refusal *p.Refusal
	if errors.As(e, &refusal) {
		return a.failed(&notCompared{side, e})
	}
	if e != nil {
		return a.diffFailed(e)
	}
	other := got.OtherOrigin + " (revision " + got.OtherRevision + ")"
	if got.History != nil {
		other = "history " + got.History.ID + " (saved " + got.History.SavedAt + ", revision " + got.OtherRevision + ")"
	}
	local := got.Path + " (" + got.Origin + ", base revision " + got.Revision + ")"
	return a.showDiff(got, other, local, got.Other, got.Local)
}

// diffFailed keeps exit code 1 for versions that differ.
func (a app) diffFailed(e error) int {
	if e == client.ErrRPC || e == client.ErrEndpoint {
		return a.fail(e, 9)
	}
	return a.failed(e)
}

func (a app) showDiff(got any, oldName, newName, before, after string) int {
	// Redirected, the exact bytes are a patch.
	compare := diff.Unified
	if terminal(a.out) {
		compare = diff.Readable
	}
	text := compare(oldName, newName, before, after)
	if a.json {
		if a.print(got, "") != 0 {
			return 9
		}
	} else if _, e := io.WriteString(a.out, text); e != nil {
		return 9
	}
	if text != "" {
		return 1
	}
	return 0
}

func (a app) discard(ctx context.Context, c *client.Client) int {
	if a.export != "" {
		text, e := c.Export(ctx, a.id)
		if e != nil {
			return a.failed(e)
		}
		if e = export(a.export, text); e != nil {
			return a.fail(errors.New("the job was kept: cannot create "+a.export+"; choose a new file"), 1)
		}
	}
	if e := c.Discard(ctx, a.id); e != nil {
		// Only this answer proves that the job still has its text.
		var refusal *p.Refusal
		if a.export != "" && errors.As(e, &refusal) && refusal.Data.Outcome == "job_active" {
			os.Remove(a.export)
		}
		return a.failed(e)
	}
	human := "Job " + a.id + ": discarded"
	if a.export != "" {
		human += ", text saved to " + a.export
	}
	return a.print(map[string]string{"jobId": a.id, "state": "discarded"}, human)
}

func (a app) exportJob(ctx context.Context, c *client.Client) int {
	text, e := c.Export(ctx, a.id)
	if e != nil {
		return a.failed(e)
	}
	if e = export(a.export, text); e != nil {
		return a.fail(errors.New("cannot create "+a.export+"; choose a new file"), 1)
	}
	return a.print(map[string]string{"jobId": a.id, "file": a.export}, "Job "+a.id+": text saved to "+a.export)
}

func (a app) cancel(ctx context.Context, c *client.Client) int {
	v, e := c.PushCall(ctx, "edit.cancel", p.EditCancelParams{JobID: a.id})
	if e != nil {
		return a.failed(e)
	}
	j := v.(*p.EditCancelReply).Result
	human := "Job " + a.id + ": cancelled, nothing was sent. The file has the same text."
	if j.State != "discarded" {
		human = "Job " + a.id + ": " + j.State + ", nothing was sent. Only this job has its text: save it with nowsync job export " + a.id +
			" <FILE>, or delete it with nowsync job discard " + a.id
	}
	return a.print(j, human)
}

// abandon asks first, because nobody can tell what the instance did with the text.
func (a app) abandon(ctx context.Context, c *client.Client) int {
	state, e := c.Job(ctx, a.id)
	if e == nil && state != "unknown" && state != "dispatching" && state != "verifying" {
		e = &p.Refusal{Data: p.ErrorData{Outcome: "wrong_state"}}
	}
	if e != nil {
		return a.failed(e)
	}
	fmt.Fprintf(a.stderr, `The instance never confirmed the push of job %s. Its text may already be on the instance, or may still arrive.
Giving up sends nothing and undoes nothing. To find out more instead, run nowsync job reconcile %[1]s.
The record can be pushed again then; that push compares with the text on the instance first. The job keeps its text until you discard it.
`, a.id)
	if !a.confirm() {
		return 9
	}
	v, e := c.PushCall(ctx, "job.abandon", p.JobAbandonParams{JobID: a.id})
	if e != nil {
		return a.failed(e)
	}
	return a.print(v.(*p.JobAbandonReply).Result, "Job "+a.id+": abandoned, its result stays unknown")
}

// export never replaces a file, and the text is on disk before the job is deleted.
func export(file, text string) error {
	f, e := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	_, e = f.WriteString(text)
	if e = errors.Join(e, f.Sync(), f.Close()); e != nil {
		os.Remove(file)
	}
	return e
}

func (a app) stop() int {
	switch e := client.Stop(context.Background()); e {
	case nil:
		return a.print(map[string]string{"state": "stopped"}, "nowsync stopped")
	case client.ErrStopped:
		return a.print(map[string]string{"state": "stopped"}, "nowsync is not running")
	default:
		return a.failed(e)
	}
}

func dial() (net.Conn, error) { return client.Dial(context.Background()) }

func (a app) connect() int {
	if e := relay.Run(relay.Lines(os.Stdin, a.out), dial); e != nil {
		return a.failed(e)
	}
	return 0
}

func (a app) nativeHost() int {
	h, e := nativehost.New()
	if e != nil {
		return a.fail(e, 1)
	}
	if !h.Allows(a.args[0]) {
		return a.fail(errors.New("this extension is not registered; run nowsync host status --browser all"), 4)
	}
	if e = relay.Run(relay.Native(os.Stdin, a.out), dial); e == relay.ErrHello {
		return a.fail(e, 1)
	} else if e != nil {
		return a.failed(e)
	}
	return 0
}

func (a app) config() int {
	c, e := config.Load(a.places.Config)
	if e != nil {
		return a.fail(fmt.Errorf("%w; correct or delete %s", e, a.places.Config), 1)
	}
	if a.action != "list" && !slices.Contains(config.Keys, a.args[0]) {
		return a.fail(errors.New("unknown setting; use "+strings.Join(config.Keys, ", ")), 2)
	}
	switch a.action {
	case "set":
		if e = c.Set(a.args[0], a.args[1:]); e != nil {
			return a.fail(e, 1)
		}
		if config.Save(a.places.Config, c) != nil {
			return a.fail(errors.New("cannot write "+a.places.Config), 1)
		}
		return a.print(c, line(c, a.args[0]))
	case "get":
		return a.print(append([]string{}, c.Get(a.args[0])...), line(c, a.args[0]))
	}
	lines := []string{"# " + a.places.Config}
	for _, key := range config.Keys {
		lines = append(lines, line(c, key))
	}
	return a.print(c, strings.Join(lines, "\n"))
}

func line(c config.Config, key string) string {
	var values []string
	for _, v := range c.Get(key) {
		values = append(values, strconv.Quote(v))
	}
	if values == nil {
		return key + ": default"
	}
	return key + ": " + strings.Join(values, " ")
}

func (a app) host() int {
	h, e := nativehost.New()
	if e != nil {
		return a.fail(e, 1)
	}
	browsers := []string{a.browser}
	if a.browser == "all" {
		browsers = nativehost.Browsers
	}
	var list []nativehost.Status
	var lines []string
	code := 0
	for _, browser := range browsers {
		// "all" means the browsers this user has, not folders for the others.
		if a.browser == "all" && a.action == "install" && !h.Detected(browser) {
			continue
		}
		s := h.Status(browser)
		switch a.action {
		case "install":
			s, e = h.Install(browser, a.extensionID)
		case "remove":
			if e = h.Remove(browser); e == nil {
				s = h.Status(browser)
			}
		}
		if e != nil {
			code = a.fail(fmt.Errorf("%s: %w", browser, e), 1)
			continue
		}
		list = append(list, s)
		lines = append(lines, strings.TrimSpace(fmt.Sprintf("%s: %s %s\n  %s", s.Browser, s.State, strings.Join(s.Extensions, " "), s.Path)))
	}
	if len(list) == 0 {
		if code == 0 {
			code = a.fail(errors.New("no supported browser was found; name one with --browser"), 1)
		}
		return code
	}
	return max(code, a.print(list, strings.Join(lines, "\n")))
}
