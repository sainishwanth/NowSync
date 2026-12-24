package protocol

import (
	"encoding/binary"
	"errors"
	"io"
)

var ErrSize = errors.New("invalid frame size")

// MaxFrame bounds one message between local processes, script text included.
const MaxFrame = 8 << 20

const (
	// MaxNative is Chrome's limit for one message from a host to the browser.
	MaxNative = 1 << 20
	// Chrome lets the browser send 64 MiB. The host reads what it cannot relay,
	// so that it can still answer it.
	maxNativeRead = 64 << 20
)

func WriteFrame(w io.Writer, p []byte) error { return write(w, p, binary.BigEndian, MaxFrame) }

// WriteNative uses Chrome's framing, which has the byte order of the machine.
func WriteNative(w io.Writer, p []byte) error { return write(w, p, binary.NativeEndian, MaxNative) }

func write(w io.Writer, p []byte, order binary.AppendByteOrder, limit int) error {
	if len(p) == 0 || len(p) > limit {
		return ErrSize
	}
	header := order.AppendUint32(nil, uint32(len(p)))
	for _, part := range [][]byte{header, p} {
		n, err := w.Write(part)
		if err != nil {
			return err
		}
		if n != len(part) {
			return io.ErrShortWrite
		}
	}
	return nil
}

func ReadFrame(r io.Reader) ([]byte, error) { return read(r, binary.BigEndian, MaxFrame) }

// ReadNative may return more than MaxFrame bytes.
func ReadNative(r io.Reader) ([]byte, error) { return read(r, binary.NativeEndian, maxNativeRead) }

func read(r io.Reader, order binary.ByteOrder, limit uint32) ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err
	}
	size := order.Uint32(header[:])
	if size == 0 || size > limit {
		return nil, ErrSize
	}
	p := make([]byte, size)
	_, err := io.ReadFull(r, p)
	if err == io.EOF {
		err = io.ErrUnexpectedEOF
	}
	if err != nil {
		return nil, err
	}
	return p, nil
}
