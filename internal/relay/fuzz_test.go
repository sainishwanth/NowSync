package relay

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"io"
	"net"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// maxRefusal is far below every real limit, so a refusal can always be sent.
const maxRefusal = 1024

var refusalSeeds = []string{
	hello,
	`{"jsonrpc":"2.0","id":"s2","method":"provider.update","params":{"text":"SECRET"}}`,
	`{"jsonrpc":"2.0","id":7,"result":{"text":"SECRET"}}`,
	`{"jsonrpc":"2.0","id":null,"method":"x"}`,
	`{"jsonrpc":"2.0","id":{"text":"SECRET"},"method":"provider.update"}`,
	`{"id":["SECRET"]}`,
	`{"id":"SECRET SECRET","method":"x"}`,
	`{"id":"` + strings.Repeat("S", 2000) + `","method":"x"}`,
	`{"id":"` + strings.Repeat("a", 128) + `","method":"x"}`,
	`{"id":0,"method":"x"}`, `{"id":-2147483648,"method":"x"}`, `{"id":2147483648,"method":"x"}`, `{"id":1.5}`,
	`{"id":1e400,"method":"x"}`,
	`{"id":1,"method":2}`,
	`{"id":1,"id":2}`,
	`{"method":"x"}`,
	`null`, `{`,
}

