package main

import (
	"errors"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// advice says for each refusal what happened and what to do next.
var advice = map[p.Outcome][2]string{
	"provider_unavailable":  {"no browser is connected to this instance", "open the instance in your browser and connect it with the NowSync extension"},
	"provider_disconnected": {"the browser disconnected during the request", "try again"},
	"account_ambiguous":     {"two browsers are signed in to this instance with different accounts", "open the field from the browser you want to use"},
	"identity_changed":      {"the browser is signed in with another account than the one this file was opened with", "sign in with that account, or open the field from the browser again"},
	"not_signed_in":         {"the browser is not signed in to this instance", "sign in and try again"},
	"tab_unavailable":       {"the browser has no usable tab for this instance", "open the instance in a tab"},
	"instance_unavailable":  {"the instance did not answer the browser", "check the instance in your browser"},
	"timeout":               {"the browser did not answer in time", "check the instance in your browser and try again"},
	"too_large":             {"the text is too large to transfer", "edit this field in ServiceNow"},
	"invalid_reply":         {"the browser returned something else than was asked for", "update the extension and nowsync to the same version"},
	"busy":                  {"too many operations are running", "wait a moment and try again"},
	"unsupported_field":     {"NowSync does not handle this table and field", "use a table and field from the list in the README"},
	"not_in_workspace":      {"this file does not belong to a ServiceNow record", "open the field with NowSync first"},
	"file_unavailable":      {"the file or its folder cannot be read or written, or is not UTF-8", "check that it exists and is not locked by another program"},
	"invalid_config":        {"the settings file is not valid", "run nowsync config list"},
	"job_active":            {"only held, conflict and rejected jobs can be exported or discarded", "check the job with nowsync job <id>"},
	"history_not_found":     {"this file has no saved version with this ID", "list the saved versions with nowsync history <file>"},
	"scope_not_found":       {"the instance has no scope with this name, or does not show it to you", "check the name, such as x_acme_app or global"},
	"provider_outdated":     {"the NowSync extension in the browser is too old for this", "update the extension"},
	"set_unknown":           {"there is no current update set for you on this instance, or the instance does not show it", "choose one in ServiceNow and try again"},
	"unsupported":           {"the running service does not support this", "run nowsync stop and try again"},
	"internal_error":        {"the service failed", "run nowsync doctor"},
}

var denied = map[p.Access][2]string{
	"missing": {"the record or field does not exist", "check the sys_id and the field"},
	"hidden":  {"the instance does not show this field", "check your roles and the field's access rules"},
	"denied":  {"access to this field was denied", "check your roles and the field's access rules"},
}

func reason(d p.ErrorData) (problem, next string) {
	text, ok := advice[d.Outcome]
	if d.Access != nil && denied[*d.Access][0] != "" {
		text, ok = denied[*d.Access], true
	}
	if !ok {
		return "the service refused the request (" + d.Outcome + ")", "run nowsync doctor"
	}
	return text[0], text[1]
}

// notCompared names the side of a comparison that the refusal is about.
type notCompared struct {
	side string
	error
}

func (e *notCompared) Unwrap() error { return e.error }

func explain(e error) string {
	var compared *notCompared
	if errors.As(e, &compared) {
		return "cannot compare with " + compared.side + ": " + explain(compared.error)
	}
	var reported *notReported
	if errors.As(e, &reported) {
		return reported.explain()
	}
	var refusal *p.Refusal
	if !errors.As(e, &refusal) {
		return e.Error()
	}
	problem, next := reason(refusal.Data)
	return problem + "; " + next
}
