package domain

// Descriptor names one field that NowSync can open. This table is the only place
// that decides which tables and fields are read and written. The extension keeps
// the same pairs in clients/browser/src/contract.ts.
type Descriptor struct {
	Table, Field string
	Writable     bool
	Extension    string // of the workspace file, without a dot
}

var descriptors = []Descriptor{
	{Table: "sys_script_include", Field: "script", Extension: "js", Writable: true},
	{Table: "sys_script", Field: "script", Extension: "js", Writable: true},
	{Table: "sys_script_client", Field: "script", Extension: "js", Writable: true},
	{Table: "sp_widget", Field: "script", Extension: "js", Writable: true},
	{Table: "sp_widget", Field: "template", Extension: "html", Writable: true},
	{Table: "sp_widget", Field: "css", Extension: "css", Writable: true},
	{Table: "sys_ui_script", Field: "script", Extension: "js", Writable: true},
}

// Fields names the supported fields of a table, none for an unsupported table.
func Fields(table string) (fields []string) {
	for _, d := range descriptors {
		if d.Table == table {
			fields = append(fields, d.Field)
		}
	}
	return fields
}

func Describe(table, field string) (Descriptor, bool) {
	for _, d := range descriptors {
		if d.Table == table && d.Field == field {
			return d, true
		}
	}
	return Descriptor{}, false
}
