package perf

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"testing"
)

func TestBrowserFrames(t *testing.T) {
	var in, out bytes.Buffer
	for _, msg := range []string{`{"jsonrpc":"2.0","id":"q","method":"provider.read","params":{"recordId":"11111111111111111111111111111111"}}`, `{"jsonrpc":"2.0","id":1,"result":{"route":"delivered"}}`} {
		binary.Write(&in, binary.NativeEndian, uint32(len(msg)))
		in.WriteString(msg)
	}
	c := newPeer(t, true, &in, &out)
	if c.ask("field.open", object{}).Route != "delivered" || c.available.IsZero() {
		t.Fatal("missing delivery")
	}
	<-c.done
	var n uint32
	if binary.Read(&out, binary.NativeEndian, &n) != nil {
		t.Fatal("missing frame")
	}
	var answer struct{ Result struct{ RecordID string } }
	if json.Unmarshal(out.Next(int(n)), &answer) != nil {
		t.Fatal("bad frame")
	}
	if answer.Result.RecordID == "" {
		if binary.Read(&out, binary.NativeEndian, &n) != nil || json.Unmarshal(out.Next(int(n)), &answer) != nil {
			t.Fatal("missing callback")
		}
	}
	if answer.Result.RecordID != "11111111111111111111111111111111" {
		t.Fatal("wrong fixture")
	}
}

func TestEditorNotification(t *testing.T) {
	in := bytes.NewBufferString("{\"jsonrpc\":\"2.0\",\"id\":\"change1\",\"method\":\"job.changed\",\"params\":{\"cursor\":1}}\n")
	var out bytes.Buffer
	c := newPeer(t, false, in, &out)
	<-c.done
	if c.changes.Load() != 1 || out.Len() != 0 {
		t.Fatal("expected one silent change notification")
	}
}
