package service

import (
	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/protocol"
)

var states = map[domain.State]protocol.State{
	domain.Saved:            "saved",
	domain.Staged:           "staged",
	domain.Checking:         "checking",
	domain.AwaitingApproval: "awaiting_approval",
	domain.Ready:            "ready",
	domain.Dispatching:      "dispatching",
	domain.Verifying:        "verifying",
	domain.Verified:         "verified",
	domain.Held:             "held",
	domain.Conflict:         "conflict",
	domain.Unknown:          "unknown",
	domain.Rejected:         "rejected",
	domain.Discarded:        "discarded",
	domain.Abandoned:        "abandoned",
}
