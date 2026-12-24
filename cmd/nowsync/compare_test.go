package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const second = "https://acmedevtest.service-now.com"

func onSecond(s string) string { return strings.ReplaceAll(s, origin, second) }

// opened returns a file with a local edit and the browser it came from.
func opened(t *testing.T, bin string) (*talker, string) {
	t.Helper()
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := chrome(t, bin)
	file := b.ask("field.open", strings.Replace(openInNeovim, "neovim", "none", 1)).(*p.FieldOpenReply).Result.Path
	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	return b, file
}

// requests returns the methods the service has sent to this client so far.
func (c *talker) requests() (list []string) {
	for {
		select {
		case got := <-c.seen:
			name, _, _ := strings.Cut(got, " ")
			list = append(list, name)
		default:
			return list
		}
	}
}

func noDiff(t *testing.T, out string) {
	t.Helper()
	for _, mark := range []string{"---", "+++", "@@", "// "} {
		if strings.Contains(out, mark) {
			t.Fatal("looks like a diff:", out)
		}
	}
}

func TestDiffHistory(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	b, file := opened(t, bin)
	noDiff(t, tool(t, bin, 9, "diff", file, "--history", "1"))

	// Taking the server version saves the local one.
	b.answer("provider.read", stored("8", "// two\r\n"))
	tool(t, bin, 0, "conflict", file, "--keep", "remote")
	id, savedAt, _ := strings.Cut(strings.TrimSpace(tool(t, bin, 0, "history", file)), " ")
	savedAt, _, _ = strings.Cut(savedAt, " ")
	b.requests()

	out := tool(t, bin, 1, "diff", file, "--history", id)
	want := "--- history " + id + " (saved " + savedAt + ", revision 7)\n+++ " + file + " (" + origin + ", base revision 8)\n@@ -1 +1 @@\n-// mine\r\n+// two\r\n"
	if out != want || !regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$`).MatchString(savedAt) {
		t.Fatalf("got\n%s\nwant\n%s", out, want)
	}
	var r p.FieldCompareResult
	if e := json.Unmarshal([]byte(tool(t, bin, 1, "diff", file, "--history", id, "--json")), &r); e != nil || r.History == nil || r.History.ID != id || r.History.SavedAt != savedAt || r.Other != "// mine\r\n" {
		t.Fatalf("%+v %v", r, e)
	}
	if list := b.requests(); len(list) != 0 {
		t.Fatal("asked the browser", list)
	}

	out = tool(t, bin, 9, "diff", file, "--history", "99")
	if noDiff(t, out); !strings.Contains(out, "history 99") || !strings.Contains(out, "nowsync history") {
		t.Fatal(out)
	}
	if out = tool(t, bin, 9, "diff", file, "--history", "99", "--json"); !strings.Contains(out, `"outcome":"history_not_found"`) {
		t.Fatal(out)
	}
	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	if out = tool(t, bin, 0, "diff", file, "--history", id); out != "" {
		t.Fatal(out)
	}
	if e := os.Remove(file); e != nil {
		t.Fatal(e)
	}
	noDiff(t, tool(t, bin, 9, "diff", file, "--history", id))
	noDiff(t, tool(t, bin, 9, "diff", filepath.Join(t.TempDir(), "x.js"), "--history", id))
}

func TestDiffWith(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	b, file := opened(t, bin)
	b.requests()

	out := tool(t, bin, 9, "diff", file, "--with", second)
	if noDiff(t, out); !strings.Contains(out, second) || !strings.Contains(out, "no browser is connected") {
		t.Fatal(out)
	}
	// A second instance in the same browser.
	b.answer("provider.read", onSecond(stored("4", "// theirs\r\n")))
	b.ask("provider.register", onSecond(signedIn))
	out = tool(t, bin, 1, "diff", file, "--with", second)
	want := "--- " + second + " (revision 4)\n+++ " + file + " (" + origin + ", base revision 7)\n@@ -1 +1 @@\n-// theirs\r\n+// mine\r\n"
	if out != want {
		t.Fatalf("got\n%s\nwant\n%s", out, want)
	}
	b.answer("provider.read", onSecond(`{`+fieldArgs+`,"userId":"`+devUser+`","fields":[{"field":"script","access":"missing"}]}`))
	out = tool(t, bin, 9, "diff", file, "--with", second)
	if noDiff(t, out); !strings.Contains(out, second) || !strings.Contains(out, "the record or field does not exist") {
		t.Fatal(out)
	}
	if list := b.requests(); strings.Join(list, " ") != "provider.read provider.read" {
		t.Fatal(list)
	}
	if fileText(t, file) != "// mine\r\n" {
		t.Fatal("wrote the file")
	}
	if _, e := os.Stat(l.Config); !os.IsNotExist(e) {
		t.Fatal("wrote the settings")
	}
	if out = tool(t, bin, 0, "jobs", "--json"); strings.TrimSpace(out) != "[]" {
		t.Fatal("staged a push", out)
	}
}
