package domain

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestDescriptors(t *testing.T) {
	want := []Descriptor{
		{Table: "sys_script_include", Field: "script", Extension: "js", Writable: true},
		{Table: "sys_script", Field: "script", Extension: "js", Writable: true},
		{Table: "sys_script_client", Field: "script", Extension: "js", Writable: true},
		{Table: "sp_widget", Field: "script", Extension: "js", Writable: true},
		{Table: "sp_widget", Field: "template", Extension: "html", Writable: true},
		{Table: "sp_widget", Field: "css", Extension: "css", Writable: true},
		{Table: "sys_ui_script", Field: "script", Extension: "js", Writable: true},
		{Table: "sys_script_fix", Field: "script", Extension: "js", Writable: true},
		{Table: "sp_widget", Field: "client_script", Extension: "js", Writable: true},
		{Table: "sp_widget", Field: "link", Extension: "js", Writable: true},
		{Table: "sys_ui_action", Field: "script", Extension: "js", Writable: true},
		{Table: "catalog_script_client", Field: "script", Extension: "js", Writable: true},
		// Not pushed on an instance yet, so these can only be opened.
		{Table: "sys_ui_page", Field: "html", Extension: "html"},
		{Table: "sys_ui_page", Field: "client_script", Extension: "js"},
		{Table: "sys_ui_page", Field: "processing_script", Extension: "js"},
		{Table: "sys_ui_macro", Field: "xml", Extension: "xml"},
		{Table: "sysauto_script", Field: "script", Extension: "js"},
		{Table: "sysevent_script_action", Field: "script", Extension: "js"},
		{Table: "sys_ws_operation", Field: "operation_script", Extension: "js"},
		{Table: "sp_angular_provider", Field: "script", Extension: "js"},
		{Table: "sp_css", Field: "css", Extension: "css"},
		{Table: "sp_header_footer", Field: "script", Extension: "js"},
		{Table: "sp_header_footer", Field: "template", Extension: "html"},
		{Table: "sp_header_footer", Field: "css", Extension: "css"},
		{Table: "sp_header_footer", Field: "client_script", Extension: "js"},
		{Table: "sp_header_footer", Field: "link", Extension: "js"},
	}
	for _, d := range want {
		if got, ok := Describe(d.Table, d.Field); !ok || got != d {
			t.Errorf("%s.%s: got %+v, %t", d.Table, d.Field, got, ok)
		}
	}
	if len(descriptors) != len(want) {
		t.Errorf("%d descriptors, want %d", len(descriptors), len(want))
	}
	for _, name := range [][2]string{{"sys_user", "script"}, {"sys_script_include", "name"}, {"", ""},
		{"sys_script", "template"}, {"sys_script_client", "css"}, {"sys_ui_script", "name"}, {"sp_widget", "option_schema"}, {"sys_ui_page", "script"}, {"sys_ws_operation", "script"}, {"sys_ui_action", "condition"}} {
		if _, ok := Describe(name[0], name[1]); ok {
			t.Error("allowed", name)
		}
	}
}

// The extension keeps its own list, so that the service alone cannot widen what is read.
func TestBrowserAllowlist(t *testing.T) {
	source, err := os.ReadFile("../../clients/browser/src/contract.ts")
	if err != nil {
		t.Fatal(err)
	}
	_, list, found := strings.Cut(string(source), "export const supported = [")
	list, _, closed := strings.Cut(list, "];")
	if !found || !closed {
		t.Fatal("no list of supported fields in contract.ts")
	}
	entry := regexp.MustCompile(`\{table:'([a-z_]+)', field:'([a-z_]+)'(, writable:true)?\},?`)
	// Anything that this test cannot read could hide a difference.
	if rest := strings.TrimSpace(entry.ReplaceAllString(list, "")); rest != "" {
		t.Fatalf("unreadable entry in contract.ts: %q", rest)
	}
	var browser, service []string
	for _, m := range entry.FindAllStringSubmatch(list, -1) {
		browser = append(browser, m[1]+"."+m[2])
		if d, ok := Describe(m[1], m[2]); ok && d.Writable != (m[3] != "") {
			t.Errorf("browser and service disagree on write access to %s.%s", m[1], m[2])
		}
	}
	for _, d := range descriptors {
		service = append(service, d.Table+"."+d.Field)
	}
	slices.Sort(browser)
	slices.Sort(service)
	if !slices.Equal(browser, service) {
		t.Errorf("the lists differ\nbrowser %q\nservice %q", browser, service)
	}
}

func TestDiscard(t *testing.T) {
	for s := Staged; s < stateCount; s++ {
		next, err := Transition(s, Discard)
		allowed := s == Held || s == Conflict || s == Rejected || s == Abandoned
		if (err == nil) != allowed || allowed && next != Discarded {
			t.Error("discard from", s, next, err)
		}
	}
}
