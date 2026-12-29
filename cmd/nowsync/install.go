package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/install"
	"github.com/sainishwanth/NowSync/internal/nativehost"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// defaultExtension follows from the key in clients/browser/public/manifest.json.
const defaultExtension = "fkkjlbnipecgbggiglbjmjhidjjemmgp"

var extensionID = regexp.MustCompile("^[a-p]{32}$")

type installReport struct {
	install.Change
	Program  string              `json:"program"`
	Hosts    []nativehost.Status `json:"hosts,omitempty"`
	Path     string              `json:"path,omitempty"` // what to do about PATH
	Problems []string            `json:"problems,omitempty"`
}

func (a app) install() int {
	if a.extensionID != "" && !extensionID.MatchString(a.extensionID) {
		return a.fail(errors.New("an extension ID has 32 letters from a to p"), 2)
	}
	f, e := install.New()
	if e != nil {
		return a.fail(e, 1)
	}
	self, e := os.Executable()
	if e != nil {
		return a.fail(errors.New("cannot locate nowsync executable"), 1)
	}
	var unstopped error
	stop := func() error { unstopped = stopService(); return unstopped }
	r := installReport{Program: f.Program()}
	switch a.action {
	case "rollback":
		// The installer calls this before it stops or replaces anything.
		r.Change, e = f.Rollback(func() error {
			if e := a.readsMarks(f); e != nil {
				return e
			}
			return stop()
		})
	case "repair":
		r.Change, e = f.Repair(self, version, stop)
	default:
		r.Change, e = f.Install(self, version, stop)
	}
	if unstopped != nil {
		return a.failed(unstopped)
	}
	if e != nil {
		return a.fail(e, 1)
	}
	// A browser or an editor may have started the old service again in between.
	if r.State != install.Unchanged {
		if e = stopService(); e != nil {
			r.Problems = append(r.Problems, "the service of the earlier program may still run ("+explain(e)+"); run nowsync stop")
		}
	}
	if a.action != "rollback" {
		a.register(&r)
	}
	r.Path = pathAdvice(f)
	code := a.print(r, r.text())
	if len(r.Problems) > 0 {
		return 1
	}
	return code
}

// readsMarks refuses to go back to a program that would refuse the settings, and with them
// every command and push. Listing the settings changes nothing, and only that program itself
// knows for sure what it can read.
func (a app) readsMarks(f *install.Folder) error {
	c, e := config.Load(a.places.Config)
	if e != nil || len(c.NotProduction) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, f.Previous(), "config", "list")
	cmd.WaitDelay = time.Second
	if cmd.Run() == nil {
		return nil
	}
	text := "Rollback to " + f.PreviousVersion() + " stopped. That version cannot read settings with an instance marked as not production. Nothing was changed.\nRemove each mark, then try again:"
	for _, origin := range slices.Sorted(maps.Keys(c.NotProduction)) {
		text += "\n  nowsync push not-production " + origin + " --remove"
	}
	return errors.New(text)
}

// stopService also waits for a service that is still starting.
func stopService() error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for {
		switch e := client.Stop(ctx); e {
		case nil, client.ErrStopped:
			return nil
		case client.ErrStarting:
			select {
			case <-ctx.Done():
				return e
			case <-time.After(50 * time.Millisecond):
			}
		default:
			return e
		}
	}
}

// register lets the installed program register itself, because a host is always
// registered for the program that does it.
func (a app) register(r *installReport) {
	h, e := nativehost.New()
	if e != nil {
		r.Problems = append(r.Problems, e.Error())
		return
	}
	found := false
	for _, browser := range nativehost.Browsers {
		if a.browser != browser && (a.browser != "all" || !h.Detected(browser)) {
			continue
		}
		found = true
		s := h.Status(browser)
		if s.State != nativehost.Foreign {
			s, e = a.registerWith(r.Program, s)
			if e != nil {
				r.Problems = append(r.Problems, browser+": "+e.Error())
				continue
			}
		} else {
			r.Problems = append(r.Problems, "another program owns the "+browser+" registration at "+s.Path+"; it was left alone")
		}
		r.Hosts = append(r.Hosts, s)
	}
	if !found {
		r.Problems = append(r.Problems, "no supported browser was found; name one with --browser")
	}
}

