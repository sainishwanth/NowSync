package protocol

import (
	"bytes"
	"encoding/binary"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/iotest"

	v1 "github.com/sainishwanth/NowSync/contracts/v1"
)

const fuzzHello = `{"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":1,"clientId":"local","kind":"cli","wanted":[{"name":"read","version":1}]}}`

// seedFixtures adds the shared contract fixtures.
func seedFixtures(f *testing.F, add func(method, wire string)) {
	f.Helper()
	data, err := os.ReadFile("../../contracts/v1/fixtures/messages.json")
	if err != nil {
		f.Fatal(err)
	}
	var cases []struct {
		Name    string `json:"name"`
		Valid   bool   `json:"valid"`
		ReplyTo string `json:"replyTo"`
		Wire    string `json:"wire"`
	}
	if json.Unmarshal(data, &cases) != nil || len(cases) == 0 {
		f.Fatal("invalid fixture file")
	}
	for _, c := range cases {
		add(c.ReplyTo, c.Wire)
	}
}

func generic(t *testing.T, b []byte) any {
	t.Helper()
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal("not JSON:", err)
	}
	return v
}

// kept walks the schema: every value the schema knows must survive re-encoding
// unchanged, and nothing may appear that was not sent.
func kept(t *testing.T, n v1.Node, at string, in, out any) {
	t.Helper()
	if name := n.Name(); name != "" {
		n = schema.Defs[name]
	}
	switch n.Type {
	case "object":
		a, b := in.(map[string]any), out.(map[string]any)
		for k := range b {
			if _, ok := a[k]; !ok {
				t.Errorf("%s.%s appeared on re-encoding", at, k)
			}
		}
		for _, k := range slices.Sorted(maps.Keys(a)) {
			child, known := n.Properties[k]
			if !known {
				continue
			}
			v, ok := b[k]
			if !ok && child.Name() == "Text" && a[k] == "" && !slices.Contains(n.Required, k) {
				// omitempty drops this. Our Go code never sends an optional text, so
				// no message loses one; TestEmptyText checks that they are read.
				continue
			}
			if !ok {
				t.Errorf("%s.%s was lost on re-encoding", at, k)
			} else {
				kept(t, child, at+"."+k, a[k], v)
			}
		}
	case "array":
		a, b := in.([]any), out.([]any)
		if len(a) != len(b) {
			t.Fatalf("%s changed length", at)
		}
		for i := range a {
			kept(t, *n.Items, at+"[]", a[i], b[i])
		}
	default:
		if !reflect.DeepEqual(in, out) {
			t.Errorf("%s changed value", at)
		}
	}
}

// survives checks an accepted message: it can be sent on, is no larger, stays
// valid, keeps what it said and encodes the same way the second time.
func survives(t *testing.T, def string, wire []byte, msg any, decode func([]byte) (any, error)) {
	t.Helper()
	out, err := json.Marshal(msg)
	if err != nil {
		t.Fatal("accepted message cannot be encoded:", err)
	}
	if len(out) > len(wire) || len(out) > MaxFrame {
		t.Fatal("re-encoding grew the message", len(wire), len(out))
	}
	again, err := decode(out)
	if err != nil {
		t.Fatal("re-encoded message is refused:", err)
	}
	second, err := json.Marshal(again)
	if err != nil || !bytes.Equal(out, second) {
		t.Fatal("encoding is not stable", err)
	}
	kept(t, schema.Defs[def], def, generic(t, wire), generic(t, out))
}

// refused checks that an error is one of the fixed ones, which cannot echo input.
func refused(t *testing.T, msg any, err error) {
	t.Helper()
	if err != ErrMessage || msg != nil {
		t.Fatalf("refusal is not the fixed one: %T %v", msg, err)
	}
}

