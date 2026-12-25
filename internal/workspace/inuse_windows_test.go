package workspace

import (
	"errors"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	"golang.org/x/sys/windows"
)

// Another program can keep a file open without sharing it.
func TestFileInUse(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
	name, err := windows.UTF16PtrFromString(file)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.Write(f.root, remote(idA, "Greeting", "8", "two"), clean)
	windows.CloseHandle(h)
	if !errors.Is(err, domain.FileUnavailable) {
		t.Fatal("wrote a file in use: ", err)
	}
	if p := want2(f, t, file); content(t, file) != "one" || p.Revision != "7" {
		t.Fatal("moved the base of a file that was not written: ", p.Revision)
	}
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Updated || content(t, file) != "two" {
		t.Fatal("still locked: ", got.State)
	}
}
