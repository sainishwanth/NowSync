package protocol

// Production is the one decision about an instance, for enabling, review and commit: it
// counts as production when any browser says so. Only live answers count. An entry with a
// problem holds what that browser said earlier. Without a live answer nothing is known.
func Production(answers []InstanceInfo, origin string) (production, known bool) {
	for _, a := range answers {
		if a.Instance.Origin == origin && a.Problem == nil {
			production = production || a.Instance.Production
			known = true
		}
	}
	return production, known
}