// An empty script is a value. It must not look like a text that was left out.
func TestEmptyText(t *testing.T) {
	// The one text that Go sends to a client which writes it.
	if out, err := json.Marshal(ProviderUpdateParams{}); err != nil || !bytes.Contains(out, []byte(`"text":""`)) {
		t.Error("an update that clears a script has no text", err)
	}
	for member, present := range map[string]bool{`"text":"",`: true, ``: false} {
		request, err := DecodeRequest([]byte(`{"jsonrpc":"2.0","id":1,"method":"edit.stage","params":{"handle":"h",` + member + `"intent":"explicit","operationId":"op"}}`))
		if err != nil {
			t.Fatal(err)
		}
		reply, err := DecodeReply("provider.read", []byte(`{"jsonrpc":"2.0","id":"s1","result":{"origin":"https://acmedev.service-now.com","table":"sys_script_include","recordId":"11111111111111111111111111111111","userId":"22222222222222222222222222222222","fields":[{"field":"script",`+member+`"access":"present"}],"revision":"7"}}`))
		if err != nil {
			t.Fatal(err)
		}
		for _, text := range []*Text{request.(*EditStageRequest).Params.Text, reply.(*ProviderReadReply).Result.Fields[0].Text} {
			if (text != nil) != present || present && *text != "" {
				t.Error("empty and missing text confused, present =", present)
			}
		}
	}
}

func FuzzDecodeRequest(f *testing.F) {
	seedFixtures(f, func(_, wire string) { f.Add([]byte(wire)) })
	for _, wire := range []string{
		fuzzHello,
		`{"jsonrpc":"2.0","id":0,"method":"edit.stage","params":{"handle":"h","text":"λ\r\n","intent":"explicit","operationId":"op"}}`,
		`{"jsonrpc":"2.0","id":0,"method":"edit.stage","params":{"handle":"h","text":"","intent":"explicit","operationId":"op"}}`,
		`{"jsonrpc":"2.0","id":"q1","method":"session.hello","params":{"major":2,"kind":"zed"},"trace":1}`,
		`{"jsonrpc":"2.0","method":"events.resume","params":{"cursor":4294967295}}`,
		`{"jsonrpc":"2.0","id":-2147483648,"method":"service.stop","params":{}}`,
		`{"jsonrpc":"2.0","id":1,"method":"field.open","params":{"origin":"https://acmedev.service-now.com","table":"sys_script_include","recordId":"11111111111111111111111111111111","field":"script"}}`,
		`{"jsonrpc":"2.0","id":1,"method":"job.list","params":{},"SECRET":1}`,
		`{"jsonrpc":"2.0","method":"events.resume","params":{"cursor":0},"method":"job.inspect"}`,
		"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"\xff\"}",
		`{"method":7}`, `null`, `[]`, `{`, "\xff",
	} {
		f.Add([]byte(wire))
	}

	// Too large for the fuzzer to reach by mutation.
	padded := []byte(fuzzHello + strings.Repeat(" ", MaxFrame-len(fuzzHello)))
	if _, err := DecodeRequest(padded); err != nil {
		f.Fatal("refused a message of exactly the limit:", err)
	}
	if msg, err := DecodeRequest(append(padded, ' ')); msg != nil || err != ErrMessage {
		f.Fatal("accepted a message over the limit")
	}

	f.Fuzz(func(t *testing.T, p []byte) {
		msg, err := DecodeRequest(p)
		var mismatch *MajorMismatch
		switch {
		case errors.As(err, &mismatch):
			if err != error(mismatch) || err.Error() != "client must upgrade" && err.Error() != "server must upgrade" {
				t.Fatal("unexpected mismatch text")
			}
			hello, ok := msg.(*SessionHelloRequest)
			if !ok {
				t.Fatalf("mismatch without a hello: %T", msg)
			}
			major := hello.Params.Major
			if major == 1 || (major == 0) != (mismatch.Upgrade == "client") {
				t.Fatal("wrong side must upgrade", major, mismatch.Upgrade)
			}
			want := SessionHelloRequest{ID: hello.ID, JSONRPC: "2.0", Method: "session.hello", Params: SessionHelloParams{Major: major}}
			if !reflect.DeepEqual(*hello, want) {
				t.Fatal("partial hello carries more than the ID and major")
			}
			if hello.ID != nil && !valid(schema.Defs["ID"], jsontext.Value(*hello.ID)) {
				t.Fatal("unvalidated ID")
			}
		case err != nil:
			refused(t, msg, err)
		default:
			if len(p) > MaxFrame || msg == nil {
				t.Fatal("accepted", len(p))
			}
			method := reflect.ValueOf(msg).Elem().FieldByName("Method").String()
			op, ok := operations[method]
			if !ok || reflect.TypeOf(msg) != reflect.TypeOf(op.request()) {
				t.Fatalf("type %T does not match the method", msg)
			}
			if IsReply(p) {
				t.Fatal("a request also passes as a reply")
			}
			survives(t, op.name+"Request", p, msg, DecodeRequest)
		}
	})
}

