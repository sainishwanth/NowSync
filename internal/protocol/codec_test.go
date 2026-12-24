package protocol

import (
	"bytes"
	"encoding/json/v2"
	"os"
	"testing"
)

func TestFixtures(t *testing.T) {
	data, err := os.ReadFile("../../contracts/v1/fixtures/messages.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name    string `json:"name"`
		Valid   bool   `json:"valid"`
		ReplyTo string `json:"replyTo"`
		Wire    string `json:"wire"`
	}
	if json.Unmarshal(data, &cases) != nil || len(cases) == 0 {
		t.Fatal("invalid fixture file")
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			var err error
			if c.ReplyTo == "" {
				_, err = DecodeRequest([]byte(c.Wire))
			} else {
				_, err = DecodeReply(c.ReplyTo, []byte(c.Wire))
			}
			if (err == nil) != c.Valid {
				t.Error("expected valid =", c.Valid)
			}
		})
	}
}

func TestReplySchemasDisjoint(t *testing.T) {
	p := []byte(`{"jsonrpc":"2.0","id":0,"result":{"state":"discarded"},"error":{"code":-32000,"message":"held","data":{"outcome":"wrong_scope"}}}`)
	for _, name := range []string{"Failure", "JobDiscardReply"} {
		if valid(schema.Defs[name], p) {
			t.Error(name, "accepts mixed reply")
		}
	}
}

func TestStage(t *testing.T) {
	p := []byte(`{"jsonrpc":"2.0","id":0,"method":"edit.stage","params":{"handle":"h","text":"λ\r\n","intent":"explicit","operationId":"op"}}`)
	msg, err := DecodeRequest(p)
	stage, ok := msg.(*EditStageRequest)
	if err != nil || !ok || stage.ID == nil || string(*stage.ID) != "0" || stage.Params.Text == nil || *stage.Params.Text != "λ\r\n" {
		t.Fatal("stage did not preserve ID and bytes")
	}
	for _, bad := range []string{"\xff", `\ud800`} {
		if _, err := DecodeRequest(bytes.Replace(p, []byte("λ"), []byte(bad), 1)); err != ErrMessage {
			t.Error("expected redacted error for invalid Unicode")
		}
	}
}

func TestNotification(t *testing.T) {
	msg, err := DecodeRequest([]byte(`{"jsonrpc":"2.0","method":"events.resume","params":{"cursor":0}}`))
	resume, ok := msg.(*EventsResumeRequest)
	if err != nil || !ok || resume.ID != nil {
		t.Fatal("expected notification")
	}
}
