// Package install keeps one copy of nowsync, and the one before it, in a folder of the user.
package install

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/sainishwanth/NowSync/internal/paths"
)

const recordName = "install.json"

const (
	Installed  = "installed"
	Updated    = "updated"
	Unchanged  = "unchanged"
	RolledBack = "rolled back"
	Repaired   = "repaired"
)

type Change struct {
	State    string `json:"state"`
	Version  string `json:"version"`
	Previous string `json:"previous,omitempty"`
	Newer    string `json:"newer,omitempty"` // the version that an older one replaced
}

type Folder struct {
	Dir      string
	report   func(file string) (build, error)
	rename   func(from, to string) error
	remove   func(file string) error
	computer string // system/processor, also when it runs a program for another one
}

// New uses the program folder of this user, or a folder below NOWSYNC_ROOT when that is set.
func New() (*Folder, error) {
	f := &Folder{report: report, rename: os.Rename, remove: os.Remove, computer: computer()}
	if root := os.Getenv("NOWSYNC_ROOT"); root != "" {
		f.Dir = filepath.Join(root, "program")
		return f, nil
	}
	if runtime.GOOS == "windows" {
		local, err := os.UserCacheDir()
		f.Dir = filepath.Join(local, "Programs", "NowSync")
		return f, err
	}
	home, err := os.UserHomeDir()
	if runtime.GOOS == "darwin" {
		f.Dir = filepath.Join(home, "Library", "Application Support", "NowSync", "program")
		return f, err
	}
	data := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(data) {
		data = filepath.Join(home, ".local", "share")
	}
	f.Dir = filepath.Join(data, "nowsync")
	return f, err
}

// report asks a program for its version. A virus scanner can delay a new program.
func report(file string) (build, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, file, "version", "--json")
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	var answer build
	if err == nil {
		err = json.Unmarshal(out, &answer)
	}
	return answer, err
}

func executable(name string) string {
	if runtime.GOOS == "windows" {
		return name + ".exe"
	}
	return name
}

func (f *Folder) Program() string { return filepath.Join(f.Dir, executable("nowsync")) }

func (f *Folder) Previous() string { return filepath.Join(f.Dir, executable("nowsync-previous")) }

// PreviousVersion is the version that Rollback would go back to.
func (f *Folder) PreviousVersion() string { return f.load().Previous.Version }

// build identifies a program that was put here.
type build struct {
	Version string `json:"version"`
	Commit  string `json:"commit,omitempty"`
	SHA256  string `json:"sha256"`
}

// is reports whether file is this build, unchanged. A file that cannot be read never is.
func (b build) is(file string) bool { return b.SHA256 != "" && sumOf(file) == b.SHA256 }

type record struct {
	Program  build `json:"program"`
	Previous build `json:"previous,omitzero"`
}

// load treats a record that cannot be read as none: nothing then counts as put here.
func (f *Folder) load() record {
	var r record
	b, err := os.ReadFile(filepath.Join(f.Dir, recordName))
	if err != nil || json.Unmarshal(b, &r) != nil {
		return record{}
	}
	return r
}

func (f *Folder) save(r record) error {
	b, err := json.MarshalIndent(r, "", "  ")
	if err == nil {
		err = paths.WriteFile(filepath.Join(f.Dir, recordName), append(b, '\n'))
	}
	if err != nil {
		return errors.New("cannot write in " + f.Dir)
	}
	return nil
}

// Install puts a copy of source here. It calls stop when the new program is
// ready, before it takes the place of the old one.
func (f *Folder) Install(source, version string, stop func() error) (Change, error) {
	if err := f.suits(source); err != nil {
		return Change{}, err
	}
	r := f.load()
	if r.Program.is(source) && f.intact(r) {
		return Change{State: Unchanged, Version: r.Program.Version, Previous: r.Previous.Version}, nil
	}
	c, err := f.put(source, version, r, stop)
	c.State = Installed
	if c.Previous != "" {
		c.State = Updated
	}
	return c, err
}

type Removed struct {
	Moved []string `json:"moved,omitempty"` // still running, so only moved out of the way
	Left  []string `json:"left,omitempty"`  // not what was put here, or impossible to remove
}

// Remove deletes the programs that were put here, and the folder when nothing else is in it.
func (f *Folder) Remove() Removed {
	var done Removed
	entries, _ := os.ReadDir(f.Dir)
	r := f.load()
	for _, entry := range entries {
		file := filepath.Join(f.Dir, entry.Name())
		switch {
		case file == f.Program() && !r.Program.is(file), file == f.Previous() && !r.Previous.is(file):
			done.Left = append(done.Left, file)
			continue
		case file != f.Program() && file != f.Previous() && !strings.HasPrefix(entry.Name(), aside):
			continue
		}
		if f.remove(file) == nil {
			continue
		}
		if moved := f.moveAway(file); moved != "" {
			done.Moved = append(done.Moved, moved)
		} else {
			done.Left = append(done.Left, file)
		}
	}
	os.Remove(filepath.Join(f.Dir, recordName))
	os.Remove(f.Dir) // fails when something is left
	return done
}

// moveAway is for Windows, where a running program, such as the one that is
// uninstalling, cannot be deleted. The temporary folder is on the same drive.
func (f *Folder) moveAway(file string) string {
	room, err := os.CreateTemp("", executable(aside+"*"))
	if err != nil {
		return ""
	}
	room.Close()
	if f.rename(file, room.Name()) != nil {
		os.Remove(room.Name())
		return ""
	}
	return room.Name()
}

