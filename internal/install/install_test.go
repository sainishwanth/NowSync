package install

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// folderFor uses text files as programs: each one holds the version it reports.
func folderFor(t *testing.T) *Folder {
	t.Helper()
	return &Folder{
		Dir: filepath.Join(t.TempDir(), "a 字", "program"),
		report: func(file string) (build, error) {
			b, err := os.ReadFile(file)
			version := strings.TrimSpace(string(b))
			return build{Version: version, Commit: "commit of " + version}, err
		},
		rename:   os.Rename,
		remove:   os.Remove,
		computer: runtime.GOOS + "/" + runtime.GOARCH,
	}
}

func program(t *testing.T, text string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "download")
	if err := os.WriteFile(file, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	return file
}

func proceed() error { return nil }

func holds(t *testing.T, file, want string) {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil || string(b) != want {
		t.Fatalf("%s holds %q, want %q (%v)", filepath.Base(file), b, want, err)
	}
}

// only checks that nothing else was left in the folder.
func only(t *testing.T, f *Folder, names ...string) {
	t.Helper()
	entries, err := os.ReadDir(f.Dir)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, entry := range entries {
		got = append(got, entry.Name())
	}
	if len(got) != len(names) {
		t.Fatal("folder holds", got, "want", names)
	}
	for _, name := range names {
		if _, err = os.Lstat(filepath.Join(f.Dir, name)); err != nil {
			t.Fatal("folder holds", got, "want", names)
		}
	}
}

func TestInstallIntoAnEmptyFolder(t *testing.T) {
	f := folderFor(t)
	c, err := f.Install(program(t, "1"), "1", proceed)
	if err != nil || c != (Change{State: Installed, Version: "1"}) {
		t.Fatal(c, err)
	}
	holds(t, f.Program(), "1")
	info, err := os.Stat(f.Program())
	if err != nil || info.Mode().Perm()&0100 == 0 && filepath.Ext(f.Program()) != ".exe" {
		t.Fatal("not executable", info.Mode())
	}
	only(t, f, filepath.Base(f.Program()), recordName)
}

func TestAnOlderVersionIsNamed(t *testing.T) {
	for _, x := range []struct{ from, to, newer string }{
		{"1.10.0", "1.9.3", "1.10.0"},
		{"1.9.3", "1.10.0", ""},
		{"1.0.0", "dev", ""}, // nobody can tell which is newer
		{"dev", "1.0.0", ""},
	} {
		f := folderFor(t)
		installed(t, f, x.from)
		c, err := f.Install(program(t, x.to), x.to, proceed)
		if err != nil || c != (Change{State: Updated, Version: x.to, Previous: x.from, Newer: x.newer}) {
			t.Error(x, c, err)
		}
	}
	f := folderFor(t)
	installed(t, f, "2.0.0")
	if err := os.WriteFile(f.Program(), []byte("damaged"), 0700); err != nil {
		t.Fatal(err)
	}
	if c, err := f.Repair(program(t, "1.0.0"), "1.0.0", proceed); err != nil || c.State != Repaired || c.Newer != "2.0.0" {
		t.Error("repair", c, err)
	}
}

func TestAPackageForAnotherSystemIsRefused(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	f.computer = "darwin/other"
	stop := func() error { t.Error("stopped the service"); return nil }
	for name, put := range map[string]func(string, string, func() error) (Change, error){"install": f.Install, "repair": f.Repair} {
		_, err := put(program(t, "2"), "2", stop)
		if err == nil || !strings.Contains(err.Error(), runtime.GOOS+"-"+runtime.GOARCH) || !strings.Contains(err.Error(), "darwin-other") {
			t.Error(name, err)
		}
	}
	holds(t, f.Program(), "1")
	only(t, f, filepath.Base(f.Program()), recordName)
}

func TestTheRecordNamesTheCommit(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	r := f.load()
	if r.Program.Commit != "commit of 2" || r.Previous.Commit != "commit of 1" {
		t.Fatalf("%+v", r)
	}
	if _, err := f.Rollback(proceed); err != nil {
		t.Fatal(err)
	}
	if r = f.load(); r.Program.Commit != "commit of 1" || r.Previous.Commit != "commit of 2" {
		t.Fatalf("after rollback %+v", r)
	}
}

