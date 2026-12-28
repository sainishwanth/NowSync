package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/nativehost"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

type problem struct {
	Problem string `json:"problem"`
	Next    string `json:"next"`
}

type editorReport struct {
	Editor    string `json:"editor"`
	Connected int    `json:"connected"`
	Program   string `json:"program,omitempty"`
}

type report struct {
	Jobs    []p.Job `json:"-"`
	Version string  `json:"version"`
	Commit  string  `json:"commit,omitempty"`
	Service struct {
		State    string `json:"state"`
		Version  string `json:"version,omitempty"`
		Protocol string `json:"protocol,omitempty"`
		PID      uint32 `json:"pid,omitempty"`
	} `json:"service"`
	Hosts     []nativehost.Status `json:"hosts"`
	Browsers  []p.BrowserInfo     `json:"browsers"`
	Editors   []editorReport      `json:"editors"`
	Workspace string              `json:"workspace"`
	Config    string              `json:"config"`
	// NotProduction holds the dates on which the user marked instances.
	NotProduction map[string]string `json:"notProduction,omitempty"`
	Problems      []problem         `json:"problems"`
}

func (r *report) add(what, next string) { r.Problems = append(r.Problems, problem{what, next}) }

func (a app) doctor() int {
	r := &report{Version: version, Commit: commit, Config: a.places.Config, Workspace: a.places.Workspace, Browsers: []p.BrowserInfo{}, Problems: []problem{}}
	settings, e := config.Load(a.places.Config)
	if e != nil {
		r.add(e.Error(), "correct or delete "+a.places.Config)
	}
	if settings.Workspace != "" {
		r.Workspace = settings.Workspace
	}
	for origin, at := range settings.NotProduction {
		if r.NotProduction == nil {
			r.NotProduction = map[string]string{}
		}
		r.NotProduction[origin] = at.Date()
	}
	r.checkHosts()
	found, e := a.inspect(r)
	if e == nil {
		r.checkBrowsers(found)
	}
	r.checkEditors(settings, found)
	r.checkWorkspace()
	var code int
	if a.export != "" {
		trace := r.trace()
		data, err := json.MarshalIndent(trace, "", "  ")
		if err != nil || export(a.export, string(data)+"\n") != nil {
			return a.fail(errors.New("cannot create trace file, choose a new writable file"), 1)
		}
		code = a.print(trace, "Diagnostic trace saved.")
	} else {
		code = a.print(r, r.text())
	}
	if len(r.Problems) > 0 {
		code = 1
	}
	return code
}

func (a app) inspect(r *report) (p.ServiceInspectResult, error) {
	ctx := context.Background()
	r.Service.State = "failed"
	c, e := client.Connect(ctx)
	var found p.ServiceInspectResult
	if e == nil {
		defer c.Close()
		r.Service.State = "running"
		r.Service.Protocol = fmt.Sprintf("%d.%d", c.Version.Major, c.Version.Minor)
		found, e = c.Inspect(ctx)
		if e == nil && a.export != "" {
			if v, err := c.PushCall(ctx, "job.list", p.JobListParams{}); err == nil {
				r.Jobs = v.(*p.JobListReply).Result.Jobs
			} else {
				r.add("cannot list jobs", "check the service version")
			}
		}
	}
	switch e {
	case nil:
		r.Service.Version, r.Service.PID = found.Version, found.Pid
		if found.Version != version {
			r.add("the running service has version "+found.Version+", this program "+version, "run nowsync stop; the next command starts the new version")
		}
	case client.ErrUpgradeServer:
		r.add("an older service is still running", "run nowsync stop, or end the old nowsync process")
	case client.ErrUpgradeClient:
		r.add("the running service is newer than this program", "use the newer nowsync; check which one is first in your PATH")
	case client.ErrPermission:
		r.add("the private folder "+a.places.Dir+" belongs to another user or is open to others", "make it yours and private (mode 0700)")
	case client.ErrQueue:
		r.add("the service cannot open its database", "check the permissions of "+a.places.Queue+" and use the newest nowsync that has written it")
	default:
		r.add("the service does not answer: "+explain(e), "run nowsync daemon to see why")
	}
	return found, e
}

func (r *report) checkHosts() {
	h, e := nativehost.New()
	if e != nil {
		r.add(e.Error(), "check that your home folder is available")
		return
	}
	installed := false
	for _, browser := range nativehost.Browsers {
		s := h.Status(browser)
		r.Hosts = append(r.Hosts, s)
		switch s.State {
		case nativehost.Installed:
			installed = true
		case nativehost.Outdated:
			r.add(browser+" starts another copy of nowsync", "run nowsync host install --browser "+browser)
		case nativehost.Foreign:
			r.add("another program owns the "+browser+" registration at "+s.Path, "remove it if you do not need it, then run nowsync host install --browser "+browser)
		}
	}
	if !installed && !slices.ContainsFunc(r.Hosts, func(s nativehost.Status) bool { return s.State != nativehost.Missing }) {
		r.add("no browser can start nowsync", "run nowsync host install --browser all --extension-id ID, with the ID from the browser's extensions page")
	}
}

func (r *report) checkBrowsers(found p.ServiceInspectResult) {
	r.Browsers = found.Browsers
	if len(found.Browsers) == 0 {
		r.add("no browser is connected", "open your browser and check that the NowSync extension is on")
		return
	}
	instances := 0
	for _, b := range found.Browsers {
		for _, i := range b.Instances {
			instances++
			if i.Problem != nil {
				what, next := reason(p.ErrorData{Outcome: *i.Problem})
				r.add(i.Instance.Origin+": "+what, next)
			}
		}
	}
	if instances == 0 {
		r.add("the browser is connected, but to no instance", "open your instance and connect it with the NowSync extension")
	}
}

