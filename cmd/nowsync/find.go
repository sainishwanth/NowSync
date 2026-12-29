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
		return a.failed(err)
	}
	var b strings.Builder
	for _, note := range []struct {
		label  string
		tables []string
	}{{"Denied", r.Denied}, {"Missing", r.Missing}, {"Cut", r.More}} {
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
		b.WriteString("No matching scripts.")
	}
	return a.print(r, strings.TrimSuffix(b.String(), "\n"))
}
