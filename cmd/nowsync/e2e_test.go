package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const (
	extension = "abcdefghijklmnopabcdefghijklmnop"
	origin    = "https://acmedev.service-now.com"
	sysID     = "11111111111111111111111111111111"
	devUser   = "22222222222222222222222222222222"
	fieldArgs = `"origin":"` + origin + `","table":"sys_script_include","recordId":"` + sysID + `"`
)

var built struct {
	once sync.Once
	dir  string
	err  error
}

func TestMain(m *testing.M) {
	code := m.Run()
	os.RemoveAll(built.dir)
	os.Exit(code)
}

// binary builds the program once for all tests that need the real one.
func binary(t *testing.T) string {
	t.Helper()
	built.once.Do(func() {
		if built.dir, built.err = os.MkdirTemp("", "nowsync-build"); built.err != nil {
			return
		}
		if out, e := exec.Command("go", "build", "-o", filepath.Join(built.dir, "now 字.exe"), ".").CombinedOutput(); e != nil {
			built.err = errors.New(string(out))
		}
	})
	if built.err != nil {
		t.Fatal(built.err)
	}
	return filepath.Join(built.dir, "now 字.exe")
}

// talker is a client process that keeps answering while it waits.
type talker struct {
	t       *testing.T
	cmd     *exec.Cmd
	in      io.WriteCloser
	write   func(string) error
	replies chan []byte
	seen    chan string
	ended   chan struct{}
	mu      sync.Mutex
	answers map[string]string                         // method to the result it gets
	reply   func(method string, params []byte) string // replaces answers; returns the result or error member
	id      int
}

func talk(t *testing.T, native bool, bin string, args ...string) *talker {
	t.Helper()
	cmd := command(bin, args...)
	in, e := cmd.StdinPipe()
	if e != nil {
		t.Fatal(e)
	}
	out, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	cmd.Stderr = os.Stderr
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	c := &talker{t: t, cmd: cmd, in: in, replies: make(chan []byte, 16), seen: make(chan string, 16), ended: make(chan struct{}), answers: map[string]string{}}
	lines := bufio.NewReader(out)
	read := func() ([]byte, error) { return lines.ReadBytes('\n') }
	c.write = func(s string) error { _, e := io.WriteString(in, s+"\n"); return e }
	if native {
		read = func() ([]byte, error) { return p.ReadNative(lines) }
		c.write = func(s string) error { return p.WriteNative(in, []byte(s)) }
	}
	go func() {
		defer close(c.ended)
		for {
			b, e := read()
			if e != nil {
				return
			}
			if p.IsReply(b) {
				c.replies <- b
				continue
			}
			var q struct {
				ID     json.RawMessage
				Method string
				Params json.RawMessage
			}
			if _, e = p.DecodeRequest(b); e != nil || json.Unmarshal(b, &q) != nil {
				t.Error("invalid request from the service")
				return
			}
			c.mu.Lock()
			if reply := c.reply; reply != nil {
				c.mu.Unlock()
				// Beside the reader, so that several requests can be open at once.
				go func() {
					body := reply(q.Method, q.Params)
					c.mu.Lock()
					defer c.mu.Unlock()
					c.write(`{"jsonrpc":"2.0","id":` + string(q.ID) + `,` + body + `}`)
				}()
				continue
			}
			result := c.answers[q.Method]
			e = c.write(`{"jsonrpc":"2.0","id":` + string(q.ID) + `,"result":` + result + `}`)
			c.mu.Unlock()
			c.seen <- q.Method + " " + string(q.Params)
			if e != nil {
				return
			}
		}
	}()
	t.Cleanup(func() {
		in.Close()
		cmd.Process.Kill()
		<-c.ended
		cmd.Wait()
	})
	return c
}

func (c *talker) answer(method, result string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.answers[method] = result
}