func (r *report) checkEditors(settings config.Config, found p.ServiceInspectResult) {
	usable := false
	for _, name := range config.Editors {
		e := editorReport{Editor: name}
		for _, connected := range found.Editors {
			if connected.Surface == name {
				e.Connected++
			}
		}
		if command := settings.Command(name, ""); len(command) > 0 {
			e.Program = command[0]
			if info, err := os.Stat(e.Program); err != nil || info.IsDir() {
				r.add("the program for "+name+" is missing: "+e.Program, "run nowsync config set editor."+name+" <program> {file}")
			} else {
				usable = true
			}
		}
		usable = usable || e.Connected > 0
		r.Editors = append(r.Editors, e)
	}
	if !usable {
		r.add("no editor is connected or configured", "start an editor with its NowSync plugin, or run nowsync config set editor.neovim <program> {file}")
	}
}

func (r *report) checkWorkspace() {
	if _, e := os.Stat(r.Workspace); os.IsNotExist(e) {
		return // The first open creates it.
	}
	f, e := os.CreateTemp(r.Workspace, ".nowsync-*.tmp")
	if e != nil {
		r.add("the workspace "+r.Workspace+" is not a writable folder", "correct its permissions or run nowsync config set workspace <folder>")
		return
	}
	f.Close()
	os.Remove(f.Name())
}

func (r *report) text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\nService: %s %s\nWorkspace: %s\nSettings: %s\n", named(), r.Service.State, r.Service.Version, r.Workspace, r.Config)
	for _, origin := range slices.Sorted(maps.Keys(r.NotProduction)) {
		fmt.Fprintf(&b, "Marked as not production: %s on %s\n", origin, r.NotProduction[origin])
	}
	for _, h := range r.Hosts {
		fmt.Fprintf(&b, "Host for %s: %s %s\n", h.Browser, h.State, strings.Join(h.Extensions, " "))
	}
	for _, browser := range r.Browsers {
		fmt.Fprintf(&b, "Browser %s: connected\n", browser.ClientID)
		for _, i := range browser.Instances {
			fmt.Fprintf(&b, "  %s as %s", i.Instance.Origin, i.Instance.User.Name)
			if i.Instance.Scope != nil {
				fmt.Fprintf(&b, ", scope %s", i.Instance.Scope.Name)
			}
			if i.Instance.UpdateSet != nil {
				fmt.Fprintf(&b, ", update set %s (%s)", i.Instance.UpdateSet.Name, i.Instance.UpdateSet.State)
			}
			if i.Instance.Production {
				b.WriteString(", treated as production")
				if date := r.NotProduction[i.Instance.Origin]; date != "" {
					b.WriteString(" (marked as not production on " + date + ")")
				}
			}
			b.WriteByte('\n')
		}
	}
	for _, e := range r.Editors {
		fmt.Fprintf(&b, "Editor %s: %d connected", e.Editor, e.Connected)
		if e.Program != "" {
			fmt.Fprintf(&b, ", starts %s", e.Program)
		}
		b.WriteByte('\n')
	}
	if len(r.Problems) == 0 {
		b.WriteString("No problems found.")
		return b.String()
	}
	b.WriteString("\nProblems:")
	for _, x := range r.Problems {
		fmt.Fprintf(&b, "\n- %s\n  Next: %s", x.Problem, x.Next)
	}
	return b.String()
}

// Build the trace from counts and known values. Even problem descriptions
// can contain account names and paths.
func (r *report) trace() map[string]any {
	jobs := r.Jobs
	states, outcomes, hosts := map[string]int{}, map[string]int{}, map[string]int{}
	count := func(o string) {
		if p.KnownOutcome(o) {
			outcomes[o]++
		}
	}
	for _, j := range jobs {
		if p.KnownState(j.State) {
			states[j.State]++
		}
		for _, o := range j.Problems {
			count(o)
		}
	}
	for _, h := range r.Hosts {
		switch h.State {
		case nativehost.Missing, nativehost.Installed, nativehost.Outdated, nativehost.Foreign:
			hosts[h.State]++
		}
	}
	instances, editors := 0, 0
	for _, b := range r.Browsers {
		instances += len(b.Instances)
		for _, i := range b.Instances {
			if i.Problem != nil {
				count(*i.Problem)
			}
		}
	}
	for _, e := range r.Editors {
		editors += e.Connected
	}
	result := map[string]any{"version": safeVersion(r.Version), "serviceVersion": safeVersion(r.Service.Version),
		"protocol": safeVersion(r.Service.Protocol), "hosts": hosts, "instances": instances, "browsers": len(r.Browsers),
		"editors": editors, "problems": len(r.Problems), "jobs": len(jobs), "jobsAvailable": jobs != nil,
		"states": states, "outcomes": outcomes}
	if r.Service.State == "running" || r.Service.State == "failed" {
		result["service"] = r.Service.State
	}
	return result
}

var numericVersion = regexp.MustCompile(`^(dev|v?[0-9]{1,5}\.[0-9]{1,5}(\.[0-9]{1,5})?)$`)

func safeVersion(s string) string {
	if numericVersion.MatchString(s) {
		return s
	}
	return "unknown"
}
