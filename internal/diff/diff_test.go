package diff

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"testing"
)

func TestUnified(t *testing.T) {
	for name, tc := range map[string]struct{ a, b, want string }{
		"same":           {"a\nb\n", "a\nb\n", ""},
		"change":         {"a\nb\nc\n", "a\nx\nc\n", "@@ -1,3 +1,3 @@\n a\n-b\n+x\n c\n"},
		"from empty":     {"", "a\n", "@@ -0,0 +1 @@\n+a\n"},
		"to empty":       {"a\n", "", "@@ -1 +0,0 @@\n-a\n"},
		"no newline":     {"a\nb", "a\nb\n", "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n"},
		"line endings":   {"a\r\n", "a\n", "@@ -1 +1 @@\n-a\r\n+a\n"},
		"context":        {"1\n2\n3\n4\n5\n6\n7\n8\n9\n", "1\n2\n3\n4\n5\n6\n7\n8\nx\n", "@@ -6,4 +6,4 @@\n 6\n 7\n 8\n-9\n+x\n"},
		"separate hunks": {"a\n1\n2\n3\n4\n5\n6\n7\nb\n", "x\n1\n2\n3\n4\n5\n6\n7\ny\n", "@@ -1,4 +1,4 @@\n-a\n+x\n 1\n 2\n 3\n@@ -6,4 +6,4 @@\n 5\n 6\n 7\n-b\n+y\n"},
		"joined hunks":   {"a\n1\n2\n3\n4\n5\n6\nb\n", "x\n1\n2\n3\n4\n5\n6\ny\n", "@@ -1,8 +1,8 @@\n-a\n+x\n 1\n 2\n 3\n 4\n 5\n 6\n-b\n+y\n"},
	} {
		want := tc.want
		if want != "" {
			want = "--- old\n+++ new\n" + want
		}
		if got := Unified("old", "new", tc.a, tc.b); got != want {
			t.Errorf("%s:\n%s\nwant:\n%s", name, got, want)
		}
	}
}

func TestVisible(t *testing.T) {
	for name, tc := range map[string]struct{ text, want string }{
		"ordinary text":        {"\tvar λ = '字 😀';\n", "\tvar λ = '字 😀';\n"},
		"erase a line":         {"evil();\x1b[2K\x1b[1Aok();\n", "evil();<U+001B>[2K<U+001B>[1Aok();\n"},
		"C0 and DEL":           {"a\x00\x07\b\v\f\x7fb", "a<U+0000><U+0007><U+0008><U+000B><U+000C><U+007F>b"},
		"C1":                   {"a\u0085b\u009b2K", "a<U+0085>b<U+009B>2K"},
		"bare CR":              {"evil();\rok();  \n", "evil();<U+000D>ok();  \n"},
		"CR at the end":        {"a\r", "a<U+000D>"},
		"CR before CRLF":       {"a\r\r\n", "a<U+000D>\r\n"},
		"CRLF":                 {"a\r\nb\r\n", "a\r\nb\r\n"},
		"both line endings":    {"a\r\nb\n", "a<U+000D>\nb\n"},
		"bidirectional":        {"\u061c\u200e\u200f\u202a\u202e\u2066\u2069", "<U+061C><U+200E><U+200F><U+202A><U+202E><U+2066><U+2069>"},
		"zero width":           {"a\u200bb\u200c\u200d\u2060\ufeffc", "a<U+200B>b<U+200C><U+200D><U+2060><U+FEFF>c"},
		"hidden tag":           {"a\U000e0041", "a<U+E0041>"},
		"Unicode line breaks":  {"a\u2028b\u2029", "a<U+2028>b<U+2029>"},
		"bytes without UTF-8":  {"a\x9b2K\xff", "a<0x9B>2K<0xFF>"},
		"the replacement sign": {"a\ufffdb", "a\ufffdb"},
	} {
		if got := Visible(tc.text); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

func TestReadable(t *testing.T) {
	for name, tc := range map[string]struct{ a, b, want string }{
		"same":               {"a\x1b\n", "a\x1b\n", ""},
		"hidden change":      {"a();\n", "a();\x1b[1A\x1b[2K\n", "@@ -1 +1 @@\n-a();\n+a();<U+001B>[1A<U+001B>[2K\n"},
		"in the context":     {"\u202ea\nb\n", "\u202ea\nc\n", "@@ -1,2 +1,2 @@\n <U+202E>a\n-b\n+c\n"},
		"CRLF":               {"a\r\n", "b\r\n", "@@ -1 +1 @@\n-a\r\n+b\r\n"},
		"to LF":              {"a\r\n", "a\n", "@@ -1 +1 @@\n-a<U+000D>\n+a\n"},
		"to CRLF":            {"a\nb\n", "a\r\nb\r\n", "@@ -1,2 +1,2 @@\n-a\n-b\n+a<U+000D>\n+b<U+000D>\n"},
		"an LF among CRLF":   {"a\r\nb\r\n", "a\r\nb\n", "@@ -1,2 +1,2 @@\n a<U+000D>\n-b<U+000D>\n+b\n"},
		"half a line ending": {"a\r", "a\r\n", "@@ -1 +1 @@\n-a<U+000D>\n\\ No newline at end of file\n+a\r\n"},
	} {
		want := tc.want
		if want != "" {
			want = "--- old<U+202E>\n+++ new<U+009B>\n" + want
		}
		if got := Readable("old\u202e", "new\u009b", tc.a, tc.b); got != want {
			t.Errorf("%s:\n%q\nwant:\n%q", name, got, want)
		}
	}
}

// apply rebuilds the new text, which proves that a patch is complete.
func apply(t *testing.T, a, patch string) string {
	old := strings.SplitAfter(a, "\n")
	var out strings.Builder
	at := 0
	lines := strings.SplitAfter(patch, "\n")
	for i, line := range lines[2:] {
		if line == "" || line[0] == '\\' {
			continue
		}
		text := line[1:]
		if i+3 < len(lines) && strings.HasPrefix(lines[i+3], "\\") {
			text = strings.TrimSuffix(text, "\n")
		}
		switch line[0] {
		case '@':
			var start int
			fmt.Sscanf(line, "@@ -%d", &start)
			for start > 0 && at < start-1 {
				out.WriteString(old[at])
				at++
			}
		case '+':
			out.WriteString(text)
		default:
			if old[at] != text {
				t.Fatalf("line %d is %q, the patch says %q", at, old[at], text)
			}
			if line[0] == ' ' {
				out.WriteString(text)
			}
			at++
		}
	}
	return out.String() + strings.Join(old[min(at, len(old)):], "")
}

func TestRandom(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	text := func(n int) string {
		var b strings.Builder
		for range r.IntN(n) {
			b.WriteString(string(rune('a'+r.IntN(4))) + "\n")
		}
		return b.String() + strings.Repeat("z", r.IntN(2))
	}
	for range 500 {
		a, b := text(40), text(40)
		if a == b {
			continue
		}
		if got := apply(t, a, Unified("a", "b", a, b)); got != b {
			t.Fatalf("%q to %q gave %q", a, b, got)
		}
	}
}

// Two unrelated large scripts must not take minutes or gigabytes.
func TestLarge(t *testing.T) {
	var a, b strings.Builder
	for i := range 50000 {
		fmt.Fprintf(&a, "old %d\n", i)
		fmt.Fprintf(&b, "new %d\n", i)
	}
	if got := Unified("a", "b", a.String(), b.String()); strings.Count(got, "\n") != 100003 {
		t.Fatal(strings.Count(got, "\n"))
	}
}