func (c *talker) ask(method, params string) any {
	c.t.Helper()
	c.mu.Lock()
	c.id++
	e := c.write(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"%s","params":%s}`, c.id, method, params))
	c.mu.Unlock()
	if e != nil {
		c.t.Fatal(e)
	}
	select {
	case b := <-c.replies:
		r, e := p.DecodeReply(method, b)
		if f, failed := r.(*p.Failure); e != nil || failed {
			c.t.Fatal(method, e, f)
		}
		return r
	case <-c.ended:
		c.t.Fatal("ended during", method)
	case <-time.After(30 * time.Second):
		c.t.Fatal("no reply to", method)
	}
	return nil
}

func (c *talker) next(method string) string {
	c.t.Helper()
	for {
		select {
		case got := <-c.seen:
			if name, params, _ := strings.Cut(got, " "); name == method {
				return params
			}
		case <-time.After(30 * time.Second):
			c.t.Fatal("no request", method)
		}
	}
}

func hello(kind string, wants ...string) string {
	return `{"major":1,"minor":1,"clientId":"` + kind + `","kind":"` + kind + `","wanted":[{"name":"` + strings.Join(wants, `","version":1},{"name":"`) + `","version":1}]}`
}

func stored(revision, script string) string {
	b, _ := json.Marshal(script)
	return `{` + fieldArgs + `,"userId":"` + devUser + `","name":"Greeting","revision":"` + revision + `","scope":{"id":"global","name":"global"},"fields":[{"field":"script","access":"present","text":` + string(b) + `}]}`
}

const signedIn = `{"origin":"` + origin + `","user":{"id":"` + devUser + `","name":"Dev Example"},"production":false}`

func chrome(t *testing.T, bin string) *talker {
	t.Helper()
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.answer("provider.read", stored("7", "// one\r\n"))
	b.answer("provider.identity", signedIn)
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "field.open"))
	b.ask("provider.register", signedIn)
	return b
}

func neovim(t *testing.T, bin string) *talker {
	t.Helper()
	e := talk(t, false, bin, "connect")
	e.answer("editor.open", `{"opened":true}`)
	e.answer("editor.state", `{"open":true,"unsaved":false}`)
	e.ask("session.hello", hello("neovim", "editor.register", "editor.open", "editor.state"))
	e.ask("editor.register", `{"surface":"neovim","actions":["open","state"]}`)
	return e
}

// tool runs one command and checks its exit code.
func tool(t *testing.T, bin string, code int, args ...string) string {
	t.Helper()
	cmd := command(bin, args...)
	out, e := cmd.CombinedOutput()
	if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != code {
		t.Fatalf("%v: %v\n%s", args, e, out)
	}
	return string(out)
}

func fileText(t *testing.T, path string) string {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

const openInNeovim = `{` + fieldArgs + `,"field":"script","preferredEditor":"neovim"}`

func TestEndToEnd(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	browser, editor := chrome(t, bin), neovim(t, bin)

	opened := browser.ask("field.open", openInNeovim).(*p.FieldOpenReply).Result
	file := opened.Path
	if opened.Route != "delivered" || opened.State != "created" || fileText(t, file) != "// one\r\n" {
		t.Fatalf("%+v", opened)
	}
	if params := editor.next("editor.open"); !strings.Contains(params, "Greeting.script.js") {
		t.Fatal(params)
	}

	browser.answer("provider.read", stored("8", "// two\r\n"))
	tool(t, bin, 0, "refresh", file)
	if fileText(t, file) != "// two\r\n" {
		t.Fatal("not refreshed")
	}
	if out := tool(t, bin, 0, "diff", file); out != "" {
		t.Fatal(out)
	}

	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	browser.answer("provider.read", stored("9", "// three\r\n"))
	if out := tool(t, bin, 1, "refresh", file); strings.Contains(out, "mine") || strings.Contains(out, "three") {
		t.Fatal("printed script text", out)
	}
	if fileText(t, file) != "// mine\r\n" {
		t.Fatal("lost the local edit")
	}
	if out := tool(t, bin, 1, "diff", file); !strings.Contains(out, "-// three\r\n+// mine\r\n") || !strings.Contains(out, "revision 9") {
		t.Fatal(out)
	}

	report := tool(t, bin, 0, "doctor", "--json")
	var d struct {
		Service  struct{ State string }
		Problems []any
	}
	if json.Unmarshal([]byte(report), &d) != nil || d.Service.State != "running" || len(d.Problems) != 0 || !strings.Contains(report, "Dev Example") || !strings.Contains(report, extension) {
		t.Fatal(report)
	}
	if strings.Contains(report, "// ") {
		t.Fatal("script text in the report")
	}

	tool(t, bin, 0, "stop")
	for name, c := range map[string]*talker{"browser": browser, "editor": editor} {
		select {
		case <-c.ended:
		case <-time.After(10 * time.Second):
			t.Fatal(name, "outlived the service")
		}
	}
	if pid, _ := l.Owner(); pid != 0 {
		t.Fatal("still owned")
	}
	if out := tool(t, bin, 0, "stop"); !strings.Contains(out, "not running") {
		t.Fatal(out)
	}

	// The next service knows the file, its base and the change that was found. This browser
	// starts with the oldest revision, which must not replace that change.
	browser = chrome(t, bin)
	tool(t, bin, 9, "refresh", file)
	tool(t, bin, 9, "diff", file)
	browser.answer("provider.read", stored("9", "// three\r\n"))
	tool(t, bin, 1, "refresh", file)
}

func TestHostRefusesStrangers(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "brave", "--extension-id", extension)
	for _, args := range [][]string{{"native-host", "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/"}, {"native-host"}, {"chrome-extension://x/"}} {
		cmd := command(bin, args...)
		var out strings.Builder
		cmd.Stdout = &out
		if e := cmd.Run(); e == nil || out.Len() != 0 {
			t.Fatal(args, e, out.String())
		}
	}
	if pid, _ := l.Owner(); pid != 0 {
		t.Fatal("started the service for a stranger")
	}
}

// TestEditorChild is the editor that the service launches in TestLaunchedEditor.
func TestEditorChild(t *testing.T) {
	bin, marker := os.Getenv("NOWSYNC_TEST_EDITOR"), os.Getenv("NOWSYNC_TEST_MARKER")
	if bin == "" {
		return
	}
	got := neovim(t, bin).next("editor.open") + "\n" + strings.Join(os.Args, "\n")
	if e := os.WriteFile(marker+".tmp", []byte(got), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.Rename(marker+".tmp", marker); e != nil {
		t.Fatal(e)
	}
}

func TestLaunchedEditor(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	exe, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	marker := filepath.Join(t.TempDir(), "marker")
	// The service passes its environment on, and the first command starts it.
	t.Setenv("NOWSYNC_TEST_EDITOR", bin)
	t.Setenv("NOWSYNC_TEST_MARKER", marker)
	tool(t, bin, 0, "config", "set", "editor.neovim", exe, "-test.run=^TestEditorChild$", "--", "$HOME;--json", "{file}")
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	opened := chrome(t, bin).ask("field.open", openInNeovim).(*p.FieldOpenReply).Result
	if opened.Route != "launched" {
		t.Fatalf("%+v", opened)
	}
	for end := time.Now().Add(30 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if b, e := os.ReadFile(marker); e == nil {
			if !strings.HasSuffix(string(b), "\n$HOME;--json\n"+opened.Path) || !strings.Contains(string(b), `"handle":"`+opened.Handle+`"`) {
				t.Fatal(string(b))
			}
			return
		}
		if time.Now().After(end) {
			t.Fatal("the launched editor never received the open")
		}
	}
}
