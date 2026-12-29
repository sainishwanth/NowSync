package protocol

// Production is the one decision about an instance, for enabling, review and commit: it
// counts as production when any browser says so. Only live answers count. An entry with a
// problem holds what that browser said earlier. Without a live answer nothing is known.
// A browser whose account has just changed did answer, but not for the account that it
// registered. Until it registers the new one, the instance counts as production.
func Production(answers []InstanceInfo, origin string) (production, known bool) {
	changed := false
	for _, a := range answers {
		switch {
		case a.Instance.Origin != origin:
		case a.Problem == nil:
			production = production || a.Instance.Production
			known = true
		case *a.Problem == "identity_changed":
			changed = true
		}
	}
	if changed && !production {
		return true, false
	}
	return production, known
}