var plainID = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$`)

// answerID says on which ID a message is to be answered, written apart from the
// code that does it: on its own if that is usable, otherwise on null. Nobody
// waits for an answer to a message without an ID.
func answerID(message []byte) (id string, waits bool) {
	var sent struct {
		ID     jsontext.Value `json:"id"`
		Method *string        `json:"method"`
	}
	if json.Unmarshal(message, &sent) != nil || sent.ID == nil {
		return "", false
	}
	var s string
	if sent.ID.Kind() == '"' && json.Unmarshal(sent.ID, &s) == nil && plainID.MatchString(s) {
		return `"` + s + `"`, true
	}
	if n, err := strconv.ParseInt(string(sent.ID), 10, 32); err == nil {
		return strconv.FormatInt(n, 10), true
	}
	return "null", true
}

// checkRefusal verifies an error made by the relay for the message it replaces:
// a valid protocol failure that takes over a usable ID and nothing else.
func checkRefusal(t *testing.T, refusal, message []byte, code int32, outcome string) {
	t.Helper()
	if len(refusal) > maxRefusal {
		t.Fatal("refusal is large:", len(refusal))
	}
	reply, err := p.DecodeReply("session.hello", refusal)
	failure, ok := reply.(*p.Failure)
	if err != nil || !ok {
		t.Fatal("refusal is not a valid failure:", err)
	}
	if !reflect.DeepEqual(failure.Error, p.Fault{Code: code, Message: outcome, Data: p.ErrorData{Outcome: outcome}}) {
		t.Fatal("refusal holds more than a fixed code and outcome")
	}
	want, waits := answerID(message)
	if got, _ := answerID(refusal); !waits || got != want {
		t.Fatalf("refusal answers on %s, want %s", got, want)
	}
}

func FuzzForward(f *testing.F) {
	for _, seed := range refusalSeeds {
		f.Add([]byte(seed), uint16(8))
		f.Add([]byte(seed), uint16(65535))
	}
	f.Fuzz(func(t *testing.T, b []byte, limit uint16) {
		var onward, back [][]byte
		keep := func(to *[][]byte) func([]byte) error {
			return func(b []byte) error { *to = append(*to, bytes.Clone(b)); return nil }
		}
		if err := forward(b, int(limit), keep(&onward), keep(&back)); err != nil {
			t.Fatal(err)
		}
		if len(b) <= int(limit) {
			if len(back) != 0 || len(onward) != 1 || !bytes.Equal(onward[0], b) {
				t.Fatal("changed a message within the limit")
			}
			return
		}
		sent := append(onward, back...)
		if len(sent) > 1 {
			t.Fatal("answered twice")
		}
		if len(sent) == 0 {
			if _, waits := answerID(b); waits {
				t.Fatal("left the other side waiting")
			}
			return
		}
		checkRefusal(t, sent[0], b, -32000, "too_large")
		var header struct {
			Method *string `json:"method"`
		}
		if json.Unmarshal(b, &header) != nil || (header.Method != nil) != (len(back) == 1) {
			t.Fatal("refusal went to the wrong side")
		}
	})
}

// FuzzNoService runs the path on which the relay answers the first message
// itself, for both client framings, and checks who is let in from a browser.
func FuzzNoService(f *testing.F) {
	for _, seed := range refusalSeeds {
		f.Add([]byte(seed))
	}
	for _, kind := range []string{"cli", "vscode"} {
		f.Add([]byte(strings.Replace(hello, "browser", kind, 1)))
	}
	f.Add([]byte(strings.Replace(hello, `"major":1`, `"major":9`, 1)))
	f.Add([]byte(`{"jsonrpc":"2.0","id":1,"method":"job.inspect","params":{"jobId":"1"}}`))
	down := func() (net.Conn, error) { return nil, io.ErrClosedPipe }

	f.Fuzz(func(t *testing.T, first []byte) {
		if len(first) == 0 || len(first) > p.MaxFrame {
			return
		}
		var in, out bytes.Buffer
		header := []byte{0, 0, 0, 0}
		nativeOrder.PutUint32(header, uint32(len(first)))
		in.Write(header)
		in.Write(first)

		err := Run(Native(&in, &out), down)
		request, decodeErr := p.DecodeRequest(first)
		_, otherMajor := decodeErr.(*p.MajorMismatch)
		browser, ok := request.(*p.SessionHelloRequest)
		admitted := otherMajor || decodeErr == nil && ok && browser.Params.Kind == "browser"
		switch {
		case !admitted:
			if err != ErrHello || out.Len() != 0 {
				t.Fatal("let in something that is no browser hello:", err)
			}
		case err != io.ErrClosedPipe:
			t.Fatal(err)
		case out.Len() > 0:
			refusal, readErr := p.ReadNative(&out)
			if readErr != nil || out.Len() != 0 {
				t.Fatal("not one native frame", readErr)
			}
			checkRefusal(t, refusal, first, -32603, "internal_error")
		default:
			if _, waits := answerID(first); waits {
				t.Fatal("left the browser waiting")
			}
		}

		line, _, _ := bytes.Cut(first, []byte("\n"))
		if line = bytes.TrimSpace(line); len(line) == 0 {
			return
		}
		out.Reset()
		if err := Run(Lines(bytes.NewReader(line), &out), down); err != io.ErrClosedPipe {
			t.Fatal(err)
		}
		if out.Len() == 0 {
			if _, waits := answerID(line); waits {
				t.Fatal("left the editor waiting")
			}
			return
		}
		refusal, whole := bytes.CutSuffix(out.Bytes(), []byte("\n"))
		if !whole || bytes.ContainsRune(refusal, '\n') {
			t.Fatal("not one line")
		}
		checkRefusal(t, refusal, line, -32603, "internal_error")
	})
}

// FuzzLines compares the reader with the plain definition of the framing: the
// non-blank lines, without surrounding white space.
func FuzzLines(f *testing.F) {
	for _, stream := range []string{
		"", "\n", " \r\n\t\n", "a", "a\nb\n", hello + "\r\n\n" + `{"id":2}`, "  x  \n",
		strings.Repeat("y", 5000) + "\nz", strings.Repeat(" ", 4096) + "\n{}\n",
	} {
		f.Add([]byte(stream))
	}
	f.Fuzz(func(t *testing.T, stream []byte) {
		var want [][]byte
		var written []byte
		for _, line := range bytes.Split(stream, []byte("\n")) {
			if line = bytes.TrimSpace(line); len(line) > 0 {
				want = append(want, line)
				written = append(append(written, line...), '\n')
			}
		}
		var out bytes.Buffer
		codec := Lines(bytes.NewReader(stream), &out)
		for i := range want {
			got, err := codec.read()
			if err != nil || !bytes.Equal(got, want[i]) {
				t.Fatal("wrong message", i, err)
			}
			if err := codec.write(got); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := codec.read(); err != io.EOF {
			t.Fatal("read past the end", err)
		}
		if !bytes.Equal(out.Bytes(), written) {
			t.Fatal("written lines differ")
		}
	})
}
