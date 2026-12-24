package protocol

import (
	"bytes"
	"testing"
)

// A script close to the service limit travels in one frame between local processes.
func TestLargeFrame(t *testing.T) {
	var b bytes.Buffer
	big := bytes.Repeat([]byte("x"), 8<<20)
	if err := WriteFrame(&b, big); err != nil {
		t.Fatal("refused 8 MiB", err)
	}
	if got, err := ReadFrame(&b); err != nil || !bytes.Equal(got, big) {
		t.Fatal("lost a large frame", err)
	}
}

func TestIsReply(t *testing.T) {
	for wire, want := range map[string]bool{
		`{"jsonrpc":"2.0","id":"s1","result":{}}`:                   true,
		`{"jsonrpc":"2.0","id":"s1","error":{}}`:                    true,
		`{"jsonrpc":"2.0","id":1,"method":"field.open"}`:            false,
		`{"jsonrpc":"2.0","id":1,"method":"field.open","result":1}`: false,
		`{"jsonrpc":"2.0","id":1}`:                                  false,
		`{`:                                                         false,
	} {
		if got := IsReply([]byte(wire)); got != want {
			t.Error(wire, got)
		}
	}
}

func TestNativeFrame(t *testing.T) {
	var b bytes.Buffer
	if err := WriteNative(&b, []byte("ok")); err != nil {
		t.Fatal(err)
	}
	if b.Len() != 6 || b.Bytes()[0]+b.Bytes()[3] != 2 {
		t.Fatal("wrong length prefix")
	}
	if got, err := ReadNative(&b); err != nil || string(got) != "ok" {
		t.Fatal("round trip", err)
	}
	// Chrome ends the host when it sends more than 1 MiB.
	if WriteNative(&b, make([]byte, 1<<20+1)) != ErrSize || b.Len() != 0 {
		t.Fatal("wrote an oversized native message")
	}
}
