package relay

import (
	"bytes"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const hello = `{"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":1,"clientId":"b","kind":"browser","wanted":[]}}`

type end struct {
	t       *testing.T
	in      *io.PipeWriter // towards the relay
	out     *io.PipeReader // from the relay
	service net.Conn
	done    chan error
}

func start(t *testing.T, codec func(io.Reader, io.Writer) Codec) *end {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	a, b := net.Pipe()
	b.SetDeadline(time.Now().Add(20 * time.Second))
	e := &end{t, inW, outR, b, make(chan error, 1)}
	go func() {
		e.done <- Run(codec(inR, outW), func() (net.Conn, error) { return a, nil })
		outW.Close()
	}()
	t.Cleanup(func() { inW.Close(); outR.Close(); b.Close() })
	return e
}

func (e *end) fromService() string {
	e.t.Helper()
	b, err := p.ReadFrame(e.service)
	if err != nil {
		e.t.Fatal(err)
	}
	return string(b)
}

func (e *end) finished() error {
	e.t.Helper()
	select {
	case err := <-e.done:
		return err
	case <-time.After(10 * time.Second):
		e.t.Fatal("still running")
	}
	return nil
}

func TestLines(t *testing.T) {
	e := start(t, Lines)
	go io.WriteString(e.in, hello+"\r\n\n"+`{"id":2}`+"\n")
	if got := e.fromService(); got != hello {
		t.Fatal(got)
	}
	if got := e.fromService(); got != `{"id":2}` {
		t.Fatal(got)
	}
	go p.WriteFrame(e.service, []byte(`{"text":"a\nb"}`))
	b := make([]byte, len(`{"text":"a\nb"}`)+1)
	if _, err := io.ReadFull(e.out, b); err != nil || string(b) != `{"text":"a\nb"}`+"\n" {
		t.Fatal(string(b), err)
	}
	e.in.Close()
	if err := e.finished(); err != nil {
		t.Fatal(err)
	}
	if _, err := p.ReadFrame(e.service); err != io.EOF {
		t.Fatal("left the service connection open", err)
	}
}

func TestServiceCloses(t *testing.T) {
	e := start(t, Lines)
	go io.WriteString(e.in, hello+"\n")
	e.fromService()
	e.service.Close()
	if err := e.finished(); err != nil {
		t.Fatal(err)
	}
}

func TestNative(t *testing.T) {
	e := start(t, Native)
	go p.WriteNative(e.in, []byte(hello))
	if got := e.fromService(); got != hello {
		t.Fatal(got)
	}
	// A reply that Chrome would refuse becomes an error for the same request.
	go p.WriteFrame(e.service, []byte(`{"jsonrpc":"2.0","id":7,"result":{"text":"`+strings.Repeat("x", p.MaxNative)+`"}}`))
	b, err := p.ReadNative(e.out)
	if err != nil {
		t.Fatal(err)
	}
	f, err := p.DecodeReply("field.open", b)
	if r, ok := f.(*p.Failure); err != nil || !ok || string(r.ID) != "7" || r.Error.Data.Outcome != "too_large" {
		t.Fatal(string(b))
	}
	// An oversized request goes back to the service, which waits for the answer.
	go p.WriteFrame(e.service, []byte(`{"jsonrpc":"2.0","id":"s1","method":"provider.update","params":{"text":"`+strings.Repeat("x", p.MaxNative)+`"}}`))
	if got := e.fromService(); !strings.Contains(got, `"id":"s1"`) || !strings.Contains(got, "too_large") {
		t.Fatal(got)
	}
	// Script text that is too large for the service ends its read, not the session.
	big := `{"jsonrpc":"2.0","id":"s2","result":{"text":"` + strings.Repeat("x", p.MaxFrame) + `"}}`
	go func() {
		var frame bytes.Buffer
		frame.Write([]byte{0, 0, 0, 0})
		frame.WriteString(big)
		nativeOrder.PutUint32(frame.Bytes(), uint32(len(big)))
		e.in.Write(frame.Bytes())
	}()
	if got := e.fromService(); !strings.Contains(got, `"id":"s2"`) || !strings.Contains(got, "too_large") || len(got) > 200 {
		t.Fatal(len(got))
	}
	go p.WriteNative(e.in, []byte(`{"id":3}`))
	if got := e.fromService(); got != `{"id":3}` {
		t.Fatal(got)
	}
}

// Whoever controls the browser side must not pass as another kind of client.
func TestNativeKind(t *testing.T) {
	for _, first := range []string{strings.Replace(hello, "browser", "cli", 1), `{"jsonrpc":"2.0","id":1,"method":"service.stop","params":{}}`, `{`} {
		var in, out bytes.Buffer
		if err := p.WriteNative(&in, []byte(first)); err != nil {
			t.Fatal(err)
		}
		err := Run(Native(&in, &out), func() (net.Conn, error) { t.Fatal("connected for", first); return nil, nil })
		if err != ErrHello {
			t.Error(first, err)
		}
	}
	other := strings.Replace(hello, `"major":1`, `"major":9`, 1)
	e := start(t, Native)
	go p.WriteNative(e.in, []byte(other))
	if got := e.fromService(); got != other {
		t.Fatal("the service has to explain the version", got)
	}
}

func TestNoService(t *testing.T) {
	var out bytes.Buffer
	err := Run(Lines(strings.NewReader(hello+"\n"), &out), func() (net.Conn, error) { return nil, io.ErrClosedPipe })
	if err != io.ErrClosedPipe {
		t.Fatal(err)
	}
	f, err := p.DecodeReply("session.hello", bytes.TrimSpace(out.Bytes()))
	if r, ok := f.(*p.Failure); err != nil || !ok || string(r.ID) != "1" || r.Error.Data.Outcome != "internal_error" {
		t.Fatal(out.String())
	}
	if err := Run(Lines(strings.NewReader(""), &out), nil); err != nil {
		t.Fatal("no input is a normal end", err)
	}
}
