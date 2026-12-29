package domain

// Descriptor names one field that NowSync can open. This table is the only place
// that decides which tables and fields are read and written. The extension keeps
// the same pairs in clients/browser/src/contract.ts.
type Descriptor struct {
	Table, Field string
	Writable     bool
	Extension    string // of the workspace file, without a dot
}

// Tables returns each supported script table once in descriptor order.
func Tables() []string {
	seen := map[string]bool{}
	var tables []string
	for _, d := range descriptors {
		if !seen[d.Table] {
			seen[d.Table] = true
			tables = append(tables, d.Table)
		}
	}
	return tables
}

var descriptors = []Descriptor{
	{Table: "sys_script_include", Field: "script", Extension: "js", Writable: true},
	{Table: "sys_script", Field: "script", Extension: "js", Writable: true},
	{Table: "sys_script_client", Field: "script", Extension: "js", Writable: true},
	{Table: "sp_widget", Field: "script", Extension: "js", Writable: true},
	{Table: "sp_widget", Field: "template", Extension: "html", Writable: true},
	{Table: "sp_widget", Field: "css", Extension: "css", Writable: true},
	{Table: "sys_ui_script", Field: "script", Extension: "js", Writable: true},
	{Table: "sys_script_fix", Field: "script", Extension: "js", Writable: true}, // a push saves the text and never runs it
	{Table: "sp_widget", Field: "client_script", Extension: "js", Writable: true},
	{Table: "sp_widget", Field: "link", Extension: "js", Writable: true},
	{Table: "sys_ui_action", Field: "script", Extension: "js", Writable: true},
	{Table: "catalog_script_client", Field: "script", Extension: "js", Writable: true},

	// These can be opened but not pushed. Set Writable after a push of the table and
	// its update set entry were confirmed on an instance.
	{Table: "sys_ui_page", Field: "html", Extension: "html"},
	{Table: "sys_ui_page", Field: "client_script", Extension: "js"},
	{Table: "sys_ui_page", Field: "processing_script", Extension: "js"},
	{Table: "sys_ui_macro", Field: "xml", Extension: "xml"},
	{Table: "sysauto_script", Field: "script", Extension: "js"},
	{Table: "sysevent_script_action", Field: "script", Extension: "js"},
	{Table: "sys_ws_operation", Field: "operation_script", Extension: "js"},
	{Table: "sp_angular_provider", Field: "script", Extension: "js"},
	{Table: "sp_css", Field: "css", Extension: "css"},
	{Table: "sp_header_footer", Field: "script", Extension: "js"},
	{Table: "sp_header_footer", Field: "template", Extension: "html"},
	{Table: "sp_header_footer", Field: "css", Extension: "css"},
	{Table: "sp_header_footer", Field: "client_script", Extension: "js"},
	{Table: "sp_header_footer", Field: "link", Extension: "js"},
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