func installed(t *testing.T, f *Folder, versions ...string) {
	t.Helper()
	for _, version := range versions {
		if _, err := f.Install(program(t, version), version, proceed); err != nil {
			t.Fatal(err)
		}
	}
}

func TestUpdateKeepsThePreviousProgram(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	c, err := f.Install(program(t, "3"), "3", func() error {
		holds(t, f.Program(), "2") // still complete while the service stops
		return nil
	})
	if err != nil || c != (Change{State: Updated, Version: "3", Previous: "2"}) {
		t.Fatal(c, err)
	}
	holds(t, f.Program(), "3")
	holds(t, f.Previous(), "2")
	only(t, f, filepath.Base(f.Program()), filepath.Base(f.Previous()), recordName)
}

func TestUpdateStopsWhenTheServiceDoesNot(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	busy := errors.New("still running")
	if _, err := f.Install(program(t, "2"), "2", func() error { return busy }); err != busy {
		t.Fatal(err)
	}
	holds(t, f.Program(), "1")
	only(t, f, filepath.Base(f.Program()), recordName)
}

func TestAProgramThatFailsItsCheckIsTakenBack(t *testing.T) {
	f := folderFor(t)
	if _, err := f.Install(program(t, "broken"), "1", proceed); err == nil {
		t.Fatal("installed a broken program")
	}
	only(t, f)
	installed(t, f, "1", "2")
	if _, err := f.Install(program(t, "broken"), "3", proceed); err == nil || !strings.Contains(err.Error(), "put back") {
		t.Fatal(err)
	}
	holds(t, f.Program(), "2")
	holds(t, f.Previous(), "1")
	only(t, f, filepath.Base(f.Program()), filepath.Base(f.Previous()), recordName)
	// The record still belongs to what is there.
	if c, err := f.Install(program(t, "2"), "2", proceed); err != nil || c.State != Unchanged {
		t.Fatal(c, err)
	}
}

// running makes files behave like programs that run on Windows: they can be
// moved, but neither replaced nor deleted.
func running(f *Folder, files ...string) (end func()) {
	busy := map[string]bool{}
	for _, file := range files {
		busy[file] = true
	}
	f.rename = func(from, to string) error {
		if busy[to] {
			return os.ErrPermission
		}
		err := os.Rename(from, to)
		if err == nil && busy[from] {
			delete(busy, from)
			busy[to] = true
		}
		return err
	}
	f.remove = func(file string) error {
		if busy[file] {
			return os.ErrPermission
		}
		return os.Remove(file)
	}
	return func() { clear(busy) }
}

func TestARunningProgramIsMovedAside(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	end := running(f, f.Program(), f.Previous())
	installed(t, f, "3")
	holds(t, f.Program(), "3")
	holds(t, f.Previous(), "2")
	// Both old programs still run. The next update clears them away.
	end()
	installed(t, f, "4")
	holds(t, f.Previous(), "3")
	only(t, f, filepath.Base(f.Program()), filepath.Base(f.Previous()), recordName)
}

func TestAFailedReplacementLeavesTheRunningProgram(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	running(f, f.Program())
	move := f.rename
	f.rename = func(from, to string) error {
		if b, _ := os.ReadFile(from); to == f.Program() && string(b) == "2" {
			return os.ErrPermission
		}
		return move(from, to)
	}
	if _, err := f.Install(program(t, "2"), "2", proceed); err == nil {
		t.Fatal("claimed an update")
	}
	holds(t, f.Program(), "1")
}

func TestTheOnlyOldProgramIsNeverDeleted(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	first := true
	f.rename = func(from, to string) error { // Only moving the program away works.
		if from == f.Program() && first {
			first = false
			return os.Rename(from, to)
		}
		return os.ErrPermission
	}
	if _, err := f.Install(program(t, "2"), "2", proceed); err == nil {
		t.Fatal("claimed an update")
	}
	entries, _ := os.ReadDir(f.Dir)
	for _, entry := range entries {
		if b, _ := os.ReadFile(filepath.Join(f.Dir, entry.Name())); string(b) == "1" {
			return
		}
	}
	t.Fatal("lost the program")
}

