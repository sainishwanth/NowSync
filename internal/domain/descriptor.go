package domain

// Descriptor names one field that NowSync can open. This table is the only place
// that decides which tables and fields are read and written.
type Descriptor struct {
	Table, Field string
	Writable     bool
	Extension    string // of the workspace file, without a dot
}

var descriptors = []Descriptor{
	{Table: "sys_script_include", Field: "script", Extension: "js", Writable: true},
}

func Describe(table, field string) (Descriptor, bool) {
	for _, d := range descriptors {
		if d.Table == table && d.Field == field {
			return d, true
		}
	}
	return Descriptor{}, false
}
