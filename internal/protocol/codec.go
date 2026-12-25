package protocol

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"regexp"
	"slices"

	v1 "github.com/sainishwanth/NowSync/contracts/v1"
)

var ErrMessage = errors.New("invalid protocol message")
var schema, patterns = loadSchema()

func loadSchema() (v1.Document, map[string]*regexp.Regexp) {
	d, err := v1.Parse(v1.Schema)
	if err != nil {
		panic(err)
	}
	patterns := map[string]*regexp.Regexp{}
	for name, n := range d.Defs {
		if n.Pattern != "" {
			patterns[name] = regexp.MustCompile(n.Pattern)
		}
	}
	return d, patterns
}

// Generated structs alone cannot distinguish a missing property from its zero value.
func valid(n v1.Node, p jsontext.Value) bool {
	name := n.Name()
	if name != "" {
		n = schema.Defs[name]
	}
	switch n.Type {
	case "object":
		var fields map[string]jsontext.Value
		if p.Kind() != '{' || json.Unmarshal(p, &fields) != nil {
			return false
		}
		for _, k := range n.Required {
			if fields[k] == nil {
				return false
			}
		}
		for k, v := range fields {
			if n.Names != nil && slices.Contains(n.Names.Not.Enum, k) {
				return false
			}
			child, known := n.Properties[k]
			if !known {
				if !*n.Additional {
					return false
				}
				continue
			}
			if !valid(child, v) {
				return false
			}
		}
		return true
	case "array":
		var items []jsontext.Value
		if p.Kind() != '[' || json.Unmarshal(p, &items) != nil {
			return false
		}
		for _, v := range items {
			if !valid(*n.Items, v) {
				return false
			}
		}
		return true
	case "string":
		var s string
		return p.Kind() == '"' && json.Unmarshal(p, &s) == nil && (n.Enum == nil || slices.Contains(n.Enum, s)) && (n.Pattern == "" || patterns[name].MatchString(s))
	case "integer":
		var i int64
		return p.Kind() == '0' && json.Unmarshal(p, &i) == nil && i >= *n.Minimum && i <= *n.Maximum
	case "null":
		return p.Kind() == 'n'
	case "boolean":
		return p.Kind() == 't' || p.Kind() == 'f'
	default:
		for _, option := range n.AnyOf {
			if valid(option, p) {
				return true
			}
		}
		return false
	}
}

func decode(name string, p []byte, out any) (any, error) {
	if !valid(schema.Defs[name], p) || json.Unmarshal(p, out) != nil {
		return nil, ErrMessage
	}
	return out, nil
}

// DecodeRequest returns a generated request pointer. A nil ID denotes a notification.
// A hello from another major returns *MajorMismatch with a request holding only its ID and major.
func DecodeRequest(p []byte) (any, error) {
	var header struct {
		Method string `json:"method"`
	}
	if len(p) > MaxFrame || json.Unmarshal(p, &header) != nil {
		return nil, ErrMessage
	}
	op, ok := operations[header.Method]
	if !ok {
		return nil, ErrMessage
	}
	if header.Method == "session.hello" {
		if hello, err := otherMajor(p); err != nil {
			return hello, err
		}
	}
	return decode(op.name+"Request", p, op.request())
}

// otherMajor finds a hello from another major version before strict decoding,
// which only knows this one. The partial request carries the ID to reply to.
func otherMajor(p []byte) (any, error) {
	var hello struct {
		ID     jsontext.Value `json:"id"`
		Params struct {
			Major *uint32 `json:"major"`
		} `json:"params"`
	}
	if json.Unmarshal(p, &hello) != nil || hello.Params.Major == nil {
		return nil, nil
	}
	err := checkMajor(*hello.Params.Major)
	if err == nil {
		return nil, nil
	}
	request := &SessionHelloRequest{JSONRPC: "2.0", Method: "session.hello", Params: SessionHelloParams{Major: *hello.Params.Major}}
	if hello.ID != nil {
		if !valid(schema.Defs["ID"], hello.ID) {
			return nil, ErrMessage
		}
		id := ID(hello.ID)
		request.ID = &id
	}
	return request, err
}

// EncodeCall is the frame of a request to a client.
func EncodeCall(id, method string, params any) ([]byte, error) {
	return json.Marshal(struct {
		JSONRPC string `json:"jsonrpc"`
		ID      string `json:"id"`
		Method  string `json:"method"`
		Params  any    `json:"params"`
	}{"2.0", id, method, params})
}

// DecodeReply uses the method of the outstanding request to select the result schema.
func DecodeReply(method string, p []byte) (any, error) {
	op, ok := operations[method]
	var fields map[string]jsontext.Value
	if len(p) > MaxFrame || json.Unmarshal(p, &fields) != nil {
		return nil, ErrMessage
	}
	if fields["error"] != nil {
		return decode("Failure", p, new(Failure))
	}
	if !ok {
		return nil, ErrMessage
	}
	return decode(op.name+"Reply", p, op.reply())
}

// IsReply reports whether a frame answers a request instead of making one.
func IsReply(b []byte) bool {
	var fields map[string]jsontext.Value
	return json.Unmarshal(b, &fields) == nil && fields["method"] == nil && (fields["result"] != nil || fields["error"] != nil)
}

// RequestError classifies a rejected frame without reflecting unvalidated IDs or payloads.
// A nil failure denotes a notification.
func RequestError(b []byte) *Failure {
	r := &Failure{JSONRPC: "2.0", ID: ID("null")}
	reject := func(code Code, outcome Outcome) *Failure {
		r.Error = Fault{Code: code, Message: outcome, Data: ErrorData{Outcome: outcome}}
		return r
	}
	if !jsontext.Value(b).IsValid() {
		return reject(-32700, "parse_error")
	}
	var fields map[string]jsontext.Value
	if json.Unmarshal(b, &fields) != nil {
		return reject(-32600, "invalid_request")
	}
	if id := fields["id"]; id != nil {
		if !valid(schema.Defs["ID"], id) {
			return reject(-32600, "invalid_request")
		}
		r.ID = ID(id)
	}
	var method string
	if !valid(schema.Defs["RPC"], fields["jsonrpc"]) || fields["method"].Kind() != '"' || json.Unmarshal(fields["method"], &method) != nil {
		return reject(-32600, "invalid_request")
	}
	if fields["id"] == nil {
		return nil
	}
	for k := range fields {
		switch k {
		case "id", "jsonrpc", "method", "params":
		default:
			return reject(-32600, "invalid_request")
		}
	}
	if _, ok := operations[method]; !ok {
		return reject(-32601, "method_not_found")
	}
	return reject(-32602, "invalid_params")
}

// ValidID reports whether an ID is short and plain enough to be sent back.
func ValidID(id jsontext.Value) bool { return valid(schema.Defs["ID"], id) }

// KnownState and KnownOutcome keep unrecognised peer strings out of traces.
func KnownState(s State) bool     { return slices.Contains(schema.Defs["State"].Enum, s) }
func KnownOutcome(o Outcome) bool { return slices.Contains(schema.Defs["Outcome"].Enum, o) }
