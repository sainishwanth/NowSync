package service

import (
	"encoding/json/v2"
	"fmt"
	"os"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const listAcme = `{"origin":"` + origin + `","scope":"x_acme_app"}`

func scopeReply(tables string) string {
	return `{"origin":"` + origin + `","userId":"` + userA + `","access":"present","scope":{"id":"` + userB + `","name":"x_acme_app"},"tables":[` + tables + `]}`
}

// page answers provider.list from a table with count records.
func page(count int) func(string) string {
	return func(params string) string {
		var q p.ProviderListParams
		if json.Unmarshal([]byte(params), &q) != nil {
			return refuse("invalid_params")("")
		}
		var list []string
		for i := int(q.Offset); i < min(count, int(q.Offset+q.Limit)); i++ {
			list = append(list, fmt.Sprintf(`{"id":"%032x","name":"Greeting"}`, i+1))
		}
		return listed(q, "present", strings.Join(list, ","))
	}
}

func listed(q p.ProviderListParams, access, records string) string {
	return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","table":"%s","scopeId":"%s","offset":%d,"access":"%s","records":[%s]}`,
		q.Origin, userA, q.Table, q.ScopeID, q.Offset, access, records)
}

func scopeParties(t *testing.T) (h *hub, b, c *party) {
	t.Helper()
	h = hubFor(t)
	b = connect(t, h, "browser", "provider.register", "provider.read", "provider.scope", "provider.list")
	if _, ok := b.ask("provider.register", instance(userA)).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return h, b, connect(t, h, "cli", "scope.list", "field.open")
}

func (c *party) scope() p.ScopeListResult {
	c.t.Helper()
	reply := c.ask("scope.list", listAcme)
	r, ok := reply.(*p.ScopeListReply)
	if !ok {
		c.t.Fatalf("scope.list: %+v", reply)
	}
	return r.Result
}

func TestScopeList(t *testing.T) {
	h, b, c := scopeParties(t)
	b.on("provider.scope", result(scopeReply(`{"table":"sp_widget","count":1},{"table":"sys_script_include","count":2500},{"table":"sys_ui_policy","count":3}`)))
	b.on("provider.list", func(params string) string {
		if strings.Contains(params, `"sp_widget"`) {
			return page(1)(params)
		}
		if strings.Contains(params, "sys_ui_policy") {
			t.Error("listed an unsupported table")
		}
		return page(2500)(params)
	})
	r := c.scope()
	if len(r.Fields) != 2505 || len(r.Problems) != 0 || r.Scope.ID != userB {
		t.Fatal(len(r.Fields), r.Problems, r.Scope)
	}
	if len(r.Skipped) != 1 || r.Skipped[0] != (p.TableCount{Table: "sys_ui_policy", Count: 3}) {
		t.Fatal(r.Skipped)
	}
	for i, field := range []string{"script", "template", "css", "client_script", "link", "script"} {
		if r.Fields[i].Field != field {
			t.Fatal(r.Fields[:6])
		}
	}
	if entries, _ := os.ReadDir(h.options.Workspace); len(entries) != 0 {
		t.Fatal("wrote a file")
	}
}

// Every table says what went wrong with it, and the others are still listed.
func TestScopeListProblems(t *testing.T) {
	_, b, c := scopeParties(t)
	b.on("provider.scope", result(scopeReply(`{"table":"sp_widget","count":1},{"table":"sys_script","count":1},{"table":"sys_script_client","count":3},{"table":"sys_script_include","count":2},{"table":"sys_ui_script","count":4000000000}`)))
	b.on("provider.list", func(params string) string {
		var q p.ProviderListParams
		json.Unmarshal([]byte(params), &q)
		switch q.Table {
		case "sp_widget":
			return refuse("timeout")("")
		case "sys_script":
			return listed(q, "denied", "")
		case "sys_script_client":
			// The instance counts three records and shows two.
			return page(2)(params)
		}
		return page(2)(params)
	})
	r := c.scope()
	var got []string
	for _, x := range r.Problems {
		access := ""
		if x.Access != nil {
			access = *x.Access
		}
		got = append(got, x.Table+" "+x.Outcome+" "+access)
	}
	if strings.Join(got, ",") != "sp_widget timeout ,sys_script field_unavailable denied,sys_script_client field_unavailable hidden,sys_ui_script too_large " {
		t.Fatal(got)
	}
	if len(r.Fields) != 4 {
		t.Fatal(r.Fields)
	}
}

func TestScopeListRefusals(t *testing.T) {
	_, b, c := scopeParties(t)
	none := `{"origin":"` + origin + `","userId":"` + userA + `","access":"%s","tables":[]}`
	b.on("provider.scope", result(fmt.Sprintf(none, "missing")))
	c.refused("scope.list", listAcme, "scope_not_found")
	b.on("provider.scope", result(fmt.Sprintf(none, "denied")))
	if data := c.refused("scope.list", listAcme, "field_unavailable"); data.Access == nil || *data.Access != "denied" {
		t.Fatal(data)
	}
	b.on("provider.scope", result(strings.Replace(scopeReply(""), "x_acme_app", "x_acme_other", 1)))
	c.refused("scope.list", listAcme, "invalid_reply")
	b.on("provider.scope", result(strings.Replace(scopeReply(""), userA, userB, 1)))
	c.refused("scope.list", listAcme, "identity_changed")
	// An extension from before this operation.
	b.on("provider.scope", refuse("method_not_found"))
	c.refused("scope.list", listAcme, "provider_outdated")
	c.refused("scope.list", strings.Replace(listAcme, "acmedev", "acmedevtest", 1), "provider_unavailable")
	b.refused("scope.list", listAcme, "unsupported")
}
