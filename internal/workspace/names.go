package workspace

import "strings"

const maxName = 80

// safe turns a display name into one path element that all three systems accept.
// It keeps ASCII only: macOS treats differently composed Unicode names as equal.
func safe(name string) string {
	name = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', strings.ContainsRune(" ._-", r):
			return r
		}
		return '_'
	}, name)
	// Windows drops dots and spaces at the end; a leading dot hides the file.
	name = strings.Trim(name, " .")
	name = strings.TrimRight(name[:min(len(name), maxName)], " .")
	if name == "" {
		return "unnamed"
	}
	if reserved(name) {
		// The prefix counts towards the limit too.
		name = strings.TrimRight("_"+name[:min(len(name), maxName-1)], " .")
	}
	return name
}

func reserved(name string) bool {
	base, _, _ := strings.Cut(strings.ToUpper(name), ".")
	base = strings.TrimRight(base, " ")
	switch base {
	case "CON", "PRN", "AUX", "NUL":
		return true
	}
	return len(base) == 4 && (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) && base[3] >= '0' && base[3] <= '9'
}
