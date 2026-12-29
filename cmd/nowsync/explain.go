package main

import (
	"errors"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const scriptHint = ". One possible cause: the instance refused the script with HTTP 403, because even an admin may need the snc_required_script_writer_permission role"

// advice says for each refusal what happened and what to do next.
var advice = map[p.Outcome][2]string{
	"provider_unavailable":  {"no browser is connected to this instance (open it in your browser and connect it with the NowSync extension), or an update set switch or an earlier push is not finished", "wait two minutes or open the NowSync popup to check"},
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
	"unsupported_field":     {"NowSync does not handle this table and field, or the record's class is hidden or does not match the table", "check the record's class, and use a table and field from the list in the README"},
	"not_in_workspace":      {"this file does not belong to a ServiceNow record", "open the field with NowSync first"},
	"file_unavailable":      {"the file or its folder cannot be read or written, or is not UTF-8", "check that it exists and is not locked by another program"},
	"invalid_config":        {"the settings file is not valid", "run nowsync config list"},
	"job_active":            {"only held, conflict, rejected and abandoned jobs can be discarded", "end a job that was not sent with nowsync job cancel <id>, and check an unknown one with nowsync job reconcile <id>"},
	"no_text":               {"this job no longer holds its text", "look for a saved version with nowsync history <file>"},
	"wrong_state":           {"the state of this job does not allow it", "see the state of every job with nowsync jobs"},
	"queue_full":            {"the local queue is full", "list its jobs with nowsync jobs, save a text with nowsync job export <id> <FILE> and make room with nowsync job discard <id>"},
	"push_disabled":         {"push is off for this instance", "allow it with nowsync push enable <origin>"},
	"production":            {"the production check blocked this push", "only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again"},
	"field_read_only":       {"NowSync cannot push this field", "edit it in ServiceNow"},
	"provider_read_only":    {"the connected browser extension cannot push", "update the extension"},
	"scope_unknown":         {"the scope of the session or the record is unknown", "check it in ServiceNow"},
	"wrong_scope":           {"the current scope is not the scope of this record", "change it in ServiceNow and push again"},
	"set_changed":           {"the current update set is another one than before", "push again to review it"},
	"set_closed":            {"the current update set is not in progress", "choose another one in ServiceNow and push again"},
	"default_set":           {"the current update set is the Default set of its scope", "choose another one in ServiceNow and push again"},
	"default_set_unknown":   {"the browser did not say whether the current update set is the Default one", "update the extension, and check that you may read the update set in ServiceNow"},
	"set_scope_unknown":     {"NowSync cannot read which application the current update set belongs to", "check the application of the set and your access to it in ServiceNow, then push again; if the read only failed just now, pushing again is enough"},
	"stale_base":            {"the record on the instance has changed, maybe also this text, or an earlier push can still arrive", "compare with nowsync diff <file> and choose with nowsync conflict <file>"},
	"no_change":             {"the instance already has this text", "there is nothing to push"},
	"approval_expired":      {"the review is too old", "push again to get a new one"},
	"capture_unknown":       {"the entry in the update set could not be confirmed", "check the update set in ServiceNow"},
	"delivery_unknown":      {"the instance did not confirm the update", "if the job is unknown, check it with nowsync job reconcile <id>" + scriptHint},
	"unresolved_push":       {"an earlier push of this record has no known result", "find it with nowsync jobs and check it with nowsync job reconcile <id>"},
	"overlap_possible":      {"someone else may have edited the record at the same time", "compare with nowsync diff <file>"},
	"update_rejected":       {"NowSync's last check stopped this push and nothing was sent", "the record, user, scope or update set may no longer match the review; push again to get a new one"},
	"not_sent":              {"the update never left the browser, so the instance still has its old text", "correct the cause below and push again"},
	"unsaved_edits":         {"an editor has unsaved edits of this file, or did not answer", "save them first"},
	"no_conflict":           {"the instance still has the text that your file is based on", "push the file with nowsync push <file>"},
	"history_not_found":     {"this file has no saved version with this ID", "list the saved versions with nowsync history <file>"},
	"scope_not_found":       {"the instance has no scope with this name, or does not show it to you", "check the name, such as x_acme_app or global"},
	"provider_outdated":     {"the NowSync extension in the browser is too old for this", "update the extension"},
	"set_unknown":           {"there is no current update set for you on this instance, the instance does not show it, or it could not be read just now", "choose one in ServiceNow if there is none, and try again"},
	"list_changed":          {"entries were added or removed while the update set was read, so nothing is shown", "wait until nobody changes it and run the command again"},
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
