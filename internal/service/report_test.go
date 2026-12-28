package service

import (
	"encoding/json/v2"
	"fmt"
	"os"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const (
	reportAcme = `{"origin":"` + origin + `"}`
	setA       = "44444444444444444444444444444444"
)

func inSet(user, set string) string {
	return strings.Replace(instance(user), `"production"`, `"updateSet":{"id":"`+set+`","name":"Greeting work","state":"in progress"},"production"`, 1)
}

// entries answers provider.updates like an instance that counts count entries and shows the first visible ones.
func entries(count, visible int) func(string) string {
	return func(params string) string {
		var q p.ProviderUpdatesParams
		if json.Unmarshal([]byte(params), &q) != nil {
			return refuse("invalid_params")("")
		}
		var list []string
		for i := int(q.Offset); i < min(visible, int(q.Offset+q.Limit)); i++ {
			list = append(list, fmt.Sprintf(`{"id":"%032x","table":"sys_script_include","recordId":"%032x","name":"Greeting"}`, i+1, i+100_001))
		}
		return updatesReply(q, "present", count, strings.Join(list, ","))
	}
}

func updatesReply(q p.ProviderUpdatesParams, access string, count int, list string) string {
	return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":%d,"access":"%s","count":%d,"entries":[%s]}`,
		q.Origin, userA, q.UpdateSetID, q.Offset, access, count, list)
}

// The registration names no update set, so a report that trusted it would be out of date.
func reportParties(t *testing.T, kind string) (h *hub, b, c *party) {
	t.Helper()
	h = hubFor(t)
	b = connect(t, h, "browser", "provider.register", "provider.read", "provider.identity", "provider.updates")
	b.on("provider.identity", result(inSet(userA, setA)))
	if _, ok := b.ask("provider.register", instance(userA)).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return h, b, connect(t, h, kind, "report.updates")
}

func (c *party) report() p.ReportUpdatesResult {
	c.t.Helper()
	reply := c.ask("report.updates", reportAcme)
	r, ok := reply.(*p.ReportUpdatesReply)
	if !ok {
		c.t.Fatalf("report.updates: %+v", reply)
	}
	return r.Result
}

func TestReportUpdates(t *testing.T) {
	// Every client but a browser gets the same answer.
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		h, b, c := reportParties(t, kind)
		b.on("provider.updates", entries(2500, 2400))
		r := c.report()
		if r.UpdateSet.ID != setA || r.User.ID != userA || r.Origin != origin || len(r.Records) != 2400 || r.Hidden != 100 || r.Unnamed != 0 {
			t.Fatal(kind, r.UpdateSet, r.User, len(r.Records), r.Hidden, r.Unnamed)
		}
		if first := r.Records[0]; first.Table != "sys_script_include" || first.RecordID != fmt.Sprintf("%032x", 100_001) || *first.Name != "Greeting" {
			t.Fatal(first)
		}
		if files, _ := os.ReadDir(h.options.Workspace); len(files) != 0 {
			t.Fatal("wrote a file")
		}
		if status, err := h.pushStatus(origin); err != nil || status.Enabled {
			t.Fatal("enabled push", err)
		}
		if jobs, err := h.store.Jobs(); err != nil || len(jobs) != 0 {
			t.Fatal("staged a push", err)
		}
	}
}

func TestReportUpdatesCounts(t *testing.T) {
	_, b, c := reportParties(t, "cli")
	record := func(id, target string) string {
		return `{"id":"` + strings.Repeat(id, 32) + `","table":"sys_script","recordId":"` + strings.Repeat(target, 32) + `"}`
	}
	for _, x := range []struct {
		name                     string
		count                    int
		list                     string
		records, hidden, unnamed int
	}{
		{"empty", 0, "", 0, 0, 0},
		{"nothing visible", 3, "", 0, 3, 0},
		{"no sys_id in the entry", 2, record("a", "1") + `,{"id":"` + strings.Repeat("b", 32) + `"}`, 1, 0, 1},
		{"two entries of one record", 2, record("a", "1") + "," + record("b", "1"), 1, 0, 0},
		{"added after the count", 1, record("a", "1") + "," + record("b", "2"), 2, 0, 0},
	} {
		b.on("provider.updates", func(params string) string {
			var q p.ProviderUpdatesParams
			json.Unmarshal([]byte(params), &q)
			return updatesReply(q, "present", x.count, x.list)
		})
		if r := c.report(); len(r.Records) != x.records || int(r.Hidden) != x.hidden || int(r.Unnamed) != x.unnamed {
			t.Errorf("%s: %+v", x.name, r)
		}
	}
}

func TestReportUpdatesRefusals(t *testing.T) {
	_, b, c := reportParties(t, "cli")
	q := p.ProviderUpdatesParams{Origin: origin, UpdateSetID: setA}
	answer := func(body string) { b.on("provider.updates", func(string) string { return body }) }
	good := updatesReply(q, "present", 0, "")

	answer(updatesReply(q, "denied", 0, ""))
	if data := c.refused("report.updates", reportAcme, "field_unavailable"); data.Access == nil || *data.Access != "denied" {
		t.Fatal(data)
	}
	answer(updatesReply(q, "present", maxRecords+1, ""))
	c.refused("report.updates", reportAcme, "too_large")
	answer(strings.Replace(good, setA, userB, 1))
	c.refused("report.updates", reportAcme, "invalid_reply")
	answer(updatesReply(q, "present", 1, `{"id":"`+recID+`","table":"sys_script"}`))
	c.refused("report.updates", reportAcme, "invalid_reply")
	answer(strings.Replace(good, userA, userB, 1))
	c.refused("report.updates", reportAcme, "identity_changed")
	// A later page that fails must not leave a partial report.
	b.on("provider.updates", func(params string) string {
		if strings.Contains(params, `"offset":0`) {
			return entries(1500, 1500)(params)
		}
		return refuse("timeout")("")
	})
	c.refused("report.updates", reportAcme, "timeout")
	// An extension from before this operation.
	answer(refuse("method_not_found")(""))
	c.refused("report.updates", reportAcme, "provider_outdated")

	b.on("provider.updates", nil) // From here on, asking for entries fails the test.
	b.on("provider.identity", result(instance(userA)))
	c.refused("report.updates", reportAcme, "set_unknown")
	c.refused("report.updates", strings.Replace(reportAcme, "acmedev", "acmedevtest", 1), "provider_unavailable")
	b.refused("report.updates", reportAcme, "unsupported")
}

// An older extension answers method_not_found to a request that it does not know.
func TestOlderExtensionLosesOnlyOneOperation(t *testing.T) {
	h := hubFor(t)
	b, c, r := push(t, h, greeting("before"), "after")
	b.on("provider.updates", refuse("method_not_found"))
	connect(t, h, "cli", "report.updates").refused("report.updates", reportAcme, "provider_outdated")
	if j := commit(c, r); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	b.openField("sys_script_include", "script")
}
