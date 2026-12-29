package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestFindOlderService(t *testing.T) {
	var out, problems strings.Builder
	a := app{options: options{name: "find", args: []string{origin, "Greeting"}}, out: &out, stderr: &problems}
	if code := a.find(t.Context(), new(client.Client)); code != 5 || !strings.Contains(problems.String(), "nowsync stop") {
		t.Fatal(code, problems.String())
	}
}

func TestFindVisibleEmptyAndSearchAdvice(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = func(method string, params []byte) string {
		var q p.ProviderFindParams
		if method != "provider.find" || json.Unmarshal(params, &q) != nil {
			return refusal("method_not_found")
		}
		if q.Text != "Greeting" {
			return refusal(q.Text)
		}
		data, _ := json.Marshal(domain.Tables())
		return `"result":{"origin":"` + origin + `","userId":"` + devUser + `","searched":` + string(data) + `,"denied":[],"missing":[],"more":[],"hidden":[],"unsearched":[],"matches":[]}`
	}
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.find"))
	b.ask("provider.register", (&changed{}).identity())
	if out := tool(t, bin, 0, "find", origin, "Greeting"); !strings.Contains(out, "None that your account can see") {
		t.Error(out)
	}
	for text, want := range map[string]string{"identity_changed": "signed-in user changed", "search_replaced": "another search was started"} {
		if out := tool(t, bin, 9, "find", origin, text); !strings.Contains(out, want) {
			t.Error(out)
		}
	}
}

func TestFind(t *testing.T) {
	for _, text := range []string{"Greet^OR", "a", "javascript:foo"} {
		if _, ok := parse([]string{"find", origin, text}); ok {
			t.Fatal(text)
		}
	}
	bin := binary(t)
	rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = func(method string, params []byte) string {
		if method != "provider.find" {
			return refusal("method_not_found")
		}
		return `"result":{"origin":"` + origin + `","userId":"` + devUser + `","denied":["sys_script"],"missing":[],"more":["sp_widget"],"searched":["sp_widget","sys_script_include"],"hidden":["sys_script_include"],"unsearched":["sys_ui_action"],"matches":[{"table":"sys_script_include","kind":"Script Include","recordId":"` + recordID(1) + `","name":"Greet\n\u001b","scope":"global"}]}`
	}
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.find"))
	b.ask("provider.register", (&changed{}).identity())
	out := tool(t, bin, 0, "find", origin, "Greet")
	for _, want := range []string{"Greet<U+000A><U+001B>", "sys_script_include", recordID(1), "script", "Your account cannot read: sys_script", "More matches exist, use a longer text: sp_widget", "hidden from your account: sys_script_include", "Not searched: sys_ui_action"} {
		if !strings.Contains(out, want) {
			t.Fatal(out)
		}
	}
	var result p.ScriptFindResult
	if json.Unmarshal([]byte(tool(t, bin, 0, "find", origin, "Greet", "--json")), &result) != nil || len(result.Matches) != 1 || *result.Matches[0].Name != "Greet\n\x1b" {
		t.Fatal(result)
	}
}
