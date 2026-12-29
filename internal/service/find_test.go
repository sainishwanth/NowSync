package service

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestFindReportsCoverageAcrossCatalogVersions(t *testing.T) {
	h := hubFor(t)
	b := connect(t, h, "browser", "provider.register", "provider.read", "provider.find")
	b.ask("provider.register", instance(userA))
	c := connect(t, h, "cli", "script.find")
	const q = `{"origin":"` + origin + `","text":"Greeting"}`
	const page = `{"origin":"` + origin + `","userId":"` + userA + `","matches":[{"table":"future_table","kind":"Future","recordId":"` + recID + `"}],"searched":["future_table","sp_widget"],"hidden":["sp_widget"],"unsearched":["sys_script"],"denied":["future_denied"],"missing":[],"more":[]}`
	b.on("provider.find", result(page))
	r := c.ask("script.find", q).(*p.ScriptFindReply).Result
	wire, _ := json.Marshal(r)
	var coverage struct{ Hidden, Unsearched []string }
	if json.Unmarshal(wire, &coverage) != nil || len(r.Matches)+len(r.Denied) != 0 || !slices.Equal(coverage.Hidden, []string{"sp_widget"}) || !slices.Contains(coverage.Unsearched, "sys_script_include") || !slices.Contains(coverage.Unsearched, "sys_script") || slices.Contains(coverage.Unsearched, "sp_widget") {
		t.Fatal(string(wire))
	}
	b.on("provider.find", result(strings.Replace(page, `"future_denied"`, `"sp_widget"`, 1)))
	c.refused("script.find", q, "invalid_reply")
}

func TestFindReportsReplacement(t *testing.T) {
	h := hubFor(t)
	b := connect(t, h, "browser", "provider.register", "provider.read", "provider.find")
	b.ask("provider.register", instance(userA))
	b.on("provider.find", refuse("search_replaced"))
	connect(t, h, "cli", "script.find").refused("script.find", `{"origin":"`+origin+`","text":"Greeting"}`, "search_replaced")
}

func TestFindScripts(t *testing.T) {
	h := hubFor(t)
	const q = `{"origin":"` + origin + `","text":"Greeting"}`
	const page = `{"origin":"` + origin + `","userId":"` + userA + `","matches":[{"table":"sp_widget","kind":"Widget","recordId":"` + recID + `","name":"Greeting"}],"denied":["sys_script"],"missing":[],"more":["sp_widget"],"searched":["sp_widget"],"unsearched":[],"hidden":[]}`
	b := connect(t, h, "browser", "provider.register", "provider.read", "provider.find")
	b.ask("provider.register", instance(userA))
	b.on("provider.find", result(page))
	for _, kind := range []string{"cli", "vscode", "neovim"} {
		c := connect(t, h, kind, "script.find")
		got, ok := c.ask("script.find", q).(*p.ScriptFindReply)
		if !ok || len(got.Result.Matches) != 1 || len(got.Result.Denied) != 1 || len(got.Result.More) != 1 {
			t.Fatalf("%s: %+v", kind, got)
		}
		fields := got.Result.Matches[0].Fields
		if len(fields) != 5 || !fields[0].Writable || !fields[3].Writable || !fields[4].Writable {
			t.Fatal(fields)
		}
		if kind != "cli" {
			origins := c.ask("script.origins", `{}`).(*p.ScriptOriginsReply).Result.Origins
			if len(origins) != 1 || origins[0] != origin {
				t.Fatal(origins)
			}
		}
	}
	c := connect(t, h, "cli", "script.find")
	b.on("provider.find", result(strings.Replace(page, userA, userB, 1)))
	c.refused("script.find", q, "identity_changed")
	b.on("provider.find", result(strings.Replace(page, "sp_widget", "sys_script", 1)))
	c.refused("script.find", q, "invalid_reply")
	b.on("provider.find", refuse("method_not_found"))
	c.refused("script.find", q, "provider_outdated")
}
