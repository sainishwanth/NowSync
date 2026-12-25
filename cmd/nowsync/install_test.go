package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/nativehost"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

var releases struct {
	once sync.Once
	errs [2]error
}

// commitOf is the fictional commit of release major.
func commitOf(major int) string { return strings.Repeat(string(rune('0'+major)), 40) }

// release returns a downloaded program of version 1.0.0 or 2.0.0.
func release(t *testing.T, major int) string {
	t.Helper()
	binary(t) // makes the folder that TestMain deletes
	name := func(i int) string { return filepath.Join(built.dir, "release "+string(rune('1'+i))+".exe") }
	releases.once.Do(func() {
		var wg sync.WaitGroup
		for i := range releases.errs {
			wg.Go(func() {
				flags := "-X main.version=" + string(rune('1'+i)) + ".0.0 -X main.commit=" + commitOf(i+1)
				if out, e := exec.Command("go", "build", "-ldflags", flags, "-o", name(i), ".").CombinedOutput(); e != nil {
					releases.errs[i] = errors.New(string(out))
				}
			})
		}
		wg.Wait()
	})
	if e := releases.errs[major-1]; e != nil {
		t.Fatal(e)
	}
	return name(major - 1)
}

// homeFor is rootFor for tests that register browsers: on Windows it cleans the test keys.
func homeFor(t *testing.T) paths.Locations {
	t.Helper()
	l := rootFor(t)
	t.Cleanup(func() {
		if h, e := nativehost.New(); e == nil {
			for _, browser := range nativehost.Browsers {
				h.Remove(browser)
			}
		}
	})
	return l
}

func installs(t *testing.T, bin string, code int, args ...string) installReport {
	t.Helper()
	var r installReport
	out := tool(t, bin, code, append(append([]string{"install"}, args...), "--json")...)
	if e := json.Unmarshal([]byte(out), &r); e != nil {
		t.Fatal(e, out)
	}
	return r
}

func registered(t *testing.T, bin string) nativehost.Status {
	t.Helper()
	var list []nativehost.Status
	if e := json.Unmarshal([]byte(tool(t, bin, 0, "host", "status", "--browser", "chrome", "--json")), &list); e != nil {
		t.Fatal(e)
	}
	return list[0]
}

