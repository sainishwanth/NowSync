package protocol

import (
	"encoding/binary"
	"errors"
	"io"
)

var ErrSize = errors.New("invalid frame size")

const MaxFrame = 1 << 20

func WriteFrame(w io.Writer, p []byte) error {
	if len(p) == 0 || len(p) > MaxFrame {
		return ErrSize
	}
	header := binary.BigEndian.AppendUint32(nil, uint32(len(p)))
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

func ReadFrame(r io.Reader) ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err
	}
	size := binary.BigEndian.Uint32(header[:])
	if size == 0 || size > MaxFrame {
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
