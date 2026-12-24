package domain

import (
	"crypto/sha256"
	"testing"
)

func TestSnapshot(t *testing.T) {
	for raw, ending := range map[string]LineEnding{"": None, "雪": None, "雪\r\n": CRLF, "\na": LF, "\r\n\n": Mixed, "a\r": CR} {
		b := []byte(raw)
		s := Freeze(b)
		clear(b)
		clear(s.Bytes())
		if string(s.Bytes()) != raw || s.Fingerprint() != sha256.Sum256([]byte(raw)) || s.Ending() != ending || s.TrailingNewline() != (raw == "雪\r\n" || raw == "\r\n\n" || raw == "a\r") {
			t.Error("lost snapshot facts")
		}
	}
}
