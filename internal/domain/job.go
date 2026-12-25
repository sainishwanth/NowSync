package domain

import "errors"

type State uint8

const (
	Staged State = iota + 1
	Checking
	AwaitingApproval
	Ready
	Dispatching
	Verifying
	Verified
	Held
	Conflict
	Unknown
	Rejected
	Discarded
	Saved      // the text is on the instance, but its capture or sole authorship is not proven
	Abandoned  // the user gave up an unknown push; the text may be on the instance
	stateCount // the queue stores these numbers, so add new states above this line only
)

const StateCount = int(stateCount) - 1

type Event uint8

const (
	Check Event = iota + 1
	ChecksPassed
	Approve
	Dispatch
	Acknowledged
	ValueAndCaptureProven
	Hold
	Mismatch
	Uncertain
	Cancel
	Refused
	ValuePresentCaptureUnknown
	ValuePresentCaptureMissing
	NotSaved
	Reconcile
	Discard
	Withdraw // drops an edit that was never sent and whose text is kept elsewhere
	Abandon  // only ever a decision of the user
	eventCount
)

var transitions = map[State]map[Event]State{
	Staged:           {Check: Checking, Cancel: Held, Withdraw: Discarded},
	Checking:         {ChecksPassed: AwaitingApproval, Hold: Held, Mismatch: Conflict, Cancel: Held, Withdraw: Discarded},
	AwaitingApproval: {Check: Checking, Approve: Ready, Hold: Held, Cancel: Held, Withdraw: Discarded},
	Ready:            {Dispatch: Dispatching, Hold: Held, Mismatch: Conflict, Cancel: Held, Withdraw: Discarded},
	Dispatching:      {Acknowledged: Verifying, Uncertain: Unknown, Cancel: Unknown, Refused: Rejected},
	Verifying: {ValueAndCaptureProven: Verified, ValuePresentCaptureMissing: Saved, Mismatch: Conflict, NotSaved: Rejected,
		Uncertain: Unknown, Cancel: Unknown, ValuePresentCaptureUnknown: Unknown},
	Held:      {Check: Checking, Discard: Discarded, Withdraw: Discarded},
	Conflict:  {Discard: Discarded, Withdraw: Discarded, Cancel: Held},
	Unknown:   {Reconcile: Verifying, Abandon: Abandoned},
	Rejected:  {Discard: Discarded},
	Abandoned: {Discard: Discarded},
}

func Transition(s State, e Event) (State, error) {
	if next, ok := transitions[s][e]; ok {
		return next, nil
	}
	return s, errors.New("invalid job transition")
}

// Recover maps a persisted state to the one a restarted service resumes from.
// Checks only read, so they start over, and an approval ends with the service
// that gave it; anything past dispatch is uncertain.
func Recover(s State) State {
	switch s {
	case Checking, AwaitingApproval, Ready:
		return Staged
	case Dispatching, Verifying:
		return Unknown
	}
	return s
}
