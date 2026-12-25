package domain

import "testing"

func TestTransitions(t *testing.T) {
	// Group expected results by event so every absent source is checked for refusal.
	expected := map[Event]map[State]State{
		Check:                      {Staged: Checking, Held: Checking, AwaitingApproval: Checking},
		ChecksPassed:               {Checking: AwaitingApproval},
		ValuePresentCaptureMissing: {Verifying: Saved},
		NotSaved:                   {Verifying: Rejected},
		Approve:                    {AwaitingApproval: Ready},
		Dispatch:                   {Ready: Dispatching},
		Acknowledged:               {Dispatching: Verifying},
		ValueAndCaptureProven:      {Verifying: Verified},
		Hold:                       {Checking: Held, AwaitingApproval: Held, Ready: Held},
		Mismatch:                   {Checking: Conflict, Ready: Conflict, Verifying: Conflict},
		Uncertain:                  {Dispatching: Unknown, Verifying: Unknown},
		Cancel:                     {Staged: Held, Checking: Held, AwaitingApproval: Held, Ready: Held, Conflict: Held, Dispatching: Unknown, Verifying: Unknown},
		Refused:                    {Dispatching: Rejected},
		ValuePresentCaptureUnknown: {Verifying: Unknown},
		Reconcile:                  {Unknown: Verifying},
		Abandon:                    {Unknown: Abandoned},
		Discard:                    {Held: Discarded, Conflict: Discarded, Rejected: Discarded, Abandoned: Discarded},
		Withdraw:                   {Staged: Discarded, Checking: Discarded, AwaitingApproval: Discarded, Ready: Discarded, Held: Discarded, Conflict: Discarded},
	}
	if len(expected) != int(eventCount)-1 || stateCount != 15 {
		t.Fatal("update matrix")
	}
	// The queue stores these numbers.
	if Staged != 1 || Unknown != 10 || Discarded != 12 || Saved != 13 || Abandoned != 14 {
		t.Fatal("renumbered a stored state")
	}
	for s := State(1); s < stateCount; s++ {
		for e := Event(1); e < eventCount; e++ {
			want := expected[e][s]
			got, err := Transition(s, e)
			if want == 0 && (err == nil || got != s) || want != 0 && (err != nil || got != want) {
				t.Errorf("%d/%d got %d %v want %d", s, e, got, err, want)
			}
		}
		want := s
		if s == Dispatching || s == Verifying {
			want = Unknown
		}
		// A review does not survive the service that made it.
		if s == Checking || s == AwaitingApproval || s == Ready {
			want = Staged
		}
		if Recover(s) != want {
			t.Error("unsafe restart", s)
		}
	}
}
