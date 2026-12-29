package main

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

var findText = regexp.MustCompile(`^[\p{L}\p{M}\p{Nd} _.-]{2,80}$`)

func (a app) find(ctx context.Context, c *client.Client) int {
	r, err := c.Find(ctx, p.ScriptFindParams{Origin: a.args[0], Text: a.args[1]})
	if err == client.ErrUpgradeServer {
		return a.fail(fmt.Errorf("the running service is too old for find; run nowsync stop and try again"), 5)
	}
	if err != nil {
		return a.failed(&notReported{err, map[p.Outcome]string{
			"account_ambiguous": reportAdvice["account_ambiguous"],
			"identity_changed":  reportAdvice["identity_changed"],
			"search_replaced":   "another search was started; try again",
		}})
	}
	var b strings.Builder
	for _, note := range []struct {
		label  string
		tables []string
	}{{"Your account cannot read", r.Denied}, {"Not on this instance", r.Missing}, {"More matches exist, use a longer text", r.More},
		{"Some matching scripts are hidden from your account", r.Hidden}, {"Not searched", r.Unsearched}} {
		if len(note.tables) > 0 {
			fmt.Fprintf(&b, "%s: %s\n", note.label, strings.Join(note.tables, ", "))
		}
	}
	for _, m := range r.Matches {
		fmt.Fprintf(&b, "%s — %s (%s)\n  %s %s", textOr(m.Name, "name"), inLine(m.Kind), textOr(m.Scope, "scope"), m.Table, m.RecordID)
		for _, f := range m.Fields {
			fmt.Fprintf(&b, "  %s", f.Field)
			if !f.Writable {
				b.WriteString(" (open only)")
			}
		}
		b.WriteByte('\n')
	}
	if b.Len() == 0 {
		b.WriteString("None that your account can see.")
	}
	return a.print(r, strings.TrimSuffix(b.String(), "\n"))
}
