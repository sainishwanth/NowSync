package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/install"
)

// Install usually runs in the unpacked folder, which has a nowsync.exe too.
// PowerShell does not start that one by its plain name.
func TestPathAdviceIgnoresTheCurrentFolder(t *testing.T) {
	const variable = "NoDefaultCurrentDirectoryInExePath"
	t.Setenv(variable, "1") // restores it afterwards; when it is set it hides the problem
	program := func(dir string) string {
		file := filepath.Join(dir, "nowsync.exe")
		if e := os.WriteFile(file, []byte(dir), 0700); e != nil {
			t.Fatal(e)
		}
		return dir
	}
	unpacked, other := program(t.TempDir()), program(t.TempDir())
	f := &install.Folder{Dir: program(t.TempDir())}
	t.Chdir(unpacked)
	for name, x := range map[string]struct {
		path []string
		want string // the program that the advice names
	}{
		"nothing on PATH":       {[]string{t.TempDir()}, ""},
		"installed one first":   {[]string{f.Dir, other}, ""},
		"another program first": {[]string{other, f.Dir}, filepath.Join(other, "nowsync.exe")},
	} {
		t.Run(name, func(t *testing.T) {
			os.Unsetenv(variable)
			t.Setenv("PATH", strings.Join(x.path, string(os.PathListSeparator)))
			advice := pathAdvice(f)
			if (advice == "") != (x.path[0] == f.Dir) {
				t.Errorf("wrong advice %q", advice)
			}
			_, found, _ := strings.Cut(advice, "nowsync starts ")
			if !strings.EqualFold(found, x.want) {
				t.Errorf("names %q, want %q", found, x.want)
			}
		})
	}
}
