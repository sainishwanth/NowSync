package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/nativehost"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

// Release builds set both: packaging takes the version from packaging/VERSION
// and passes -ldflags "-X main.version=1.2.3 -X main.commit=...".
var (
	version = "dev"
	commit  string
)

// named is the version for people, with the commit of a release build and other details.
func named(details ...string) string {
	if commit != "" {
		details = append([]string{"commit " + commit}, details...)
	}
	if len(details) == 0 {
		return "nowsync " + version
	}
	return "nowsync " + version + " (" + strings.Join(details, ", ") + ")"
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "daemon" {
		closeInheritedSockets()
	}
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

type status struct {
	PID      int      `json:"pid,omitempty"`
	Backups  []string `json:"backups,omitempty"`
	Warning  string   `json:"warning,omitempty"`
	State    string   `json:"state"`
	Protocol string   `json:"protocol"`
	Endpoint string   `json:"endpoint"`
	Queue    string   `json:"queue"`
}

const usage = `Usage: nowsync <command> [--json]
  open <origin> <sys_id> [--table T] [--field F]
                     Open a field in the default editor (a connected browser reads it)
  push enable <origin> [--yes] | push disable <origin>
  push not-production <origin> [--remove]
                     Mark one known development or test instance as not production (asks for the host name)
  push <file> [--yes]
  conflict <file> --keep local|remote
  history <file> [--show ID]
  jobs [--json]
  job reconcile <id>
  refresh <file>     Get the current server version, keeping local edits
  pull <origin> <scope>
                     Read every supported field of one scope into the workspace (scope name or global)
  find <origin> <text> [--json]    Find scripts by part of their name
  report <origin>    List the records in your current update set (read-only)
  review <origin> [--set <sys_id>]
                     List every entry of your current update set, or of another one, with what to look at (read-only)
  diff <file>        Compare the server version with the file
  diff <file> --history ID
                     Compare a saved version with the file (IDs: nowsync history <file>)
  diff <file> --with <origin>
                     Compare the same record on another connected instance with the file
  doctor [--trace FILE] Check local setup or save a redacted diagnostic report
  status [--start]   Show local service and queue locations
  stop               Stop the service, for example before an upgrade
  job <id>           Inspect a numeric job
  job export <id> <FILE>
                     Save the text of a job to a new file
  job cancel <id>    End a job that was not sent; it is kept as held if only the job has its text
  job abandon <id> [--yes]
                     Give up a job whose result stays unknown, so that its record can be pushed again
  job discard <id> [--export FILE]
                     Delete a held, conflict, rejected or abandoned job, saving its text first
  events [--cursor N] Resume events
  config list | get <key> | set <key> [value...]
                     Settings: default-editor, editor.neovim, editor.vscode, editor.emacs,
                     workspace
  install [--browser chrome|brave|chromium|edge|all] [--extension-id ID]
                     Install or update this program for the current user and register it in the browsers found
  install --repair [--browser B] [--extension-id ID]
                     Replace a missing or changed program and correct the registrations
  install --rollback Go back to the previous program
  uninstall [--force]
                     Remove the program and its registrations; keeps workspace, queue, history and settings
  host install|status|remove --browser chrome|brave|chromium|edge|all [--extension-id ID]
                     Register the browser connection for this user
  connect            Connect an editor: one JSON message per line on stdin and stdout
  native-host <extension origin>
                     Connect a browser; browsers start this themselves
  daemon             Run in foreground (no --json)
  version
  help
Commands start the service when they need it.
NOWSYNC_ROOT overrides every directory. Use a private absolute path.
Linux prefers private /run/user/<uid>, then /tmp/nowsync-<uid>, independent of XDG_RUNTIME_DIR.
Exit codes: 0 success (including passive stopped/starting status), 1 request failure,
also: the versions differ (diff), local edits were kept (refresh), a field was not opened (pull), problems found (doctor),
2 usage, 3 already running, 4 permission refused, 5 incompatible protocol,
6 startup failure or timeout, 7 queue failure, 8 job not found, 9 operation refused.`

type options struct {
	yes, force, remove   bool
	name, action         string
	id                   string // of a job or a history entry
	with                 string // origin of the instance to compare with
	set                  string // sys_id of the update set to review
	args                 []string
	table, field         string
	export               string
	browser, extensionID string
	cursor               uint32
	start, json          bool
}

// flags takes "--name value" pairs out of words. It refuses unknown and repeated ones.
func flags(words []string, known map[string]*string) ([]string, bool) {
	var rest []string
	seen := map[string]bool{}
	for i := 0; i < len(words); i++ {
		if !strings.HasPrefix(words[i], "--") {
			rest = append(rest, words[i])
			continue
		}
		value := known[words[i]]
		if value == nil || seen[words[i]] || i+1 == len(words) || words[i+1] == "" {
			return nil, false
		}
		seen[words[i]] = true
		i++
		*value = words[i]
	}
	return rest, true
}

func parse(args []string) (options, bool) {
	var o options
	var words []string
	for _, a := range args {
		// Everything after "config set <key>" belongs to the value.
		literal := len(words) >= 3 && words[0] == "config" && words[1] == "set"
		if a == "--json" && !o.json && !literal {
			o.json = true
		} else {
			words = append(words, a)
		}
	}
	if len(words) == 0 {
		return o, false
	}
	o.name = words[0]
	words = words[1:]
	ok := true
	number := func(s string) bool {
		n, e := strconv.ParseInt(s, 10, 64)
		o.id = s
		return e == nil && n > 0 && strconv.FormatInt(n, 10) == s
	}
	switch o.name {
	case "daemon", "connect":
		return o, len(words) == 0 && !o.json
	case "doctor":
		o.args, ok = flags(words, map[string]*string{"--trace": &o.export})
		return o, ok && len(o.args) == 0
	case "version", "help", "stop":
		return o, len(words) == 0
	case "status":
		o.start = len(words) == 1 && words[0] == "--start"
		return o, len(words) == 0 || o.start
	case "push":
		if o.json {
			return o, false
		}
		if i := slices.Index(words, "--yes"); i >= 0 {
			o.yes = true
			words = slices.Delete(words, i, i+1)
		}
		if len(words) > 0 && (words[0] == "enable" || words[0] == "disable") {
			o.action = words[0]
			words = words[1:]
		}
		// Nobody can answer yes to this question in advance.
		if len(words) > 0 && words[0] == "not-production" {
			o.action = words[0]
			words = words[1:]
			if i := slices.Index(words, "--remove"); i >= 0 {
				o.remove = true
				words = slices.Delete(words, i, i+1)
			}
			ok = !o.yes
		}
		o.args = words
		return o, ok && len(words) == 1 && words[0] != "" && !strings.HasPrefix(words[0], "--")
	case "jobs":
		return o, len(words) == 0
	case "history":
		o.args, ok = flags(words, map[string]*string{"--show": &o.id})
		return o, ok && len(o.args) == 1 && !o.json
	case "conflict":
		o.args, ok = flags(words, map[string]*string{"--keep": &o.action})
		return o, ok && len(o.args) == 1 && !o.json && (o.action == "local" || o.action == "remote")
	case "job":
		if len(words) > 0 && slices.Contains([]string{"reconcile", "cancel", "abandon", "export", "discard"}, words[0]) {
			o.action, words = words[0], words[1:]
		}
		switch o.action {
		case "discard":
			words, ok = flags(words, map[string]*string{"--export": &o.export})
		case "abandon":
			if i := slices.Index(words, "--yes"); i >= 0 {
				o.yes = true
				words = slices.Delete(words, i, i+1)
			}
		case "export":
			if len(words) != 2 || words[1] == "" || strings.HasPrefix(words[1], "--") {
				return o, false
			}
			o.export, words = words[1], words[:1]
		}
		return o, ok && len(words) == 1 && number(words[0])
	case "events":
		cursor := "0"
		words, ok = flags(words, map[string]*string{"--cursor": &cursor})
		n, e := strconv.ParseUint(cursor, 10, 32)
		o.cursor = uint32(n)
		return o, ok && len(words) == 0 && e == nil
	case "open":
		o.table, o.field = "sys_script_include", "script"
		o.args, ok = flags(words, map[string]*string{"--table": &o.table, "--field": &o.field})
		return o, ok && len(o.args) == 2
	case "refresh":
		o.args = words
		return o, len(words) == 1 && words[0] != ""
	case "pull":
		o.args = words
		return o, len(words) == 2 && instanceOrigin.MatchString(words[0]) && scopeName.MatchString(words[1])
	case "find":
		if len(words) != 2 || !instanceOrigin.MatchString(words[0]) {
			return o, false
		}
		o.args = []string{words[0], strings.TrimSpace(words[1])}
		return o, findText.MatchString(o.args[1]) && !strings.HasPrefix(o.args[1], "--")
	case "report":
		o.args = words
		return o, len(words) == 1 && instanceOrigin.MatchString(words[0])
	case "review":
		o.args, ok = flags(words, map[string]*string{"--set": &o.set})
		return o, ok && len(o.args) == 1 && instanceOrigin.MatchString(o.args[0]) && (o.set == "" || setID.MatchString(o.set))
	case "diff":
		o.args, ok = flags(words, map[string]*string{"--history": &o.id, "--with": &o.with})
		ok = ok && (o.id == "" || number(o.id)) && (o.with == "" || instanceOrigin.MatchString(o.with))
		return o, ok && len(o.args) == 1 && o.args[0] != "" && (o.id == "" || o.with == "")
	case "config":
		if len(words) == 0 {
			return o, false
		}
		o.action, o.args = words[0], words[1:]
		switch o.action {
		case "list":
			return o, len(o.args) == 0
		case "get":
			return o, len(o.args) == 1
		case "set":
			return o, len(o.args) >= 1
		}
	case "install":
		o.browser = "all"
		for _, action := range []string{"repair", "rollback"} {
			if i := slices.Index(words, "--"+action); i >= 0 && o.action == "" {
				o.action = action
				words = slices.Delete(words, i, i+1)
			}
		}
		if o.action == "rollback" {
			return o, len(words) == 0
		}
		words, ok = flags(words, map[string]*string{"--browser": &o.browser, "--extension-id": &o.extensionID})
		return o, ok && len(words) == 0 && (o.browser == "all" || slices.Contains(nativehost.Browsers, o.browser))
	case "uninstall":
		o.force = len(words) == 1 && words[0] == "--force"
		return o, len(words) == 0 || o.force
	case "host":
		words, ok = flags(words, map[string]*string{"--browser": &o.browser, "--extension-id": &o.extensionID})
		if !ok || len(words) != 1 || !slices.Contains(append([]string{"all"}, nativehost.Browsers...), o.browser) {
			return o, false
		}
		o.action = words[0]
		return o, o.action == "install" || (o.action == "status" || o.action == "remove") && o.extensionID == ""
	case "native-host":
		o.args = words
		return o, len(words) >= 1 && !o.json
	}
	return o, false
}

// app holds what every command needs to answer.
type app struct {
	options
	places      paths.Locations
	out, stderr io.Writer
}

func (a app) print(value any, human string) int {
	var e error
	if a.json {
		e = json.NewEncoder(a.out).Encode(value)
	} else if human != "" {
		_, e = fmt.Fprintln(a.out, human)
	}
	if e != nil {
		return 1
	}
	return 0
}

func (a app) fail(e error, code int) int {
	if a.json {
		body := map[string]string{"error": explain(e)}
		var refusal *p.Refusal
		if errors.As(e, &refusal) {
			body["outcome"] = refusal.Data.Outcome
		}
		json.NewEncoder(a.stderr).Encode(body)
	} else {
		fmt.Fprintln(a.stderr, explain(e))
	}
	return code
}

// failed picks the exit code for an error from the client, which may be wrapped with other advice.
func (a app) failed(e error) int {
	var refusal *p.Refusal
	switch {
	case errors.As(e, &refusal):
		return a.fail(e, 9)
	case errors.Is(e, client.ErrMissing):
		return a.fail(e, 8)
	case errors.Is(e, client.ErrQueue):
		return a.fail(e, 7)
	case errors.Is(e, client.ErrPermission):
		return a.fail(e, 4)
	case errors.Is(e, client.ErrUpgradeClient), errors.Is(e, client.ErrUpgradeServer):
		return a.fail(e, 5)
	case errors.Is(e, client.ErrRPC), errors.Is(e, client.ErrEndpoint):
		return a.fail(e, 1)
	}
	return a.fail(e, 6)
}

func run(args []string, out, stderr io.Writer) int {
	// Browsers cannot pass a command name, only the origin of the extension.
	if len(args) > 0 && strings.HasPrefix(args[0], "chrome-extension://") {
		args = append([]string{"native-host"}, args...)
	}
	o, ok := parse(args)
	if !ok {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	a := app{options: o, out: out, stderr: stderr}
	protocol := fmt.Sprintf("%d.%d", client.Major, client.Minor)
	switch o.name {
	case "version":
		answer := map[string]string{"version": version, "protocol": protocol}
		if commit != "" {
			answer["commit"] = commit
		}
		return a.print(answer, named("protocol "+protocol))
	case "help":
		return a.print(map[string]string{"usage": usage}, usage)
	}
	var e error
	if a.places, e = paths.Resolve(); e != nil {
		return a.fail(e, 1)
	}
	switch o.name {
	case "daemon":
		return daemon(a.places, stderr)
	case "connect":
		return a.connect()
	case "native-host":
		return a.nativeHost()
	case "push":
		if o.action == "not-production" {
			return a.notProduction()
		}
		if o.action != "" {
			return a.setPush()
		}
	case "config":
		return a.config()
	case "install":
		return a.install()
	case "uninstall":
		return a.uninstall()
	case "host":
		return a.host()
	case "doctor":
		return a.doctor()
	case "stop":
		return a.stop()
	case "status":
		return a.status(protocol)
	}
	ctx := context.Background()
	c, e := client.Connect(ctx)
	if e != nil {
		return a.failed(e)
	}
	defer c.Close()
	switch o.name {
	case "open":
		return a.open(ctx, c)
	case "refresh":
		return a.refresh(ctx, c)
	case "pull":
		return a.pull(ctx, c)
	case "report":
		return a.updates(ctx, c)
	case "find":
		return a.find(ctx, c)
	case "review":
		return a.review(ctx, c)
	case "diff":
		return a.diff(ctx, c)
	case "events":
		return a.events(ctx, c)
	}
	if o.name == "push" || o.name == "history" || o.name == "conflict" || o.name == "jobs" || o.action == "reconcile" {
		return a.pushCommand(ctx, c)
	}
	switch o.action {
	case "discard":
		return a.discard(ctx, c)
	case "export":
		return a.exportJob(ctx, c)
	case "cancel":
		return a.cancel(ctx, c)
	case "abandon":
		return a.abandon(ctx, c)
	}
	state, e := c.Job(ctx, o.id)
	if e != nil {
		return a.failed(e)
	}
	return a.print(map[string]string{"jobId": o.id, "state": state}, "Job "+o.id+": "+state)
}

func (a app) status(protocol string) int {
	connect := client.Probe
	if a.start {
		connect = client.Connect
	}
	s := status{State: "stopped", Protocol: protocol, Endpoint: a.places.Endpoint, Queue: a.places.Queue}
	c, e := connect(context.Background())
	switch {
	case e == nil:
		defer c.Close()
		s.State = "running"
		s.Protocol = fmt.Sprintf("%d.%d", c.Version.Major, c.Version.Minor)
	case e == client.ErrStarting && !a.start:
		s.State = "starting"
	case e == client.ErrStopped:
	default:
		return a.failed(e)
	}
	if pid, q := a.places.Owner(); q != "" {
		s.PID = pid
		s.Queue = q
	}
	human := fmt.Sprintf("nowsync %s (protocol %s)\nEndpoint: %s\nQueue: %s", s.State, s.Protocol, s.Endpoint, s.Queue)
	s.Backups, e = store.Backups(s.Queue)
	if e != nil {
		s.Warning = "Cannot list queue backups."
	} else if len(s.Backups) > 0 {
		s.Warning = "Queue backups contain script text. Keep them private."
	}
	if s.Warning != "" {
		human += "\n" + s.Warning
	}
	for _, path := range s.Backups {
		human += "\n" + path
	}
	return a.print(s, human)
}

func (a app) events(ctx context.Context, c *client.Client) int {
	page, e := c.Events(ctx, a.cursor)
	if e != nil {
		return a.failed(e)
	}
	var b strings.Builder
	for _, v := range page.Changes {
		fmt.Fprintf(&b, "%d Job %s: %s\n", v.Cursor, v.JobID, v.State)
	}
	fmt.Fprintf(&b, "Cursor: %d  Refresh: %t", page.Cursor, page.Refresh)
	return a.print(page, b.String())
}
