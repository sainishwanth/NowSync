package protocol

import "encoding/json/v2"

// NotProduction is the capability of a client that shows the user's statement "not
// production" in every review. Without it the service refuses such a push.
const NotProduction = "push.not-production"

// MovedRecord is the capability of a client whose review says when the record has a new
// revision while the text of the field is the same. For a client without it, that
// stays a conflict.
const MovedRecord = "push.record-moved"

type MajorMismatch struct{ Upgrade Upgrade }

func (e *MajorMismatch) Error() string { return e.Upgrade + " must upgrade" }

func checkMajor(major uint32) error {
	if major < 1 {
		return &MajorMismatch{"client"}
	}
	if major > 1 {
		return &MajorMismatch{"server"}
	}
	return nil
}

// Negotiate requires exact capability versions. Pass only operations available to this client.
func Negotiate(h SessionHelloParams, minor uint32, available []Capability) (SessionHelloResult, error) {
	if err := checkMajor(h.Major); err != nil {
		return SessionHelloResult{}, err
	}
	wire, err := json.Marshal(h)
	if err != nil || !valid(schema.Defs["SessionHelloParams"], wire) {
		return SessionHelloResult{}, ErrMessage
	}
	seen := map[string]bool{}
	result := SessionHelloResult{Major: 1, Minor: min(minor, h.Minor), Enabled: []Capability{}, Disabled: []Disabled{}}
	for _, want := range h.Wanted {
		if seen[want.Name] {
			return SessionHelloResult{}, ErrMessage
		}
		seen[want.Name] = true
		reason := "unavailable"
		for _, have := range available {
			if want == have {
				reason = ""
				break
			}
			if want.Name == have.Name {
				reason = "version_mismatch"
			}
		}
		if reason == "" {
			result.Enabled = append(result.Enabled, want)
		} else {
			result.Disabled = append(result.Disabled, Disabled{want.Name, reason})
		}
	}
	return result, nil
}