func TestAnUpdateThatCannotKeepThePreviousProgramSaysSo(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	f.rename = func(from, to string) error {
		if to == f.Previous() {
			return os.ErrPermission
		}
		return os.Rename(from, to)
	}
	if _, err := f.Install(program(t, "2"), "2", proceed); err == nil || !strings.Contains(err.Error(), "updated, but") {
		t.Fatal(err)
	}
	if c, err := f.Install(program(t, "2"), "2", proceed); err != nil || c != (Change{State: Unchanged, Version: "2"}) {
		t.Fatal("the record is wrong", c, err)
	}
}

func TestRollback(t *testing.T) {
	f := folderFor(t)
	if _, err := f.Rollback(proceed); err == nil {
		t.Fatal("rolled back nothing")
	}
	installed(t, f, "1")
	if _, err := f.Rollback(proceed); err == nil {
		t.Fatal("rolled back the first program")
	}
	installed(t, f, "2")
	for _, want := range [][2]string{{"1", "2"}, {"2", "1"}} {
		c, err := f.Rollback(proceed)
		if err != nil || c != (Change{State: RolledBack, Version: want[0], Previous: want[1]}) {
			t.Fatal(c, err)
		}
		holds(t, f.Program(), want[0])
		holds(t, f.Previous(), want[1])
	}
	if err := os.WriteFile(f.Previous(), []byte("changed"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Rollback(proceed); err == nil {
		t.Fatal("went back to a changed program")
	}
	holds(t, f.Program(), "2")
}

func TestRepair(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	download := program(t, "2")
	if c, err := f.Repair(download, "2", proceed); err != nil || c != (Change{State: Unchanged, Version: "2", Previous: "1"}) {
		t.Fatal(c, err)
	}
	for name, harm := range map[string]func() error{
		"missing":       func() error { return os.Remove(f.Program()) },
		"changed":       func() error { return os.WriteFile(f.Program(), []byte("other"), 0700) },
		"without words": func() error { return os.Remove(filepath.Join(f.Dir, recordName)) },
	} {
		t.Run(name, func(t *testing.T) {
			if err := harm(); err != nil {
				t.Fatal(err)
			}
			if c, err := f.Repair(download, "2", proceed); err != nil || c.State != Repaired || c.Version != "2" {
				t.Fatal(c, err)
			}
			holds(t, f.Program(), "2")
			holds(t, f.Previous(), "1") // never the damaged one
			if c, err := f.Repair(download, "2", proceed); err != nil || c.State != Unchanged {
				t.Fatal("still damaged", c, err)
			}
		})
	}
}

func TestRepairKeepsAnIntactProgramOfAnotherVersion(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	if c, err := f.Repair(program(t, "2"), "2", proceed); err != nil || c.State != Unchanged || c.Version != "1" {
		t.Fatal(c, err)
	}
}

func TestAChangedProgramCannotRepairItself(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	if err := os.WriteFile(f.Program(), []byte("other"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Repair(f.Program(), "other", proceed); err == nil || !strings.Contains(err.Error(), "downloaded") {
		t.Fatal(err)
	}
}

func TestRemove(t *testing.T) {
	f := folderFor(t)
	if r := f.Remove(); r.Moved != nil || r.Left != nil {
		t.Fatal("found something in no folder", r)
	}
	installed(t, f, "1", "2")
	if r := f.Remove(); r.Moved != nil || r.Left != nil {
		t.Fatal(r)
	}
	if _, err := os.Stat(f.Dir); !os.IsNotExist(err) {
		t.Fatal("left the folder", err)
	}
}

func TestRemoveLeavesWhatItDidNotPutThere(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	note := filepath.Join(f.Dir, "note.txt")
	for _, file := range []string{note, f.Previous()} {
		if err := os.WriteFile(file, []byte("mine"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if r := f.Remove(); r.Moved != nil || !slices.Equal(r.Left, []string{f.Previous()}) {
		t.Fatal(r)
	}
	holds(t, note, "mine")
	only(t, f, "note.txt", filepath.Base(f.Previous()))
}

func TestRemoveLeavesWhatItCannotRead(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1")
	if err := os.Mkdir(f.Previous(), 0700); err != nil {
		t.Fatal(err)
	}
	if r := f.Remove(); !slices.Equal(r.Left, []string{f.Previous()}) {
		t.Fatal(r)
	}
	only(t, f, filepath.Base(f.Previous()))
}

func TestRemoveMovesARunningProgramAway(t *testing.T) {
	temp := t.TempDir()
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		t.Setenv(name, temp)
	}
	f := folderFor(t)
	installed(t, f, "1", "2")
	running(f, f.Program())
	r := f.Remove()
	if len(r.Moved) != 1 || filepath.Dir(r.Moved[0]) != filepath.Clean(temp) || r.Left != nil {
		t.Fatal(r)
	}
	holds(t, r.Moved[0], "2")
	if _, err := os.Stat(f.Dir); !os.IsNotExist(err) {
		t.Fatal("left the folder", err)
	}
}

func TestReport(t *testing.T) {
	if os.Getenv("NOWSYNC_ROOT") == "" {
		t.Setenv("NOWSYNC_ROOT", t.TempDir())
	}
	f, err := New()
	if err != nil {
		t.Fatal(err)
	}
	if f.Dir != filepath.Join(os.Getenv("NOWSYNC_ROOT"), "program") {
		t.Fatal("left the private root", f.Dir)
	}
	// cmd/nowsync tests the check with real programs that pass it.
	if _, err = f.Install(program(t, "not a program"), "1", proceed); err == nil {
		t.Fatal("started a text file")
	}
	only(t, f)
}

func TestDefaultFolder(t *testing.T) {
	home := t.TempDir()
	t.Setenv("NOWSYNC_ROOT", "")
	for _, name := range []string{"HOME", "USERPROFILE", "LocalAppData"} {
		t.Setenv(name, home)
	}
	t.Setenv("XDG_DATA_HOME", "relative")
	f, err := New()
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"windows": filepath.Join("Programs", "NowSync"),
		"darwin":  filepath.Join("Library", "Application Support", "NowSync", "program"),
		"linux":   filepath.Join(".local", "share", "nowsync"),
	}[runtime.GOOS]
	if f.Dir != filepath.Join(home, want) {
		t.Fatal(f.Dir)
	}
}

func TestTheSameProgramIsNotReplaced(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1", "2")
	c, err := f.Install(program(t, "2"), "2", func() error { t.Error("stopped the service"); return nil })
	if err != nil || c != (Change{State: Unchanged, Version: "2", Previous: "1"}) {
		t.Fatal(c, err)
	}
	holds(t, f.Previous(), "1")
}

func TestForeignExecutableBeforeReplacement(t *testing.T) {
	f := folderFor(t)
	target := "linux"
	if runtime.GOOS == target {
		target = "windows"
	}
	file := filepath.Join(t.TempDir(), "download")
	src := file + ".go"
	if err := os.WriteFile(src, []byte("package main; func main() {}"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "build", "-o", file, src)
	cmd.Env = append(os.Environ(), "GOOS="+target, "GOARCH=amd64", "CGO_ENABLED=0")
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	_, err := f.Install(file, "1", func() error { t.Fatal("stopped service for a foreign executable"); return nil })
	if err == nil || !strings.Contains(err.Error(), target+"-amd64") {
		t.Fatal(err)
	}
}

func TestNativeProcessor(t *testing.T) {
	for name, want := range map[string]string{"x86_64": "linux/amd64", "aarch64": "linux/arm64", "unknown": "linux/" + runtime.GOARCH} {
		if got := linuxComputer(name); got != want {
			t.Error(name, got, want)
		}
	}
}

func TestRollbackNamesNewerVersion(t *testing.T) {
	f := folderFor(t)
	installed(t, f, "1.0.0", "2.0.0")
	if c, err := f.Rollback(proceed); err != nil || c.Newer != "2.0.0" {
		t.Error(c, err)
	}
}
