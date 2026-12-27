package workspace

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"unicode"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/store"
)

// Written from Microsoft's naming rules, not from reserved().
var device = regexp.MustCompile(`(?i)^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[0-9¹²³]) *(\..*)?$`)

func windowsLegal(element string) bool {
	return element != "" && element != "." && element != ".." && len(element) <= 255 &&
		!strings.ContainsAny(element, `<>:"/\|?*`) && !strings.ContainsFunc(element, unicode.IsControl) &&
		!strings.HasSuffix(element, " ") && !strings.HasSuffix(element, ".") && !device.MatchString(element)
}

const plain = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ._-"

var longDevice = "con." + strings.Repeat("a", maxName-4)

func FuzzSafeName(f *testing.F) {
	for _, name := range []string{
		"", "Greeting", ".", "..", "../../etc/passwd", `..\..\x`, "C:\\x", " . hidden . ", "a\x00b", "naïve", "字", "\xff",
		"CON", "con.txt", "CON .x", "com1", "LPT9.a.b", "CONIN$", "COM¹", "_CON", longDevice,
		"/abs", "a<b>c:d\"e|f?g*h", "line\r\n\x00", "Größe", "\xff\xfe", "Greeting-11111111", ".nowsync-1.tmp",
		"CON" + strings.Repeat(" ", maxName) + "x", strings.Repeat("a", 200), strings.Repeat("a", maxName-1) + ".b", strings.Repeat(".", 90),
	} {
		f.Add(name)
	}
	f.Fuzz(func(t *testing.T, name string) {
		got := safe(name)
		if !windowsLegal(got) {
			t.Fatalf("not legal on Windows: %q", got)
		}
		if len(got) > maxName {
			t.Fatal("too long:", len(got))
		}
		if strings.Trim(got, plain) != "" || strings.HasPrefix(got, ".") || strings.HasPrefix(got, " ") {
			t.Fatalf("not portable or hidden: %q", got)
		}
		usable := name != "" && len(name) <= maxName && strings.Trim(name, plain) == "" && strings.Trim(name, " .") == name && !device.MatchString(name)
		if usable && got != name {
			t.Fatalf("changed a usable name: %q to %q", name, got)
		}
	})
}