func FuzzDecodeReply(f *testing.F) {
	seedFixtures(f, func(method, wire string) {
		if method != "" {
			f.Add(method, []byte(wire))
		}
	})
	for _, c := range [][2]string{
		{"provider.read", `{"jsonrpc":"2.0","id":1,"result":{"origin":"https://acmedev.service-now.com","table":"sys_script_include","recordId":"11111111111111111111111111111111","userId":"22222222222222222222222222222222","fields":[{"field":"script","access":"present","text":""}],"name":"Greeting","revision":"7"}}`},
		{"job.inspect", `{"jsonrpc":"2.0","id":"a","result":{"state":"verified","evidence":[]},"more":true}`},
		{"field.open", `{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"held","data":{"outcome":"wrong_scope"}}}`},
		{"unknown", `{"jsonrpc":"2.0","id":1,"result":{}}`},
		{"job.list", `{"jsonrpc":"2.0","id":1,"result":{"jobs":[]},"method":"SECRET"}`},
		{"job.list", `null`},
	} {
		f.Add(c[0], []byte(c[1]))
	}

	// Too large for the fuzzer to reach by mutation.
	const small = `{"jsonrpc":"2.0","id":1,"result":{"jobs":[]}}`
	padded := []byte(small + strings.Repeat(" ", MaxFrame-len(small)))
	if _, err := DecodeReply("job.list", padded); err != nil {
		f.Fatal("refused a reply of exactly the limit:", err)
	}
	if msg, err := DecodeReply("job.list", append(padded, ' ')); msg != nil || err != ErrMessage {
		f.Fatal("accepted a reply over the limit")
	}

	f.Fuzz(func(t *testing.T, method string, p []byte) {
		msg, err := DecodeReply(method, p)
		if err != nil {
			refused(t, msg, err)
			return
		}
		if len(p) > MaxFrame || msg == nil {
			t.Fatal("accepted", len(p))
		}
		fields, ok := generic(t, p).(map[string]any)
		if !ok {
			t.Fatal("accepted a reply that is no object")
		}
		def := "Failure"
		if _, failed := msg.(*Failure); !failed {
			op, known := operations[method]
			if !known || reflect.TypeOf(msg) != reflect.TypeOf(op.reply()) {
				t.Fatalf("type %T does not match the method", msg)
			}
			def = op.name + "Reply"
		}
		if _, failed := fields["error"]; failed != (def == "Failure") {
			t.Fatal("result and error confused")
		}
		if !IsReply(p) {
			t.Fatal("a reply does not pass as one")
		}
		if _, err := DecodeRequest(p); err == nil {
			t.Fatal("a reply also passes as a request")
		}
		survives(t, def, p, msg, func(b []byte) (any, error) { return DecodeReply(method, b) })
	})
}

