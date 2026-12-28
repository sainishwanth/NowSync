package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/sainishwanth/NowSync/internal/client"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// notReported replaces the advice that speaks of a file or a field.
type notReported struct {
	error
	advice map[p.Outcome]string
}

func (e *notReported) Unwrap() error { return e.error }

var reportAdvice = map[p.Outcome]string{
	"field_unavailable": "your account may not read update sets on this instance; this usually needs an administrator role",
	"too_large":         "the update set has too many entries for a report; open it in ServiceNow",
	"identity_changed":  "the signed-in user changed; try again",
	"account_ambiguous": "two browsers are signed in to this instance with different accounts; disconnect the instance in one of them",
}

// updates prints the records of the current update set. It only reads.
func (a app) updates(ctx context.Context, c *client.Client) int {
	got, e := c.ReportUpdates(ctx, a.args[0])
	if e != nil {
		return a.failed(&notReported{e, reportAdvice})
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Update set: %s (%s) of %s on %s\n", got.UpdateSet.Name, got.UpdateSet.State, got.User.Name, got.Origin)
	for _, r := range got.Records {
		name := "[no name shown]"
		if r.Name != nil {
			name = *r.Name
		}
		fmt.Fprintf(&b, "%s %s (%s)\n", r.Table, name, r.RecordID)
	}
	fmt.Fprintf(&b, "Records: %d; hidden: %d", len(got.Records), got.Hidden)
	if got.Unnamed > 0 {
		fmt.Fprintf(&b, "; entries without a sys_id: %d", got.Unnamed)
	}
	return a.print(got, b.String())
}

func (e *notReported) explain() string {
	var refusal *p.Refusal
	if errors.As(e.error, &refusal) && e.advice[refusal.Data.Outcome] != "" {
		return e.advice[refusal.Data.Outcome]
	}
	return explain(e.error)
}
