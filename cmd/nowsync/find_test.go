package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/client"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestFindOlderService(t *testing.T) {
	var out, problems strings.Builder
	a := app{options: options{name: "find", args: []string{origin, "Greeting"}}, out: &out, stderr: &problems}
	if code := a.find(t.Context(), new(client.Client)); code != 5 || !strings.Contains(problems.String(), "nowsync stop") {
		t.Fatal(code, problems.String())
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
		return `"result":{"origin":"` + origin + `","userId":"` + devUser + `","denied":["sys_script"],"missing":[],"more":["sp_widget"],"matches":[{"table":"sys_script_include","kind":"Script Include","recordId":"` + recordID(1) + `","name":"Greet\n\u001b","scope":"global"}]}`
	}
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.find"))
	b.ask("provider.register", (&changed{}).identity())
	out := tool(t, bin, 0, "find", origin, "Greet")
	for _, want := range []string{"Greet<U+000A><U+001B>", "sys_script_include", recordID(1), "script", "Denied: sys_script", "Cut: sp_widget"} {
		if !strings.Contains(out, want) {
			t.Fatal(out)
		}
	}
	var result p.ScriptFindResult
	if json.Unmarshal([]byte(tool(t, bin, 0, "find", origin, "Greet", "--json")), &result) != nil || len(result.Matches) != 1 || *result.Matches[0].Name != "Greet\n\x1b" {
		t.Fatal(result)
	}
}
