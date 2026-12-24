package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/paths"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "daemon" {
		closeInheritedSockets()
	}
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

type status struct {
	State    string `json:"state"`
	Protocol string `json:"protocol"`
	Endpoint string `json:"endpoint"`
	Queue    string `json:"queue"`
}

const usage = `Usage: nowsync <command> [--json]
  status [--start]   Show local service and queue locations
  job <id>           Inspect a numeric job (starts service)
  events [--cursor N] Resume events (starts service)
  daemon             Run in foreground (no --json)
  version
  help
NOWSYNC_ROOT overrides state and endpoint directories. Use a private absolute path.
Linux prefers private /run/user/<uid>, then /tmp/nowsync-<uid>, independent of XDG_RUNTIME_DIR.
Exit codes: 0 success (including passive stopped/starting status), 1 request failure,
2 usage, 3 already running, 4 permission refused, 5 incompatible protocol,
6 startup failure or timeout, 7 queue failure, 8 job not found.`

type options struct {
	name, id    string
	cursor      uint32
	start, json bool
}

func parse(args []string) (options, bool) {
	var o options
	var words []string
	for _, a := range args {
		if a == "--json" && !o.json {
			o.json = true
		} else {
			words = append(words, a)
		}
	}
	if len(words) == 0 {
		return o, false
	}
	o.name = words[0]
	switch o.name {
	case "daemon":
		return o, len(words) == 1 && !o.json
	case "version", "help":
		return o, len(words) == 1
	case "status":
		o.start = len(words) == 2 && words[1] == "--start"
		return o, len(words) == 1 || o.start
	case "job":
		if len(words) == 2 {
			o.id = words[1]
			n, e := strconv.ParseInt(o.id, 10, 64)
			return o, e == nil && n > 0 && strconv.FormatInt(n, 10) == o.id
		}
	case "events":
		if len(words) == 1 {
			return o, true
		}
		if len(words) == 3 && words[1] == "--cursor" {
			n, e := strconv.ParseUint(words[2], 10, 32)
			o.cursor = uint32(n)
			return o, e == nil
		}
	}
	return o, false
}

func run(args []string, out, stderr io.Writer) int {
	o, ok := parse(args)
	if !ok {
		fmt.Fprintln(stderr, usage)
		return 2
	}
	protocol := fmt.Sprintf("%d.%d", client.Major, client.Minor)
	printResult := func(value any, human string) int {
		var e error
		if o.json {
			e = json.NewEncoder(out).Encode(value)
		} else {
			_, e = fmt.Fprintln(out, human)
		}
		if e != nil {
			return 1
		}
		return 0
	}
	switch o.name {
	case "version":
		return printResult(map[string]string{"version": "dev", "protocol": protocol}, "nowsync dev (protocol "+protocol+")")
	case "help":
		return printResult(map[string]string{"usage": usage}, usage)
	}
	fail := func(e error, code int) int {
		if o.json {
			json.NewEncoder(stderr).Encode(map[string]string{"error": e.Error()})
		} else {
			fmt.Fprintln(stderr, e)
		}
		return code
	}
	l, e := paths.Resolve()
	if e != nil {
		return fail(e, 1)
	}
	if o.name == "daemon" {
		return daemon(l, stderr)
	}
	ctx := context.Background()
	connect := client.Connect
	if o.name == "status" && !o.start {
		connect = client.Probe
	}
	c, e := connect(ctx)
	s := status{"stopped", protocol, l.Endpoint, l.Queue}
	switch e {
	case nil:
		defer c.Close()
		s.State = "running"
		s.Protocol = fmt.Sprintf("%d.%d", c.Version.Major, c.Version.Minor)
	case client.ErrStarting:
		if o.start || o.name != "status" {
			return fail(e, 6)
		}
		s.State = "starting"
	case client.ErrStopped:
	case client.ErrQueue:
		return fail(e, 7)
	case client.ErrPermission:
		return fail(e, 4)
	case client.ErrUpgradeClient, client.ErrUpgradeServer:
		return fail(e, 5)
	case client.ErrRPC, client.ErrEndpoint:
		return fail(e, 1)
	default:
		return fail(e, 6)
	}
	if o.name == "status" {
		if _, q := l.Owner(); q != "" {
			s.Queue = q
		}
		return printResult(s, fmt.Sprintf("nowsync %s (protocol %s)\nEndpoint: %s\nQueue: %s", s.State, s.Protocol, s.Endpoint, s.Queue))
	}
	if o.name == "job" {
		state, e := c.Job(ctx, o.id)
		if e == nil {
			return printResult(map[string]string{"jobId": o.id, "state": state}, "Job "+o.id+": "+state)
		}
		if e == client.ErrMissing {
			return fail(e, 8)
		}
		if e == client.ErrUpgradeServer {
			return fail(e, 5)
		}
		return fail(e, 1)
	}
	page, e := c.Events(ctx, o.cursor)
	if e == client.ErrUpgradeServer {
		return fail(e, 5)
	}
	if e != nil {
		return fail(e, 1)
	}
	var b strings.Builder
	for _, v := range page.Changes {
		fmt.Fprintf(&b, "%d Job %s: %s\n", v.Cursor, v.JobID, v.State)
	}
	fmt.Fprintf(&b, "Cursor: %d  Refresh: %t", page.Cursor, page.Refresh)
	return printResult(page, b.String())
}
