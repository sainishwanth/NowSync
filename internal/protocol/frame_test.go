package protocol

import (
	"bytes"
	"io"
	"testing"
)

func TestFrame(t *testing.T) {
	var b bytes.Buffer
	if WriteFrame(&b, []byte("ok")) != nil || b.String() != "\x00\x00\x00\x02ok" {
		t.Fatal("wrong wire format")
	}
	got, err := ReadFrame(&b)
	if err != nil || string(got) != "ok" {
		t.Fatal("round trip")
	}
}

func TestBadFrames(t *testing.T) {
	for input, want := range map[string]error{"": io.EOF, "xx": io.ErrUnexpectedEOF, "\x00\x00\x00\x02x": io.ErrUnexpectedEOF, "\x00\x00\x00\x02": io.ErrUnexpectedEOF, "\x00\x00\x00\x00": ErrSize, "\x00\x80\x00\x01": ErrSize} {
		if _, err := ReadFrame(bytes.NewBufferString(input)); err != want {
			t.Errorf("got %v want %v", err, want)
		}
	}
	for _, size := range []int{0, MaxFrame + 1} {
		if WriteFrame(io.Discard, make([]byte, size)) != ErrSize {
			t.Error("accepted size", size)
		}
	}
}
