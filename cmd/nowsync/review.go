package main

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/diff"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

var setID = regexp.MustCompile(`^[a-f0-9]{32}$`)

var reviewAdvice = func() map[p.Outcome]string {
	advice := maps.Clone(reportAdvice)
	advice["too_large"] = "the update set is too large for a review: it has more than 10,000 entries or more than 8 MiB of text; open it in ServiceNow"
	advice["set_unknown"] = "there is no current update set for you on this instance, the instance does not show it, or it could not be read just now; try again, choose one in ServiceNow if there is none, and check your roles: reading update sets usually needs an administrator role"
	return advice
}()

// review prints every entry of an update set, after what a person should look at. It only reads.
func (a app) review(ctx context.Context, c *client.Client) int {
	q := p.ReviewListParams{Origin: a.args[0]}
	advice := reviewAdvice
	if a.set != "" {
		q.UpdateSetID = &a.set
		advice = maps.Clone(advice)
		advice["set_unknown"] = "the instance has no update set with this sys_id, or does not show it to you; check the sys_id and your roles: reading update sets usually needs an administrator role"
	}
	got, e := c.ReviewList(ctx, q)
	if e == client.ErrUpgradeServer {
		return a.fail(errors.New("the running service is too old for a review; run nowsync stop and try again"), 5)
	}
	if e != nil {
		return a.failed(&notReported{e, advice})
	}
	return a.print(got, reviewText(got))
}

// inLine shows text of the instance within one line. A line break in a name would
// otherwise look like the next entry.
func inLine(text string) string {
	return diff.Visible(strings.NewReplacer("\n", "<U+000A>", "\r", "<U+000D>", "\t", "<U+0009>").Replace(text))
}

func textOr(text *p.Text, missing string) string {
	if text == nil {
		return "[" + missing + " not shown]"
	}
	if *text == "" {
		return "[" + missing + " empty]"
	}
	return inLine(*text)
}

func scopeText(scope *p.ReviewScope) string {
	if scope == nil {
		return "application [not shown]"
	}
	if scope.Name == nil || *scope.Name == "" {
		return "application " + scope.ID
	}
	return "application " + inLine(*scope.Name)
}

// changedText says who changed an entry and when, as far as the instance shows it.
func changedText(by *p.Text, on *p.Stamp) string {
	text := ""
	if by != nil && *by != "" {
		text += " by " + inLine(*by)
	}
	if on != nil {
		text += " on " + *on + " UTC"
	}
	if text != "" {
		text = ", changed" + text
	}
	return text
}

func reviewText(r p.ReviewListResult) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Update set: %s (%s), %s\n", textOr(r.UpdateSet.Name, "name"), textOr(r.UpdateSet.State, "state"), scopeText(r.UpdateSet.Scope))
	fmt.Fprintf(&b, "Instance: %s, read as %s\n", r.Origin, r.User.Name)
	fmt.Fprintf(&b, "Entries: %d; hidden from you: %d\n", len(r.Entries), r.Hidden)
	if len(r.Entries) > 0 || len(r.Attention) > 0 {
		b.WriteString("\nThings to look at\n")
	}
	for _, point := range r.Attention {
		b.WriteString("  - " + inLine(point.Text) + "\n")
	}
	if len(r.Entries) == 0 {
		if r.Hidden > 0 {
			fmt.Fprintf(&b, "\nThe instance counts %s, but it shows none of them to you. Check your roles. Reading update sets usually needs an administrator role.", counted(int(r.Hidden), "entry", "entries"))
		} else {
			b.WriteString("\nThe instance reports no entries in this update set.")
		}
		return b.String()
	}
	if len(r.Attention) == 0 {
		b.WriteString("  - None of the checks found something. They read this list, not the records, so this does not show that the set is safe.\n")
	}

	b.WriteString("\nPossible overlaps: the same name in another update set in progress\n")
	targets := map[string]*p.Text{}
	for _, e := range r.Entries {
		if e.Name != nil && targets[*e.Name] == nil {
			targets[*e.Name] = e.TargetName
		}
	}
	for _, o := range r.Overlaps.Found {
		fmt.Fprintf(&b, "  - %s (%s): in %s, %s%s\n", textOr(targets[o.Name], "target"), inLine(o.Name), textOr(o.UpdateSet.Name, "name"), scopeText(o.UpdateSet.Scope), changedText(o.UpdatedBy, o.UpdatedOn))
	}
	if checked := r.Overlaps.Checked; len(r.Overlaps.Found) == 0 && checked > 0 {
		fmt.Fprintf(&b, "  - None found for the %s checked, as far as the instance shows you.\n", counted(int(checked), "name", "names"))
	}
	for _, note := range r.Overlaps.Notes {
		b.WriteString("  - " + inLine(note) + "\n")
	}

	// The service sends the entries in order of their type.
	for i := 0; i < len(r.Entries); {
		kind, end := textOr(r.Entries[i].Type, "type"), i
		for end < len(r.Entries) && textOr(r.Entries[end].Type, "type") == kind {
			end++
		}
		fmt.Fprintf(&b, "\n%s (%d)\n", kind, end-i)
		for _, e := range r.Entries[i:end] {
			fmt.Fprintf(&b, "  %s %s (%s)%s", textOr(e.Action, "action"), textOr(e.TargetName, "target"), textOr(e.Name, "name"), changedText(e.UpdatedBy, e.UpdatedOn))
			if e.Scope != nil && (r.UpdateSet.Scope == nil || r.UpdateSet.Scope.ID != e.Scope.ID) {
				b.WriteString(", " + scopeText(e.Scope))
			}
			if e.ReplaceOnUpgrade != nil && *e.ReplaceOnUpgrade {
				b.WriteString(", replace on upgrade")
			}
			b.WriteString("\n")
		}
		i = end
	}
	return strings.TrimSuffix(b.String(), "\n")
}

func counted(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
