package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/paths"
)

func private(t *testing.T) string {
	base := t.TempDir()
	if runtime.GOOS != "windows" {
		var e error
		base, e = os.MkdirTemp("/tmp", "ns")
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { os.RemoveAll(base) })
	}
	root := filepath.Join(base, "a 字")
	t.Setenv("NOWSYNC_ROOT", root)
	return root
}

func TestStatus(t *testing.T) {
	root := private(t)
	var out, err bytes.Buffer
	code := run([]string{"status", "--json"}, &out, &err)
	var v struct{ State, Queue, Endpoint, Protocol string }
	if code != 0 || json.Unmarshal(out.Bytes(), &v) != nil || v.State != "stopped" || v.Queue != filepath.Join(root, "queue.db") || v.Endpoint == "" || v.Protocol == "" {
		t.Fatal(code, out.String(), err.String())
	}
	if _, e := os.Stat(root); !os.IsNotExist(e) {
		t.Fatal("status created root")
	}
}

func TestCommands(t *testing.T) {
	private(t)
	for _, args := range [][]string{{"oops"}, {"job"}, {"status", "--bad"}, {"events", "--cursor", "4294967296"}, {"daemon", "--json"}, {"job", "secret text"}, {"version", "--start"}} {
		var out, err bytes.Buffer
		if run(args, &out, &err) != 2 || !strings.Contains(err.String(), "Usage") || strings.Contains(err.String(), "secret") || out.Len() != 0 {
			t.Fatal("usage failure", args[0])
		}
	}
	for _, name := range []string{"version", "help", "status"} {
		var out, err bytes.Buffer
		if run([]string{name}, &out, &err) != 0 || !strings.Contains(out.String(), "nowsync") {
			t.Fatal(name)
		}
	}
}

func TestDuplicate(t *testing.T) {
	private(t)
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	f, e := l.Claim()
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	var out, err bytes.Buffer
	if run([]string{"daemon"}, &out, &err) != 3 || !strings.Contains(err.String(), "already running") {
		t.Fatal("duplicate", err.String())
	}
}

func TestQueueFailure(t *testing.T) {
	root := private(t)
	if e := os.MkdirAll(filepath.Join(root, "queue.db"), 0700); e != nil {
		t.Fatal(e)
	}
	var out, err bytes.Buffer
	if code := run([]string{"daemon"}, &out, &err); code != 7 || !strings.Contains(err.String(), "queue") {
		t.Fatal(code, err.String())
	}
}

func TestPassiveStarting(t *testing.T) {
	private(t)
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	f, e := l.Claim()
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	var out, err bytes.Buffer
	if code := run([]string{"status"}, &out, &err); code != 0 || !strings.Contains(out.String(), "starting") {
		t.Fatal(code, err.String())
	}
}

func TestRedactedStartupFailure(t *testing.T) {
	root := private(t)
	if e := os.MkdirAll(root, 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(root, "queue.db"), []byte("private fixture"), 0600); e != nil {
		t.Fatal(e)
	}
	var out, err bytes.Buffer
	if code := run([]string{"daemon"}, &out, &err); code != 7 || strings.Contains(err.String(), "private fixture") {
		t.Fatal(code)
	}
}

func TestStatusBackups(t *testing.T) {
	root := private(t)
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "queue.db.backup-123")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"status"}, {"status", "--json"}} {
		var out bytes.Buffer
		if run(args, &out, &out) != 0 || !strings.Contains(out.String(), "queue.db.backup-123") || !strings.Contains(out.String(), "script text") {
			t.Fatal("missing backup warning")
		}
	}
}

func TestStartingOwner(t *testing.T) {
	l := rootFor(t)
	f, err := l.Claim()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var reply struct{ PID int }
	if json.Unmarshal([]byte(inProcess(t, 0, "status", "--json")), &reply) != nil || reply.PID != os.Getpid() {
		t.Fatal("missing owner pid")
	}
}
