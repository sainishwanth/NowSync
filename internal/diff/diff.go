// Package diff writes unified line diffs.
package diff

import (
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	context = 3
	// maxEdits bounds time and memory. Beyond it the differing part is shown as
	// one replacement, which is correct but not the shortest.
	maxEdits = 1000
)

type line struct {
	kind byte // ' ', '-' or '+'
	text string
}

// Unified returns an empty string when both texts are equal. It keeps every byte
// of them, so the result is a patch.
func Unified(oldName, newName, a, b string) string {
	return unified(oldName, newName, a, b, func(text string) string { return text })
}

// Readable is Unified for a person: it shows what Visible shows. When the two
// texts use both line endings, it marks every CRLF. Otherwise a line that changed
// only its ending would look the same twice.
func Readable(oldName, newName, a, b string) string {
	marked := mixed(a, b)
	return unified(Visible(oldName), Visible(newName), a, b, func(text string) string { return visible(text, marked) })
}

// Visible shows characters that could hide or reorder text on a terminal by their
// code, such as <U+001B>. Tabs and line endings stay. The CR of a CRLF is shown
// only in a text that also has lines without it.
func Visible(text string) string { return visible(text, mixed(text)) }

func mixed(texts ...string) bool {
	lines, long := 0, 0
	for _, text := range texts {
		lines += strings.Count(text, "\n")
		long += strings.Count(text, "\r\n")
	}
	return long > 0 && long < lines
}

func visible(text string, markCRLF bool) string {
	var out strings.Builder
	for i := 0; i < len(text); {
		r, size := utf8.DecodeRuneInString(text[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			// A terminal may still understand a single byte as a control.
			fmt.Fprintf(&out, "<0x%02X>", text[i])
		case r == '\n', r == '\t', r == '\r' && !markCRLF && strings.HasPrefix(text[i+1:], "\n"):
			out.WriteRune(r)
		// Cf holds the bidirectional and zero-width controls.
		case unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp):
			fmt.Fprintf(&out, "<U+%04X>", r)
		default:
			out.WriteRune(r)
		}
		i += size
	}
	return out.String()
}

func unified(oldName, newName, a, b string, show func(string) string) string {
	if a == b {
		return ""
	}
	lines := compare(split(a), split(b))
	var out strings.Builder
	fmt.Fprintf(&out, "--- %s\n+++ %s\n", oldName, newName)
	oldAt, newAt := 0, 0 // lines before index i
	for i := 0; i < len(lines); {
		if lines[i].kind == ' ' && !changeWithin(lines[i:], context) {
			oldAt++
			newAt++
			i++
			continue
		}
		// A hunk ends when more than two contexts of equal lines follow.
		end, equal := i, 0
		for j := i; j < len(lines) && equal <= 2*context; j++ {
			if lines[j].kind == ' ' {
				equal++
			} else {
				equal = 0
				end = j + 1
			}
		}
		end = min(end+context, len(lines))
		writeHunk(&out, lines[i:end], &oldAt, &newAt, show)
		i = end
	}
	return out.String()
}

func changeWithin(lines []line, n int) bool {
	return slices.ContainsFunc(lines[:min(n+1, len(lines))], func(l line) bool { return l.kind != ' ' })
}

func writeHunk(out *strings.Builder, lines []line, oldAt, newAt *int, show func(string) string) {
	oldLines, newLines := 0, 0
	for _, l := range lines {
		if l.kind != '+' {
			oldLines++
		}
		if l.kind != '-' {
			newLines++
		}
	}
	fmt.Fprintf(out, "@@ -%s +%s @@\n", span(*oldAt, oldLines), span(*newAt, newLines))
	for _, l := range lines {
		out.WriteByte(l.kind)
		out.WriteString(show(l.text))
		if !strings.HasSuffix(l.text, "\n") {
			out.WriteString("\n\\ No newline at end of file\n")
		}
	}
	*oldAt += oldLines
	*newAt += newLines
}

func span(before, count int) string {
	switch count {
	case 0:
		return fmt.Sprintf("%d,0", before)
	case 1:
		return fmt.Sprint(before + 1)
	}
	return fmt.Sprintf("%d,%d", before+1, count)
}

func split(s string) []string {
	lines := strings.SplitAfter(s, "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

func compare(a, b []string) []line {
	var head, tail []line
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		head = append(head, line{' ', a[0]})
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && a[len(a)-1] == b[len(b)-1] {
		tail = append(tail, line{' ', a[len(a)-1]})
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	slices.Reverse(tail)
	return slices.Concat(head, shortest(a, b), tail)
}

// shortest is the greedy algorithm by Myers. reach[k] is how far into a the best
// path with the current number of edits gets on diagonal k = x - y.
func shortest(a, b []string) []line {
	limit := min(len(a)+len(b), maxEdits)
	reach := make([]int, 2*limit+3)
	center := limit + 1
	var trace [][]int
	for edits := 0; edits <= limit; edits++ {
		trace = append(trace, slices.Clone(reach[center-edits:center+edits+1]))
		for k := -edits; k <= edits; k += 2 {
			x := 0
			if edits > 0 {
				x = step(reach[center-edits:center+edits+1], k, edits)
			}
			y := x - k
			for x < len(a) && y < len(b) && x >= 0 && y >= 0 && a[x] == b[y] {
				x++
				y++
			}
			reach[center+k] = x
			if x >= len(a) && y >= len(b) {
				return backtrack(a, b, trace)
			}
		}
	}
	var out []line
	for _, s := range a {
		out = append(out, line{'-', s})
	}
	for _, s := range b {
		out = append(out, line{'+', s})
	}
	return out
}

// step picks the better of an insertion and a deletion. row holds the diagonals
// from -edits to edits as they were with one edit less.
func step(row []int, k, edits int) int {
	if k == -edits || k != edits && row[k-1+edits] < row[k+1+edits] {
		return row[k+1+edits]
	}
	return row[k-1+edits] + 1
}

func backtrack(a, b []string, trace [][]int) []line {
	var out []line
	x, y := len(a), len(b)
	for edits := len(trace) - 1; edits > 0; edits-- {
		row, k := trace[edits], x-y
		insert := k == -edits || k != edits && row[k-1+edits] < row[k+1+edits]
		start := step(row, k, edits)
		for x > start {
			out = append(out, line{' ', a[x-1]})
			x--
			y--
		}
		if insert {
			out = append(out, line{'+', b[y-1]})
			y--
		} else {
			out = append(out, line{'-', a[x-1]})
			x--
		}
	}
	for x > 0 {
		out = append(out, line{' ', a[x-1]})
		x--
	}
	slices.Reverse(out)
	return out
}
