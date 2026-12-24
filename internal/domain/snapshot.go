package domain

import (
	"crypto/sha256"
	"strings"
)

type Snapshot struct{ raw string }

func Freeze(b []byte) Snapshot           { return Snapshot{string(b)} }
func (s Snapshot) Bytes() []byte         { return []byte(s.raw) }
func (s Snapshot) String() string        { return "[snapshot]" }
func (s Snapshot) GoString() string      { return s.String() }
func (s Snapshot) Fingerprint() [32]byte { return sha256.Sum256(s.Bytes()) }
func (s Snapshot) TrailingNewline() bool {
	return strings.HasSuffix(s.raw, "\n") || strings.HasSuffix(s.raw, "\r")
}

type LineEnding string

const (
	None  LineEnding = "none"
	LF    LineEnding = "lf"
	CR    LineEnding = "cr"
	CRLF  LineEnding = "crlf"
	Mixed LineEnding = "mixed"
)

func (s Snapshot) Ending() LineEnding {
	pairs := strings.Count(s.raw, "\r\n")
	lf, cr := strings.Count(s.raw, "\n")-pairs, strings.Count(s.raw, "\r")-pairs
	switch {
	case pairs > 0 && lf+cr > 0 || lf > 0 && cr > 0:
		return Mixed
	case pairs > 0:
		return CRLF
	case lf > 0:
		return LF
	case cr > 0:
		return CR
	default:
		return None
	}
}