func TestParseInstall(t *testing.T) {
	for _, line := range []string{"install", "install --browser chrome --extension-id x --json", "install --repair --browser all", "install --rollback", "uninstall", "uninstall --force --json"} {
		if _, ok := parse(strings.Fields(line)); !ok {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{"install now", "install --browser firefox", "install --browser", "install --rollback --repair", "install --rollback --browser chrome", "install --rollback --extension-id x", "install --repair --repair", "install --force", "uninstall --browser chrome", "uninstall now"} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
}

func TestInstallCommand(t *testing.T) {
	first := release(t, 1)
	l := homeFor(t)
	r := installs(t, first, 0, "--browser", "chrome")
	if r.State != "installed" || r.Version != "1.0.0" || r.Program != filepath.Join(l.Dir, "program", filepath.Base(r.Program)) {
		t.Fatalf("%+v", r)
	}
	if s := registered(t, r.Program); s.State != nativehost.Installed || !slices.Equal(s.Extensions, []string{defaultExtension}) {
		t.Fatal("the browser does not start the installed copy", s)
	}
	if s := registered(t, first); s.State != nativehost.Outdated {
		t.Fatal("the browser starts the download", s)
	}
	out := tool(t, first, 0, "install", "--browser", "chrome", "--extension-id", extension)
	if !strings.Contains(out, "unchanged") || !strings.Contains(out, filepath.Dir(r.Program)) || !strings.Contains(out, "PATH") {
		t.Fatal(out)
	}
	installs(t, first, 0, "--browser", "chrome")
	if s := registered(t, r.Program); !slices.Equal(s.Extensions, []string{extension}) {
		t.Fatal("forgot the extension", s)
	}
	t.Setenv("PATH", filepath.Dir(r.Program)+string(os.PathListSeparator)+os.Getenv("PATH"))
	if out = tool(t, first, 0, "install", "--browser", "chrome"); strings.Contains(out, "PATH") {
		t.Fatal("asked for what is done", out)
	}
	tool(t, first, 2, "install", "--browser", "chrome", "--extension-id", "x")
}

func TestVersionNamesTheBuild(t *testing.T) {
	for _, x := range []struct{ bin, version, commit string }{{binary(t), "dev", ""}, {release(t, 1), "1.0.0", commitOf(1)}} {
		t.Run(x.version, func(t *testing.T) {
			rootFor(t)
			for code, command := range []string{"version", "doctor"} {
				text := tool(t, x.bin, code, command)
				if !strings.HasPrefix(text, "nowsync "+x.version) || strings.Contains(text, "commit") != (x.commit != "") || !strings.Contains(text, x.commit) {
					t.Error(command, text)
				}
				var got struct{ Version, Commit string }
				out := tool(t, x.bin, code, command, "--json")
				if e := json.Unmarshal([]byte(out), &got); e != nil || got.Version != x.version || got.Commit != x.commit {
					t.Error(command, e, out)
				}
			}
		})
	}
}

func TestInstallWithoutABrowser(t *testing.T) {
	first := release(t, 1)
	homeFor(t)
	if r := installs(t, first, 1); r.State != "installed" || len(r.Problems) != 1 {
		t.Fatalf("%+v", r)
	}
}

func TestUpdateCommand(t *testing.T) {
	first, second := release(t, 1), release(t, 2)
	l := homeFor(t)
	program := installs(t, first, 0, "--browser", "chrome").Program
	editor := neovim(t, program) // keeps the installed program running
	old, _ := l.Owner()
	r := installs(t, second, 0, "--browser", "chrome")
	if r.State != "updated" || r.Version != "2.0.0" || r.Previous != "1.0.0" {
		t.Fatalf("%+v", r)
	}
	<-editor.ended
	if now, _ := l.Owner(); old <= 0 || now == old {
		t.Fatal("the old service still runs", old, now)
	}
	if out := tool(t, program, 0, "version"); !strings.Contains(out, "2.0.0") {
		t.Fatal(out)
	}
	var d report
	if json.Unmarshal([]byte(tool(t, program, 1, "doctor", "--json")), &d) != nil || d.Service.Version != "2.0.0" {
		t.Fatal("wrong service", d.Service)
	}
	// The installed program can go back itself, while it is the one that runs.
	if r = installs(t, program, 0, "--rollback"); r.State != "rolled back" || r.Newer != "2.0.0" || r.Version != "1.0.0" || r.Previous != "2.0.0" {
		t.Fatalf("%+v", r)
	}
	if out := tool(t, program, 0, "version"); !strings.Contains(out, "1.0.0") {
		t.Fatal(out)
	}
	if s := registered(t, program); s.State != nativehost.Installed {
		t.Fatal(s)
	}
}

func TestRepairCommand(t *testing.T) {
	first := release(t, 1)
	homeFor(t)
	program := installs(t, first, 0, "--browser", "chrome").Program
	host := registered(t, program).Path
	if e := os.Remove(program); e != nil {
		t.Fatal(e)
	}
	if e := os.Remove(host); e != nil {
		t.Fatal(e)
	}
	if r := installs(t, first, 0, "--repair", "--browser", "chrome"); r.State != "repaired" {
		t.Fatalf("%+v", r)
	}
	if s := registered(t, program); s.State != nativehost.Installed {
		t.Fatal(s)
	}
	// A registration for another copy, with an extension that cannot exist.
	var m map[string]any
	if e := json.Unmarshal([]byte(fileText(t, host)), &m); e != nil {
		t.Fatal(e)
	}
	m["path"], m["allowed_origins"] = first, []string{"*"}
	b, e := json.Marshal(m)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(host, b, 0600); e != nil {
		t.Fatal(e)
	}
	if r := installs(t, program, 0, "--repair", "--browser", "chrome"); r.State != "unchanged" {
		t.Fatalf("%+v", r)
	}
	if s := registered(t, program); s.State != nativehost.Installed || !slices.Equal(s.Extensions, []string{defaultExtension}) {
		t.Fatal(s)
	}
	const foreign = `{"name":"com.nowsync.host","description":"another tool"}`
	if e := os.WriteFile(host, []byte(foreign), 0600); e != nil {
		t.Fatal(e)
	}
	r := installs(t, program, 1, "--repair", "--browser", "chrome")
	if len(r.Problems) != 1 || !strings.Contains(r.Problems[0], "another program") || fileText(t, host) != foreign {
		t.Fatalf("%+v", r)
	}
	if e := os.Remove(host); e != nil {
		t.Fatal(e)
	}
}

func TestUninstallCommand(t *testing.T) {
	first, second := release(t, 1), release(t, 2)
	l := homeFor(t)
	if out := tool(t, first, 0, "uninstall"); !strings.Contains(out, "not installed") {
		t.Fatal(out)
	}
	if _, e := os.Stat(l.Queue); !os.IsNotExist(e) {
		t.Fatal("created a database", e)
	}
	installs(t, first, 0, "--browser", "chrome")
	program := installs(t, second, 0, "--browser", "chrome").Program
	host := registered(t, program).Path
	tool(t, first, 0, "host", "install", "--browser", "edge", "--extension-id", extension)
	tool(t, program, 0, "config", "set", "default-editor", "neovim")
	tool(t, program, 0, "status", "--start")
	work := filepath.Join(l.Workspace, "acmedev", "Greeting.script.js")
	if e := os.MkdirAll(filepath.Dir(work), 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(work, []byte("// mine"), 0600); e != nil {
		t.Fatal(e)
	}
	temp := t.TempDir() // Windows moves the running program there.
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, temp)
	}
	out := tool(t, program, 0, "uninstall")
	for _, kept := range []string{l.Workspace, l.Queue, l.Config} {
		if _, e := os.Stat(kept); e != nil || !strings.Contains(out, kept) {
			t.Error("lost or not named", kept, e, out)
		}
	}
	for _, gone := range []string{filepath.Dir(program), host} {
		if _, e := os.Stat(gone); !os.IsNotExist(e) {
			t.Error("still there", gone, e)
		}
	}
	if fileText(t, work) != "// mine" {
		t.Error("changed a script")
	}
	if pid, _ := l.Owner(); pid != 0 {
		t.Error("the service still runs")
	}
	if out = tool(t, first, 0, "host", "status", "--browser", "edge"); !strings.Contains(out, "edge: installed") {
		t.Error("removed the registration of another copy", out)
	}
}

// unknownJob leaves a job behind whose update may have reached the instance.
func unknownJob(t *testing.T, l paths.Locations) {
	t.Helper()
	s, e := store.Open(l.Queue)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	target, e := domain.NewTarget(origin, "sys_script_include", sysID, "script")
	if e != nil {
		t.Fatal(e)
	}
	u := domain.Update{Target: target, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: "one", Base: "7", Value: domain.Freeze([]byte("// private"))}
	id, e := s.Stage("cli", u)
	if e != nil {
		t.Fatal(e)
	}
	j, e := s.Job(id)
	for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve} {
		if e == nil {
			j, e = s.Advance(id, j.State, j.Version, event)
		}
	}
	if e == nil {
		_, e = s.Dispatch(id, j.Version, func(domain.Update) error { return nil })
	}
	if e != nil {
		t.Fatal(e)
	}
}

