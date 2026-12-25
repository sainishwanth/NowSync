package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// texts are stored and compared byte for byte.
var texts = map[string]string{
	"empty":            "",
	"lf":               "a\nb\n",
	"crlf":             "a\r\nb\r\n",
	"cr":               "a\rb\r",
	"mixed":            "a\r\nb\nc\rd",
	"no final newline": "a\nb",
	"only newline":     "\n",
	"bom":              "\ufeffa\n",
	"composed":         "caf\u00e9",
	"decomposed":       "cafe\u0301",
	"other planes":     "😀 𠮷\u2028\u2029\u200d\n",
	"control":          "a\x00\x1a\x7fb",
	"spaces":           " \t a \t \n\n\n",
}

func TestExactTexts(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "0", "first"), clean).Projection)
	for name, base := range texts {
		got := f.write(t, remote(idA, "Greeting", "1", base), clean)
		if content(t, file) != base || got.State != Updated {
			t.Fatal("not exact: ", name, got.State)
		}
		f.reopen(t)
		p := want2(f, t, file)
		// Every difference is a local change, also one that editors do not show.
		for other, text := range texts {
			edit(t, file, text)
			want := Modified
			if text == base {
				want = Synced
			}
			if local, state, err := f.Local(p); err != nil || state != want || local != domain.Freeze([]byte(text)) {
				t.Fatal("compared loosely: ", name, other, state, err)
			}
		}
		edit(t, file, base)
	}
}

func TestEmptyIsNotMissing(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
	edit(t, file, "")
	if local, state, err := f.Local(want2(f, t, file)); err != nil || state != Modified || local != (domain.Snapshot{}) {
		t.Fatal("an emptied file is an edit: ", state, err)
	}
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != LocalChanges || content(t, file) != "" {
		t.Fatal("overwrote an emptied file: ", got.State)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if _, state, err := f.Local(want2(f, t, file)); err != nil || state != Missing {
		t.Fatal("a deleted file is not an empty edit: ", state, err)
	}
	// The other way round: the script on the instance is empty.
	if got := f.write(t, remote(idA, "Greeting", "9", ""), clean); got.State != Created || content(t, file) != "" {
		t.Fatal("empty script: ", got.State)
	}
	if _, state, err := f.Local(want2(f, t, file)); err != nil || state != Synced {
		t.Fatal(state, err)
	}
}

func TestSameDisplayName(t *testing.T) {
	f := setup(t)
	// Names that become equal, and IDs that start equal.
	names := map[string]string{
		idA:                                "Größe",
		"22222222222222222222222222222222": "Grüße",
		"22222222333333333333333333333333": "GRÜßE",
	}
	files := map[string]string{}
	for range 2 {
		for id, name := range names {
			got := f.write(t, remote(id, name, "1", id), clean)
			file := File(got.Projection)
			if files[id] != "" && files[id] != file {
				t.Fatal("a file moved: ", files[id], file)
			}
			files[id] = file
		}
	}
	seen := map[string]bool{}
	for id, file := range files {
		if seen[strings.ToLower(file)] {
			t.Fatal("two records in one file: ", file)
		}
		seen[strings.ToLower(file)] = true
		if p, err := f.Resolve(file); err != nil || p.Target.QueueKey().SysID != id || content(t, file) != id {
			t.Fatal("another record's text: ", file, err)
		}
	}
}

// After Save As the new file belongs to no record, also when only its case differs.
func TestSaveAsIsAnotherFile(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "1", "one"), clean).Projection)
	other := f.path("GREETING.script.js")
	if _, err := os.Stat(other); err == nil {
		// This disk ignores case, so it is the same file.
		if p, err := f.Resolve(other); err != nil || File(p) != file {
			t.Fatal("not found by its other spelling: ", err)
		}
		return
	}
	edit(t, other, "one")
	if _, err := f.Resolve(other); !errors.Is(err, domain.NotInWorkspace) {
		t.Fatal("took another file for the record: ", err)
	}
}

func TestReservedNames(t *testing.T) {
	f := setup(t)
	for i, name := range []string{"CON", "nul", "Aux.b", "COM1", "lpt9 ", "PRN."} {
		id := strings.Repeat(string(rune('a'+i)), 32)
		r := remote(id, name, "1", name)
		r.Scope = name
		file := File(f.write(t, r, clean).Projection)
		rel, err := filepath.Rel(f.root, file)
		if err != nil {
			t.Fatal(err)
		}
		for part := range strings.SplitSeq(filepath.ToSlash(rel), "/") {
			if reserved(part) || strings.TrimRight(part, " .") != part {
				t.Error("Windows refuses ", part)
			}
		}
		if content(t, file) != name {
			t.Error("wrong text in ", rel)
		}
	}
}