func (a app) registerWith(program string, s nativehost.Status) (nativehost.Status, error) {
	args := []string{"host", "install", "--browser", s.Browser, "--json"}
	id := a.extensionID
	damaged := func(id string) bool { return !extensionID.MatchString(id) }
	if id == "" && (len(s.Extensions) == 0 || slices.ContainsFunc(s.Extensions, damaged)) {
		id = defaultExtension
	}
	if id != "" {
		args = append(args, "--extension-id", id)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, args...)
	cmd.WaitDelay = time.Second
	out, e := cmd.Output()
	var failed *exec.ExitError
	var problem struct{ Error string }
	if errors.As(e, &failed) && json.Unmarshal(failed.Stderr, &problem) == nil && problem.Error != "" {
		return s, errors.New(problem.Error)
	}
	var list []nativehost.Status
	if e != nil || json.Unmarshal(out, &list) != nil || len(list) != 1 {
		return s, errors.New("the installed program could not register itself")
	}
	return list[0], nil
}

// pathAdvice is empty when typing nowsync already starts the installed program.
func pathAdvice(f *install.Folder) string {
	// On Windows the lookup starts in the current folder, unlike PowerShell. That
	// is often the unpacked folder, which hides what PATH really starts.
	os.Setenv("NoDefaultCurrentDirectoryInExePath", "1")
	found, _ := exec.LookPath("nowsync")
	a, e := os.Stat(found)
	b, e2 := os.Stat(f.Program())
	if e == nil && e2 == nil && os.SameFile(a, b) {
		return ""
	}
	text := "To type nowsync anywhere, add this folder to the front of your PATH: " + f.Dir
	if runtime.GOOS == "windows" {
		text += "\n  Settings > System > About > Advanced system settings > Environment Variables > Path"
	} else {
		dir := "'" + strings.ReplaceAll(f.Dir, "'", `'\''`) + "'"
		text += "\n  bash, zsh: export PATH=" + dir + `:"$PATH"` + "\n  fish:      fish_add_path --move " + dir
	}
	if found != "" {
		text += "\nFor now, nowsync starts " + found
	}
	return text
}

func (r installReport) text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "nowsync %s: %s\nProgram: %s", r.Version, r.State, r.Program)
	if r.Newer != "" {
		fmt.Fprintf(&b, "\nThis version is older than %s, which it replaced. An older nowsync may be unable to open the database; check with nowsync doctor", r.Newer)
	}
	if r.Previous != "" {
		fmt.Fprintf(&b, "\nPrevious version: %s (nowsync install --rollback)", r.Previous)
	}
	for _, h := range r.Hosts {
		fmt.Fprintf(&b, "\nHost for %s: %s %s", h.Browser, h.State, strings.Join(h.Extensions, " "))
	}
	for _, problem := range r.Problems {
		b.WriteString("\nProblem: " + problem)
	}
	if r.Path != "" {
		b.WriteString("\n" + r.Path)
	}
	return b.String()
}

type uninstallReport struct {
	State string `json:"state"`
	install.Removed
	Hosts   []string `json:"hosts,omitempty"`   // browsers that no longer start nowsync
	Foreign []string `json:"foreign,omitempty"` // registrations of other programs
	Kept    struct {
		Workspace string `json:"workspace"`
		Queue     string `json:"queue"`
		Config    string `json:"config"`
	} `json:"kept"`
}