// FuzzWrite opens four records whose names, scopes and host come from the
// instance, built so that their paths are likely to collide.
func FuzzWrite(f *testing.F) {
	id1, id2 := strings.Repeat("1", 32), strings.Repeat("1", 8)+strings.Repeat("2", 24)
	f.Add("Greeting", "x_acme_app", "greeting", "X_ACME_APP", "acmedev.service-now.com", uint8(0), uint8(1), false)
	f.Add("Greeting", "global", "Greeting-11111111", "global", "acmedev.service-now.com", uint8(0), uint8(2), true)
	f.Add("Greeting-"+id1, "global", "Greeting-11111111", "global", "acmedev.service-now.com", uint8(3), uint8(3), true)
	f.Add("../../..", "..", "a/b\\c", `C:\x`, "con.service-now.com", uint8(3), uint8(4), false)
	f.Add("CON", "NUL", longDevice, "com1", "lpt1", uint8(5), uint8(1), false)
	f.Add("Greeting", "global", "Greeting", "global", "acmedev.service-now.com:8443", uint8(1), uint8(0), true)
	f.Add("n", "s", "n", "s", strings.Repeat("a", 63)+"."+strings.Repeat("b", 63), uint8(2), uint8(3), true)
	f.Add("a.script", "s", "a", "s", "nul.example", uint8(4), uint8(5), true)
	f.Add("", "", ".nowsync-1.tmp", " . ", strings.Repeat("a", 63)+".service-now.com", uint8(2), uint8(0), false)
	f.Add(strings.Repeat("字", 200), strings.Repeat("s", 200), strings.Repeat("n", 200), "\x00", "a.b", uint8(1), uint8(1), false)

	// One database for many runs, renewed now and then: it lists every root.
	var shared *store.Store
	var runs int
	state := f.TempDir()
	f.Cleanup(func() {
		if shared != nil {
			shared.Close()
		}
	})

	f.Fuzz(func(t *testing.T, name1, scope1, name2, scope2, host string, kind3, kind4 uint8, sameText bool) {
		if runs%100 == 0 {
			if shared != nil {
				shared.Close()
				os.RemoveAll(filepath.Join(state, "db"))
			}
			var err error
			if shared, err = store.Open(filepath.Join(state, "db", "queue.db")); err != nil {
				t.Fatal(err)
			}
		}
		runs++
		w := New(shared)
		outer, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		root, err := Root(filepath.Join(outer, "work"))
		if err != nil {
			t.Fatal(err)
		}

		origin := "https://" + host
		if _, err := domain.NewTarget(origin, "sys_script_include", id1, "script"); err != nil {
			origin = "https://acmedev.service-now.com"
		}
		target := func(origin, table, id, field string) domain.Target {
			got, err := domain.NewTarget(origin, table, id, field)
			if err != nil {
				t.Fatal(err)
			}
			return got
		}
		// Clones of an instance share record IDs.
		variant := func(kind uint8) domain.Target {
			switch kind % 6 {
			case 0:
				return target("https://acmedev", "sys_script_include", id1, "script")
			case 1:
				return target("https://acmedev.service-now.com:8443", "sys_script_include", id1, "script")
			case 2:
				return target(origin, "sys_script", id1, "script")
			case 3:
				return target(origin, "sp_widget", id1, "script")
			case 4:
				return target(origin, "sp_widget", id1, "template")
			}
			return target(origin, "sp_widget", id1, "css")
		}
		records := []Remote{
			{Target: target(origin, "sys_script_include", id1, "script"), Name: name1, Scope: scope1},
			{Target: target(origin, "sys_script_include", id2, "script"), Name: name2, Scope: scope2},
			{Target: variant(kind3), Name: name2, Scope: scope1},
			{Target: variant(kind4), Name: name1, Scope: scope2},
		}

		files := map[domain.Target]string{}
		texts := map[domain.Target]domain.Snapshot{}
		for i, r := range records {
			if _, seen := files[r.Target]; seen {
				continue
			}
			text := "record"
			if !sameText {
				text = strings.Repeat("record", i+1)
			}
			r.Revision, r.Text, r.Principal = "1", domain.Freeze([]byte(text)), "dev"
			got, err := w.Write(root, r, clean)
			if err != nil {
				// Only names that other records hold may stop an open.
				if err != domain.FileUnavailable || len(files) < 3 {
					t.Fatal("could not open record", i, err)
				}
				continue
			}
			if got.State != Created && !(sameText && got.State == Unchanged) {
				t.Fatal("unexpected state", got.State)
			}
			file := File(got.Projection)
			rel, err := filepath.Rel(root, file)
			if err != nil || !filepath.IsLocal(rel) {
				t.Fatalf("outside the workspace: %q", file)
			}
			elements := strings.Split(got.Projection.Path, "/")
			if len(elements) != 4 {
				t.Fatalf("unexpected depth: %q", got.Projection.Path)
			}
			for _, element := range elements {
				if !windowsLegal(element) || strings.HasPrefix(element, ".") {
					t.Fatalf("unusable element %q", element)
				}
			}
			for other, path := range files {
				if strings.EqualFold(path, file) {
					t.Fatalf("%v and %v share %q", other.QueueKey(), r.Target.QueueKey(), file)
				}
			}
			files[r.Target], texts[r.Target] = file, r.Text

			// Opened again under another name, it stays where it is.
			r.Name, r.Scope = "renamed", "moved"
			if again, err := w.Write(root, r, clean); err != nil || File(again.Projection) != file || again.State != Unchanged {
				t.Fatal("record moved or changed", err)
			}
		}

		for target, file := range files {
			b, err := os.ReadFile(file)
			if err != nil || domain.Freeze(b) != texts[target] {
				t.Fatal("a file lost its text", err)
			}
			p, err := w.Resolve(file)
			if err != nil || p.Target != target {
				t.Fatal("file does not lead back to its record", err)
			}
			if local, state, err := w.Local(p); err != nil || state != Synced || local != texts[target] {
				t.Fatal("file does not count as synced", state, err)
			}
		}
		found := 0
		err = filepath.WalkDir(outer, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			found++
			for _, file := range files {
				// The walk names a folder as it was created, which differs in case on Windows and macOS.
				if strings.EqualFold(file, path) {
					return nil
				}
			}
			t.Errorf("stray file %q", path)
			return nil
		})
		if err != nil || found != len(files) {
			t.Fatal("unexpected number of files", found, err)
		}
	})
}