// Repair puts a copy of source here only when the program is missing or damaged.
func (f *Folder) Repair(source, version string, stop func() error) (Change, error) {
	if err := f.suits(source); err != nil {
		return Change{}, err
	}
	r := f.load()
	if f.intact(r) {
		return Change{State: Unchanged, Version: r.Program.Version, Previous: r.Previous.Version}, nil
	}
	if a, err := os.Stat(source); err == nil {
		if b, err := os.Stat(f.Program()); err == nil && os.SameFile(a, b) {
			return Change{}, errors.New("this program itself was changed; run install --repair with a nowsync that you downloaded")
		}
	}
	c, err := f.put(source, version, r, stop)
	c.State = Repaired
	return c, err
}

// Rollback exchanges the program and the previous one.
func (f *Folder) Rollback(stop func() error) (Change, error) {
	r := f.load()
	if !r.Previous.is(f.Previous()) {
		return Change{}, errors.New("there is no unchanged earlier program in " + f.Dir)
	}
	if err := f.suits(f.Previous()); err != nil {
		return Change{}, err
	}
	c, err := f.put(f.Previous(), r.Previous.Version, r, stop)
	c.State = RolledBack
	return c, err
}

func (f *Folder) intact(r record) bool {
	if !r.Program.is(f.Program()) {
		return false
	}
	reported, err := f.report(f.Program())
	return err == nil && reported.Version == r.Program.Version
}

// put replaces the program and keeps the old one as the previous program.
func (f *Folder) put(source, version string, r record, stop func() error) (Change, error) {
	next, sum, err := f.stage(source)
	if err != nil {
		return Change{}, err
	}
	defer f.remove(next)
	var backup, old string
	var reported build
	if _, err = os.Lstat(f.Program()); err == nil {
		if backup, old, err = f.stage(f.Program()); err != nil {
			return Change{}, err
		}
	}
	if err = stop(); err == nil {
		if f.replace(next, f.Program()) != nil {
			err = errors.New("cannot replace " + f.Program())
		} else if reported, err = f.report(f.Program()); err != nil || reported.Version != version {
			return Change{}, f.takeBack(backup)
		}
	}
	if err != nil {
		f.remove(backup)
		return Change{}, err
	}
	// Only a program that is still as it was put here is worth going back to.
	var kept error
	if backup != "" && old == r.Program.SHA256 {
		if f.replace(backup, f.Previous()) == nil {
			r.Previous = r.Program
		} else {
			kept = errors.New("nowsync was updated, but the program before it could not be kept")
		}
	}
	replaced := newer(r.Program.Version, version)
	r.Program = build{version, reported.Commit, sum}
	f.clear()
	return Change{Version: version, Previous: r.Previous.Version, Newer: replaced}, errors.Join(f.save(r), kept)
}

func (f *Folder) takeBack(backup string) error {
	const problem = "the replacement does not start or reports another version; "
	if backup == "" {
		if f.remove(f.Program()) != nil {
			return errors.New(problem + "delete " + f.Program())
		}
		return errors.New(problem + "it was removed again")
	}
	if f.replace(backup, f.Program()) != nil {
		return errors.New(problem + "the program before it could not be put back and is at " + backup)
	}
	return errors.New(problem + "the program before it was put back")
}

// aside is the start of the names of programs that wait for their turn or their end.
const aside = "nowsync-old-"

// replace is one step, except that Windows does not replace a program while it
// runs. It does let it move, so that one makes room and goes away later.
func (f *Folder) replace(from, to string) error {
	if f.rename(from, to) == nil {
		return nil
	}
	room, err := os.CreateTemp(f.Dir, executable(aside+"*"))
	if err != nil {
		return err
	}
	room.Close()
	if err = f.rename(to, room.Name()); err != nil {
		f.remove(room.Name())
		return err
	}
	if err = f.rename(from, to); err != nil {
		return errors.Join(err, f.rename(room.Name(), to))
	}
	f.remove(room.Name())
	return nil
}

// clear deletes programs that were still running when they were replaced.
func (f *Folder) clear() {
	entries, _ := os.ReadDir(f.Dir)
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), aside) {
			f.remove(filepath.Join(f.Dir, entry.Name()))
		}
	}
}

func sumOf(file string) string {
	in, err := os.Open(file)
	if err != nil {
		return ""
	}
	defer in.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, in); err != nil {
		return ""
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// stage copies a program next to its final place, so that a rename can finish the job.
func (f *Folder) stage(source string) (file, sum string, err error) {
	in, err := os.Open(source)
	if err != nil {
		return "", "", errors.New("cannot read " + source)
	}
	defer in.Close()
	failed := errors.New("cannot write in " + f.Dir)
	if os.MkdirAll(f.Dir, 0700) != nil {
		return "", "", failed
	}
	out, err := os.CreateTemp(f.Dir, executable(aside+"*"))
	if err != nil {
		return "", "", failed
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(out, hash), in)
	if errors.Join(err, out.Sync(), out.Close(), os.Chmod(out.Name(), 0700)) != nil {
		os.Remove(out.Name())
		return "", "", failed
	}
	return out.Name(), hex.EncodeToString(hash.Sum(nil)), nil
}