func (a app) uninstall() int {
	f, e := install.New()
	if e != nil {
		return a.fail(e, 1)
	}
	h, e := nativehost.New()
	if e != nil {
		return a.fail(e, 1)
	}
	r := uninstallReport{State: "uninstalled"}
	r.Kept.Workspace, r.Kept.Queue, r.Kept.Config = a.places.Workspace, a.places.Queue, a.places.Config
	if settings, e := config.Load(a.places.Config); e == nil && settings.Workspace != "" {
		r.Kept.Workspace = settings.Workspace
	}
	for _, browser := range nativehost.Browsers {
		s := h.Status(browser)
		if s.State == nativehost.Foreign {
			r.Foreign = append(r.Foreign, browser+": "+s.Path)
		} else if starts(s.Path, f.Program()) {
			r.Hosts = append(r.Hosts, browser)
		}
	}
	if _, e = os.Stat(f.Dir); os.IsNotExist(e) && len(r.Hosts) == 0 {
		r.State = "not installed"
		return a.print(r, r.text())
	}
	if !a.force {
		if e = a.checkJobs(); e != nil {
			return a.fail(fmt.Errorf("nothing was removed: %w. To uninstall anyway use --force; it keeps the jobs", e), 9)
		}
	}
	if e = stopService(); e != nil {
		return a.failed(e)
	}
	for _, browser := range r.Hosts {
		if e = h.Remove(browser); e != nil {
			return a.fail(e, 1)
		}
	}
	r.Removed = f.Remove()
	// A browser or an editor may have started the service again in between.
	if e = stopService(); e != nil {
		return a.failed(e)
	}
	code := a.print(r, r.text())
	if len(r.Left) > 0 {
		return 1
	}
	return code
}

// starts reports whether a host manifest names this program. The program may be
// missing, so the folders are compared, not the files.
func starts(manifest, program string) bool {
	b, e := os.ReadFile(manifest)
	var m struct{ Path string }
	if e != nil || json.Unmarshal(b, &m) != nil {
		return false
	}
	place := func(file string) string {
		if dir, e := filepath.EvalSymlinks(filepath.Dir(file)); e == nil {
			return filepath.Join(dir, filepath.Base(file))
		}
		return filepath.Clean(file)
	}
	x, y := place(m.Path), place(program)
	return x == y || runtime.GOOS == "windows" && strings.EqualFold(x, y)
}

// checkJobs refuses while an update may be on its way to an instance.
func (a app) checkJobs() error {
	_, e := os.Stat(a.places.Queue)
	if pid, _ := a.places.Owner(); pid == 0 && os.IsNotExist(e) {
		return nil // Asking the service would create the database.
	}
	ctx := context.Background()
	c, e := client.Connect(ctx)
	if e != nil {
		return fmt.Errorf("the jobs cannot be checked (%s)", explain(e))
	}
	defer c.Close()
	v, e := c.PushCall(ctx, "job.list", p.JobListParams{})
	if e != nil {
		return fmt.Errorf("the jobs cannot be checked (%s)", explain(e))
	}
	if open := unresolved(v.(*p.JobListReply).Result.Jobs); open != nil {
		return errors.New(strings.Join(open, ", ") + " may still change or have changed the instance; check with nowsync job reconcile <id>")
	}
	return nil
}

func unresolved(jobs []p.Job) []string {
	var open []string
	for _, j := range jobs {
		if j.State == "dispatching" || j.State == "verifying" || j.State == "unknown" {
			open = append(open, "job "+j.JobID+" ("+j.State+")")
		}
	}
	return open
}

func (r uninstallReport) text() string {
	var b strings.Builder
	b.WriteString("nowsync: " + r.State)
	if len(r.Hosts) > 0 {
		b.WriteString("\nNo longer registered in: " + strings.Join(r.Hosts, ", "))
	}
	for _, s := range r.Foreign {
		b.WriteString("\nLeft alone, belongs to another program: " + s)
	}
	for _, s := range r.Left {
		b.WriteString("\nLeft alone, changed since it was installed or cannot be removed: " + s)
	}
	for _, s := range r.Moved {
		b.WriteString("\nStill running, delete it later: " + s)
	}
	fmt.Fprintf(&b, "\nYour data was not touched:\n  Workspace: %s\n  Queue and history: %s\n  Settings: %s", r.Kept.Workspace, r.Kept.Queue, r.Kept.Config)
	return b.String()
}