func FuzzRequestError(f *testing.F) {
	for _, wire := range []string{
		`{`, `[]`, `null`, `""`,
		`{"jsonrpc":"2.0","id":1,"method":"nope","params":{}}`,
		`{"jsonrpc":"2.0","id":"q","method":"field.open","params":{"origin":"SECRET"}}`,
		`{"jsonrpc":"2.0","id":{"SECRET":1},"method":"field.open"}`,
		`{"jsonrpc":"2.0","method":"events.resume","params":1}`,
		`{"jsonrpc":"1.0","id":1,"method":"job.list"}`,
		`{"jsonrpc":"2.0","id":1,"method":"job.list","SECRET":1}`,
		`{"jsonrpc":"2.0","id":1,"id":2}`,
	} {
		f.Add([]byte(wire))
	}
	outcomes := map[Code]Outcome{-32700: "parse_error", -32600: "invalid_request", -32601: "method_not_found", -32602: "invalid_params"}

	f.Fuzz(func(t *testing.T, b []byte) {
		r := RequestError(b)
		if r == nil {
			fields, ok := generic(t, b).(map[string]any)
			if !ok || fields["jsonrpc"] != "2.0" {
				t.Fatal("ignored something that is no notification")
			}
			if _, ok := fields["method"].(string); !ok {
				t.Fatal("ignored something without a method")
			}
			if _, ok := fields["id"]; ok {
				t.Fatal("ignored a request")
			}
			return
		}
		want, ok := outcomes[r.Error.Code]
		if !ok || r.JSONRPC != "2.0" || !reflect.DeepEqual(r.Error, Fault{Code: r.Error.Code, Message: want, Data: ErrorData{Outcome: want}}) {
			t.Fatal("refusal holds more than a fixed code and outcome")
		}
		if string(r.ID) != "null" {
			var fields map[string]jsontext.Value
			if json.Unmarshal(b, &fields) != nil || !bytes.Equal(r.ID, fields["id"]) || !valid(schema.Defs["ID"], jsontext.Value(r.ID)) {
				t.Fatal("reflected an ID that was not validated")
			}
		}
		out, err := json.Marshal(r)
		if err != nil || len(out) > 1024 {
			t.Fatal("refusal cannot be sent or is large", len(out), err)
		}
		if reply, err := DecodeReply("job.list", out); err != nil || reflect.TypeOf(reply) != reflect.TypeFor[*Failure]() {
			t.Fatal("refusal is not a valid failure", err)
		}
	})
}

func FuzzHello(f *testing.F) {
	for _, wire := range []string{
		fuzzHello,
		`{"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":9,"clientId":"b","kind":"browser","wanted":[{"name":"guard","version":2},{"name":"push","version":1}],"workspace":"w","audience":"a","locale":"en"}}`,
		`{"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":0,"clientId":"b","kind":"cli","wanted":[{"name":"read","version":1},{"name":"read","version":2}]}}`,
		`{"jsonrpc":"2.0","id":"q","method":"session.hello","params":{"major":0}}`,
		`{"jsonrpc":"2.0","id":"q","method":"session.hello","params":{"major":1.5}}`,
		`{"jsonrpc":"2.0","id":"q","method":"session.hello","params":{"major":4294967295,"minor":-1,"clientId":"../x","kind":"root","wanted":null}}`,
	} {
		f.Add([]byte(wire), uint32(1))
	}
	available := []Capability{{"read", 1}, {"guard", 1}, {"job.inspect", 1}}

	f.Fuzz(func(t *testing.T, wire []byte, minor uint32) {
		msg, err := DecodeRequest(wire)
		hello, ok := msg.(*SessionHelloRequest)
		if err != nil || !ok {
			return
		}
		h := hello.Params
		if h.Major != 1 {
			t.Fatal("decoded another major", h.Major)
		}
		names := map[string]bool{}
		duplicate := false
		for _, want := range h.Wanted {
			duplicate = duplicate || names[want.Name]
			names[want.Name] = true
		}
		got, err := Negotiate(h, minor, available)
		if duplicate {
			if err != ErrMessage || !reflect.DeepEqual(got, SessionHelloResult{}) {
				t.Fatal("accepted a capability twice", err)
			}
			return
		}
		if err != nil {
			t.Fatal("refused a decoded hello:", err)
		}
		if got.Major != 1 || got.Minor != min(minor, h.Minor) || len(got.Enabled)+len(got.Disabled) != len(h.Wanted) {
			t.Fatal("wrong result")
		}
		enabled, disabled := got.Enabled, got.Disabled
		for _, want := range h.Wanted {
			if len(enabled) > 0 && enabled[0] == want {
				if !slices.Contains(available, want) {
					t.Fatal("enabled what is not available")
				}
				enabled = enabled[1:]
			} else if len(disabled) > 0 && disabled[0].Name == want.Name && !slices.Contains(available, want) {
				disabled = disabled[1:]
			} else {
				t.Fatal("a wanted capability is not answered in order")
			}
		}
		id := ID("1")
		out, err := json.Marshal(SessionHelloReply{ID: id, JSONRPC: "2.0", Result: got})
		if err != nil {
			t.Fatal(err)
		}
		if len(out) <= MaxFrame {
			if _, err := DecodeReply("session.hello", out); err != nil {
				t.Fatal("result is not a valid reply:", err)
			}
		}
	})
}