// Longer than the 260 characters that Windows once allowed.
func TestLongPath(t *testing.T) {
	f := setup(t)
	root, err := Root(filepath.Join(f.root, strings.Repeat("d", 100), strings.Repeat("e", 100)))
	if err != nil {
		t.Fatal(err)
	}
	f.root = root
	var files []string
	for _, id := range []string{idA, idB} {
		r := remote(id, strings.Repeat("n", 300), "1", id)
		r.Scope = strings.Repeat("s", 300)
		file := File(f.write(t, r, clean).Projection)
		r.Revision, r.Text = "2", domain.Freeze([]byte("next "+id))
		if got := f.write(t, r, clean); got.State != Updated || len(file) < 400 {
			t.Fatal(got.State, len(file))
		}
		files = append(files, file)
	}
	for i, id := range []string{idA, idB} {
		if p, err := f.Resolve(files[i]); err != nil || p.Target.QueueKey().SysID != id || content(t, files[i]) != "next "+id {
			t.Fatal("long names mixed up: ", err)
		}
	}
}

// locked runs fn while the system refuses access to the file or its folder.
func locked(t *testing.T, path string, mode os.FileMode, fn func()) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("covered by TestFileInUse on Windows")
	}
	if os.Geteuid() == 0 {
		t.Skip("root ignores file permissions")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(path, info.Mode().Perm())
	fn()
}

func TestLockedFile(t *testing.T) {
	f := setup(t)
	known := f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection
	file := File(known)
	refused := func() {
		if _, err := f.Write(f.root, remote(idA, "Greeting", "8", "two"), clean); !errors.Is(err, domain.FileUnavailable) {
			t.Error("wrote a locked file: ", err)
		}
	}
	locked(t, file, 0, func() {
		refused()
		if _, state, err := f.Local(known); !errors.Is(err, domain.FileUnavailable) {
			t.Error("a locked file is neither missing nor unchanged: ", state, err)
		}
	})
	locked(t, filepath.Dir(file), 0500, refused)
	if p := want2(f, t, file); content(t, file) != "one" || p.Revision != "7" || p.Base != domain.Freeze([]byte("one")) {
		t.Fatal("moved the base of a file that was not written: ", p.Revision)
	}
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Updated || content(t, file) != "two" {
		t.Fatal("still locked: ", got.State)
	}
	if entries, _ := os.ReadDir(filepath.Dir(file)); len(entries) != 1 {
		t.Fatal("left temporary files: ", entries)
	}
}

func TestLockedFirstWrite(t *testing.T) {
	f := setup(t)
	locked(t, f.root, 0500, func() {
		if _, err := f.Write(f.root, remote(idA, "Greeting", "7", "one"), clean); !errors.Is(err, domain.FileUnavailable) {
			t.Error("wrote into a locked folder: ", err)
		}
	})
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Created || content(t, File(got.Projection)) != "two" {
		t.Fatal("still locked: ", got.State)
	}
}

// Taking the version of the instance replaces an edit, so the edit has to survive a crash.
func TestCrashWhileReplacingAnEdit(t *testing.T) {
	for _, step := range []string{"staged", "renamed"} {
		t.Run(step, func(t *testing.T) {
			f := setup(t)
			file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
			edit(t, file, "mine")
			p := want2(f, t, file)
			f.boundary = func(at string) {
				if at == step {
					panic("crash")
				}
			}
			func() {
				defer func() { recover() }()
				f.Rebase(p, domain.Freeze([]byte("mine")), domain.Freeze([]byte("two")), "8", true)
				t.Error("survived")
			}()
			f.reopen(t)
			list, err := f.store.History(p.ID)
			if err != nil || len(list) != 1 {
				t.Fatal("no copy of the edit: ", len(list), err)
			}
			if text, err := f.store.HistoryText(p.ID, list[0].ID); err != nil || text != "mine" {
				t.Fatal("wrong copy: ", err)
			}
			want, revision := "mine", "7"
			if step == "renamed" {
				want, revision = "two", "8"
			}
			if p = want2(f, t, file); content(t, file) != want || p.Revision != revision {
				t.Fatal("file and base disagree: ", p.Revision)
			}
		})
	}
}