func TestUninstallWaitsForUnresolvedJobs(t *testing.T) {
	first := release(t, 1)
	l := homeFor(t)
	program := installs(t, first, 0, "--browser", "chrome").Program
	unknownJob(t, l)
	out := tool(t, first, 9, "uninstall")
	if !strings.Contains(out, "job 1 (unknown)") || !strings.Contains(out, "--force") || strings.Contains(out, "private") {
		t.Fatal(out)
	}
	if s := registered(t, program); s.State != nativehost.Installed {
		t.Fatal("removed something", s)
	}
	tool(t, first, 0, "uninstall", "--force")
	if _, e := os.Stat(program); !os.IsNotExist(e) {
		t.Fatal("still there", e)
	}
	if out = tool(t, first, 0, "job", "1"); !strings.Contains(out, "unknown") {
		t.Fatal("lost the job", out)
	}
}

func TestUninstallRefusesWhenItCannotSeeTheJobs(t *testing.T) {
	first := release(t, 1)
	l := homeFor(t)
	program := installs(t, first, 0, "--browser", "chrome").Program
	if e := os.WriteFile(l.Queue, []byte("not a database"), 0600); e != nil {
		t.Fatal(e)
	}
	if out := tool(t, first, 9, "uninstall"); !strings.Contains(out, "--force") {
		t.Fatal(out)
	}
	if _, e := os.Stat(program); e != nil {
		t.Fatal(e)
	}
	tool(t, first, 0, "uninstall", "--force")
	if fileText(t, l.Queue) != "not a database" {
		t.Fatal("changed the database")
	}
}

func TestUnresolvedStates(t *testing.T) {
	var jobs []p.Job
	for _, state := range []string{"staged", "checking", "awaiting_approval", "ready", "dispatching", "verifying", "verified", "held", "conflict", "unknown", "rejected", "saved", "abandoned"} {
		jobs = append(jobs, p.Job{JobID: state, State: state})
	}
	if got := strings.Join(unresolved(jobs), " "); got != "job dispatching (dispatching) job verifying (verifying) job unknown (unknown)" {
		t.Fatal(got)
	}
}

// The extension's key fixes its ID, so nobody has to copy it for the unpacked build.
func TestDefaultExtension(t *testing.T) {
	var m struct{ Key []byte }
	if e := json.Unmarshal([]byte(fileText(t, filepath.Join("..", "..", "clients", "browser", "public", "manifest.json"))), &m); e != nil {
		t.Fatal(e)
	}
	sum := sha256.Sum256(m.Key)
	var id []byte
	for _, b := range sum[:16] {
		id = append(id, 'a'+b>>4, 'a'+b&15)
	}
	if string(id) != defaultExtension {
		t.Fatal(string(id))
	}
}

func TestDowngradeCommand(t *testing.T) {
	first, second := release(t, 1), release(t, 2)
	homeFor(t)
	installs(t, second, 0, "--browser", "chrome")
	if out := tool(t, first, 0, "install", "--browser", "chrome"); !strings.Contains(out, "older than 2.0.0") {
		t.Fatal(out)
	}
	if out := tool(t, second, 0, "install", "--browser", "chrome"); strings.Contains(out, "older than") {
		t.Fatal(out)
	}
}
