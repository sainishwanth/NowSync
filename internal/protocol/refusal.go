package protocol

// Refusal is an error reply from the other side. Its message is left out: a
// client chose it, and it could hold anything.
type Refusal struct{ Data ErrorData }

func (r *Refusal) Error() string { return r.Data.Outcome }