// FuzzReadFrame covers both framings, whole and one byte at a time.
func FuzzReadFrame(f *testing.F) {
	for _, stream := range []string{
		"", "x", "\x00\x00\x00\x00", "\x00\x00\x00\x02ok", "\x02\x00\x00\x00ok", "\x00\x00\x00\x02o",
		"\x00\x00\x00\x02", "\x00\x80\x00\x01", "\x01\x00\x00\x04", "\xff\xff\xff\xff",
		"\x00\x00\x00\x01a\x00\x00\x00\x01b", "\x01\x00\x00\x00a\x01\x00\x00\x00b",
	} {
		f.Add([]byte(stream))
	}
	framings := []struct {
		read        func(io.Reader) ([]byte, error)
		write       func(io.Writer, []byte) error
		order       binary.ByteOrder
		read_, send int
	}{
		{ReadFrame, WriteFrame, binary.BigEndian, MaxFrame, MaxFrame},
		{ReadNative, WriteNative, binary.NativeEndian, maxNativeRead, MaxNative},
	}

	// Sizes at the limits, which mutation does not reach.
	for _, framing := range framings {
		for _, size := range []int{1, framing.send, framing.send + 1} {
			var b bytes.Buffer
			err := framing.write(&b, make([]byte, size))
			if size > framing.send {
				if err != ErrSize || b.Len() != 0 {
					f.Fatal("wrote over the limit", size, err)
				}
				continue
			}
			p, readErr := framing.read(&b)
			if err != nil || readErr != nil || len(p) != size {
				f.Fatal("refused a frame within the limit", size, err, readErr)
			}
		}
		header := []byte{0, 0, 0, 0}
		framing.order.PutUint32(header, uint32(framing.read_)+1)
		if p, err := framing.read(bytes.NewReader(header)); p != nil || err != ErrSize {
			f.Fatal("read over the limit", err)
		}
	}

	f.Fuzz(func(t *testing.T, stream []byte) {
		for _, framing := range framings {
			r := bytes.NewReader(stream)
			slow := iotest.OneByteReader(bytes.NewReader(stream))
			for {
				rest := stream[len(stream)-r.Len():]
				p, err := framing.read(r)
				p2, err2 := framing.read(slow)
				if !bytes.Equal(p, p2) || err != err2 {
					t.Fatal("result depends on how the bytes arrive", err, err2)
				}
				if err != nil {
					if p != nil {
						t.Fatal("returned data with an error")
					}
					switch err {
					case io.EOF:
						if len(rest) != 0 {
							t.Fatal("end inside a frame")
						}
					case io.ErrUnexpectedEOF:
						if len(rest) == 0 || len(rest) >= 4 && uint64(len(rest)-4) >= uint64(framing.order.Uint32(rest)) {
							t.Fatal("a complete frame counts as cut off")
						}
					case ErrSize:
						if size := framing.order.Uint32(rest); size != 0 && uint64(size) <= uint64(framing.read_) {
							t.Fatal("refused a size within the limit", size)
						}
						if r.Len() != len(rest)-4 {
							t.Fatal("read past the refused header")
						}
					default:
						t.Fatal("unexpected error", err)
					}
					break
				}
				if len(p) == 0 || len(p) > framing.read_ || len(p) != int(framing.order.Uint32(rest)) || !bytes.Equal(p, rest[4:4+len(p)]) {
					t.Fatal("wrong frame", len(p))
				}
				var b bytes.Buffer
				err = framing.write(&b, p)
				if len(p) > framing.send {
					if err != ErrSize || b.Len() != 0 {
						t.Fatal("sent over the limit", err)
					}
				} else if err != nil || !bytes.Equal(b.Bytes(), rest[:4+len(p)]) {
					t.Fatal("does not round-trip", err)
				}
			}
		}
	})
}
