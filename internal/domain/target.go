package domain

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
)

type Record struct{ Origin, Table, SysID string }

type Target struct {
	record Record
	field  string
}

func (t Target) QueueKey() Record { return t.record }
func (t Target) Field() string    { return t.field }

var (
	identifier       = regexp.MustCompile("^[A-Za-z_][A-Za-z0-9_]*$")
	sysID            = regexp.MustCompile("^[0-9a-fA-F]{32}$")
	label            = regexp.MustCompile("^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$")
	errInvalidTarget = errors.New("invalid target")
)

// Limit origins to ASCII DNS names to avoid ambiguous URL spellings.
func NewTarget(origin, table, id, field string) (Target, error) {
	scheme, authority, ok := strings.Cut(strings.TrimSuffix(origin, "/"), "://")
	if !ok || !strings.EqualFold(scheme, "https") || len(scheme) != 5 || !identifier.MatchString(table) || !identifier.MatchString(field) || !sysID.MatchString(id) {
		return Target{}, errInvalidTarget
	}
	host, port, explicit := strings.Cut(authority, ":")
	if len(host) > 253 {
		return Target{}, errInvalidTarget
	}
	for part := range strings.SplitSeq(host, ".") {
		if !label.MatchString(part) {
			return Target{}, errInvalidTarget
		}
	}
	canonical := "https://" + strings.ToLower(host)
	if explicit {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return Target{}, errInvalidTarget
		}
		if n != 443 {
			canonical += ":" + strconv.Itoa(int(n))
		}
	}
	return Target{Record{canonical, strings.ToLower(table), strings.ToLower(id)}, strings.ToLower(field)}, nil
}
