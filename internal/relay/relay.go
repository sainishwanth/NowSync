// Package relay copies messages between a client on stdin and stdout and the service.
package relay

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net"
	"sync"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

var nativeOrder = binary.NativeEndian

// ErrHello means that the browser side did not introduce itself as a browser.
var ErrHello = errors.New("a browser session must start with its own hello")

// Codec is the client's side of the relay.
type Codec struct {
	read  func() ([]byte, error)
	write func([]byte) error
	limit int
	admit func(first []byte) bool
}

// Native speaks Chrome's native messaging and admits browser sessions only.
func Native(in io.Reader, out io.Writer) Codec {
	return Codec{
		read:  func() ([]byte, error) { return p.ReadNative(in) },
		write: func(b []byte) error { return p.WriteNative(out, b) },
		limit: p.MaxNative,
		admit: func(first []byte) bool {
			request, err := p.DecodeRequest(first)
			if _, other := err.(*p.MajorMismatch); other {
				return true
			}
			hello, ok := request.(*p.SessionHelloRequest)
			return err == nil && ok && hello.Params.Kind == "browser"
		},
	}
}

// maxLine is what is read at most to find out which request was too large.
const maxLine = 64 << 20

// Lines speaks newline-delimited JSON. Empty lines are ignored.
func Lines(in io.Reader, out io.Writer) Codec {
	r := bufio.NewReader(in)
	return Codec{
		read: func() ([]byte, error) {
			for {
				var line []byte
				for {
					part, err := r.ReadSlice('\n')
					line = append(line, part...)
					if err == nil || err == io.EOF && len(line) > 0 {
						break
					}
					if err != bufio.ErrBufferFull {
						return nil, err
					}
					if len(line) > maxLine {
						return nil, p.ErrSize
					}
				}
				if line = bytes.TrimSpace(line); len(line) > 0 {
					return line, nil
				}
			}
		},
		write: func(b []byte) error {
			_, err := out.Write(append(b, '\n'))
			return err
		},
		limit: p.MaxFrame,
		admit: func([]byte) bool { return true },
	}
}

// Run connects after the first message and returns when either side closes.
func Run(client Codec, connect func() (net.Conn, error)) error {
	first, err := client.read()
	if err == io.EOF {
		return nil
	}
	if err != nil {
		return err
	}
	if !client.admit(first) {
		return ErrHello
	}
	service, err := connect()
	if err != nil {
		// The client learns that it should send the user to nowsync doctor.
		if refusal, _ := refuse(first, -32603, "internal_error"); refusal != nil {
			client.write(refusal)
		}
		return err
	}
	defer service.Close()
	var toClient, toService sync.Mutex
	send := func(b []byte) error {
		toService.Lock()
		defer toService.Unlock()
		return p.WriteFrame(service, b)
	}
	reply := func(b []byte) error {
		toClient.Lock()
		defer toClient.Unlock()
		return client.write(b)
	}
	// The goroutine reading stdin may outlive this function; the process ends then.
	ended := make(chan error, 2)
	go func() {
		b := first
		for {
			err := forward(b, p.MaxFrame, send, reply)
			if err == nil {
				b, err = client.read()
			}
			if err != nil {
				ended <- err
				return
			}
		}
	}()
	go func() {
		for {
			b, err := p.ReadFrame(service)
			if err == nil {
				err = forward(b, client.limit, reply, send)
			}
			if err != nil {
				ended <- err
				return
			}
		}
	}()
	if err = <-ended; err == p.ErrSize {
		return err
	}
	return nil
}

// forward passes a message on. One that is too large turns into an error for the
// side that waits for it: the sender of a request, or the receiver of a reply.
func forward(b []byte, limit int, onward, back func([]byte) error) error {
	if len(b) <= limit {
		return onward(b)
	}
	refusal, request := refuse(b, -32000, "too_large")
	switch {
	case refusal == nil:
		return nil
	case request:
		return back(refusal)
	}
	return onward(refusal)
}

func refuse(b []byte, code int32, outcome string) (refusal []byte, request bool) {
	var header struct {
		ID     jsontext.Value `json:"id"`
		Method *string        `json:"method"`
	}
	if json.Unmarshal(b, &header) != nil || header.ID == nil {
		return nil, false
	}
	// As in the service, an unusable ID is answered on null and not sent back.
	// Silence would leave the sender of a request waiting for its deadline.
	if !p.ValidID(header.ID) {
		header.ID = jsontext.Value("null")
	}
	refusal, err := json.Marshal(p.Failure{JSONRPC: "2.0", ID: p.ID(header.ID), Error: p.Fault{Code: code, Message: outcome, Data: p.ErrorData{Outcome: outcome}}})
	if err != nil {
		return nil, false
	}
	return refusal, header.Method != nil
}
