package main

import (
	"os"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const movedLine = "The record changed: revision 7, now 9. This field on the instance matches your base exactly."

// Somebody else changed another field. The push needs no other command, and says so.
func TestPushAfterAnotherFieldChanged(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	b := cloned(t, bin, strings.Replace(inClone, `"production":true`, `"production":false`, 1))
	file := b.ask("field.open", strings.Replace(openInNeovim, "neovim", "none", 1)).(*p.FieldOpenReply).Result.Path
	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	tool(t, bin, 0, "push", "enable", origin, "--yes")
	b.mu.Lock()
	was := b.reply
	b.reply = func(method string, params []byte) string {
		// The record is two revisions ahead of the ones that cloned counts.
		return strings.NewReplacer(`"revision":"8","updatedOn"`, `"revision":"10","updatedOn"`, `"revision":"8","scope"`, `"revision":"10","scope"`,
			`"revision":"7","scope"`, `"revision":"9","updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example","scope"`).Replace(was(method, params))
	}
	b.mu.Unlock()
	contains(t, tool(t, bin, 0, "push", file, "--yes"), "\n"+movedLine+" Last change by dev.example on 2026-01-02 03:04:05 UTC.\n", "verified")
}

func TestMovedNamesOnlyWhatIsKnown(t *testing.T) {
	by, on := "dev.example", "2026-01-02 03:04:05"
	for end, m := range map[string]p.RecordMoved{
		"": {}, " Last change by " + by + ".": {UpdatedBy: &by}, " Last change on " + on + " UTC.": {UpdatedOn: &on},
	} {
		m.FromRevision = "7"
		if got := movedText(m, "9"); got != movedLine+end {
			t.Error(got)
		}
	}
}
