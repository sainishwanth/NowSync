# Workbench V1–V14 (docs only)

Release searched: Australia corpus in `~/snow-data/docs/australia/text/`, then official docs on the web only where the corpus was silent. No instance, no snu, no SN Utils. Verdicts are documented / contradicted / not documented. "Not documented" means no statement was found, not that the claim is false.

## V1 — `nameLIKE` contains; case

**Verdict:** documented.

**Fact:** In an encoded query and in the Table API, `LIKE` means the string field contains the value. Example shape: `short_descriptionLIKESAP` / `nameLIKE<text>`. It applies only to string fields. The Table API also says column names, operators, and values are case-sensitive. The Australia operators article does not mention case. GlideRecord `addQuery` is a different API: it says `LIKE` is not supported and `CONTAINS` must be used. That does not replace `LIKE` in `sysparm_query`.

**Quote:** "contains … LIKE … short_descriptionLIKESAP … characters \"SAP\" appear anywhere in the value" (Operators available for filters and queries, Australia). "LIKE: <col_name> contains the specified string <value>. Only works for <col_name> fields whose data type is string." and "Column names, operators, and values are case-sensitive." (`api-reference.txt` ~40112–40118). "The LIKE operation is not supported. Administrators must use CONTAINS in the query." (`api-reference.txt` ~6941–6943, GlideRecord operators only).

**Source:** https://www.servicenow.com/docs/access?context=r_OpAvailableFiltersQueries&version=australia&pubname=australia-platform-user-interface ; `~/snow-data/docs/australia/text/api-reference.txt`.

**Live check:** Whether a mixed-case `nameLIKE` actually matches on this instance. The operators page is silent on case; only the Table API sentence says values are case-sensitive.

## V2 — `name` on business rules, client scripts, widgets, UI scripts

**Verdict:** documented (labels). The column token `name` is explicit only for the widget Fluent property.

**Fact:** Each of these has a Name field that is the human name, separate from the table the script runs on. Business rule form: Name, "Enter a name for the business rule"; the table it runs on is Table, not Name. Client script form: Name, "Name of the client script." UI script form: "Name of the UI script. Ensure the name is unique." Service Portal Fluent `SPWidget.name`: "Required. A name for the widget."

**Quote:** "Name — Enter a name for the business rule." (`api-reference.txt` ~3589–3591). "Name — Name of the client script." (`api-reference.txt` ~16316–16318). "Name of the UI script. Ensure the name is unique on your system." (`api-reference.txt` ~16472). "name … Required. A name for the widget." (`application-development.txt` ~86521–86525).

**Source:** `~/snow-data/docs/australia/text/api-reference.txt`, `application-development.txt`.

**Live check:** That the stored column is `name` on `sys_script`, `sys_script_client`, and `sys_ui_script`, and that widget search should use `name` rather than the widget id if both exist. Docs do not print those column names except the Fluent `name` property.

## V3 — rows hidden by access rules disappear silently from lists and counts

**Verdict:** not documented (the silent part).

**Fact:** A failed table read ACL denies display of the records. Query business rules can run before the database query "to prevent users from accessing certain records." Query ACLs (`query_range` for contains/starts with/ends with, `query_match` for is/is not) can be enforced on list counts via properties. Nothing found says the omitted rows vanish with no message, or that counts drop with no "security constraints" notice.

**Quote:** "read — Enables users to display records from a table." and "If a user fails all table ACLs, the user cannot access any fields in the table." (`platform-security.txt` ~114800–114802 and the ACL types page). "Use this query business rule to prevent users from accessing certain records." (`api-reference.txt` ~4184–4185). "Set com.glide.security.query_acl.enabled.list_count to true to enforce query ACLs on list count queries." (`platform-security.txt` ~29769–29770).

**Source:** `~/snow-data/docs/australia/text/platform-security.txt`, `api-reference.txt`.

**Live check:** Table API and the list UI, with and without read access: HTTP status, empty `result`, and whether any row-removed message appears. Keep the plan's cautious wording either way.

## V4 — `sys_db_object.name`, `super_class`, `super_class.name`

**Verdict:** documented for the parent field name; dotted `super_class.name` only by the general dot-walk rule.

**Fact:** `sys_db_object` has one record per table. The parent is the field labeled Extends table, technical name `super_class`. Australia corpus shows the label ("Extends table" on `sys_db_object_list`) but not the token `super_class`. Official product docs (Xanadu, French page of the same article) name it. Table API dot-walking of a reference is documented (`company.stock_symbol`), not specifically `super_class.name`.

**Quote:** "The Tables [sys_db_object] table contains a record for each table in the database." (`platform-administration.txt` ~25561). "le champ Étend la table (super_class) sur l'enregistrement Table (sys_db_object)." https://www.servicenow.com/docs/r/fr-FR/xanadu/application-development/servicenow-studio-classic/tips-production-deployment.html . "you can retrieve all incident records where the incident Company has a specific Stock symbol value … sysparm_query=company.stock_symbol=NYX" (`api-reference.txt` ~40182–40186).

**Source:** corpus `platform-administration.txt` ~25561 and ~116037; Xanadu French docs URL above; `api-reference.txt` dot-walk section.

**Live check:** `sysparm_fields=name,super_class,super_class.name` returns the parent table name, and a cycle/empty parent stops the chain. One release only.

## V5 — dictionary columns; table row has empty `element`

**Verdict:** documented for the empty column and type Collection. `column_label`, `internal_type`, and `reference` as dictionary columns are not documented.

**Fact:** The dictionary list has one row per table and one row per column. The table's own row has the table name, an empty Column name, and Type Collection. An official script queries `sys_dictionary.element` for the column name (`ssn`). The plan's other column names are not stated as dictionary fields. `column_label` in the corpus is an Import Set column label, not a dictionary field. `internal_type` appears as a platform field-type name, not as "the dictionary column that stores the type."

**Quote:** "The list includes a row for each table as well as a row for each column (field) in the table." "finding the row with the correct table name, an empty entry for the Column name, and a Type of Collection." (`platform-security.txt` ~51197–51203). "dictionaryGR.addQuery(\"element\", \"ssn\")" on `GlideRecord("sys_dictionary")` (`api-reference.txt` ~90518–90527).

**Source:** `~/snow-data/docs/australia/text/platform-security.txt`, `api-reference.txt`.

**Live check:** Column names `name`, `element`, `column_label`, `internal_type`, `reference` on `sys_dictionary`, and that the collection row's `element` is empty. Do not request that row as a field (the plan already says this).

## V6 — who can read `sys_db_object` and `sys_dictionary`

**Verdict:** documented for `sys_dictionary`; not documented for `sys_db_object`.

**Fact:** The Security jump-start ACL plugin (installed automatically on new instances; not meant to be installed on existing ones) includes:

- `sys_dictionary` read/write/create: personalize_dictionary required
- `sys_dictionary.*` read: personalize_dictionary

`personalize_dictionary` is contained by `admin`, by `personalize`, and by `search_application_admin`. It is not listed inside `personalize_rules` (that role has `business_rule_admin` and `client_script_admin` only). Admin can also override ACLs and pass all role checks. No ordinary developer role other than those containers is documented as able to read the dictionary. A developer without `personalize_dictionary` (and without `admin`, `personalize`, or `search_application_admin`) is the documented denial for dictionary read.

`sys_db_object` does not appear in that ACL list. Docs say integration users "need roles to access" `sys_db_object` and `sys_dictionary` to list table names and fields, and that flow designers "must have read access" to both, but they do not name the role. The Tables module is described as something an administrator uses. That is not an ACL verdict.

**Quote:** "sys_dictionary … personalize_dictionary role required to read/write/create Dictionary records" and "sys_dictionary.* … personalize_dictionary role can read Dictionary fields." (`platform-security.txt` ~115318–115330). "This plugin is installed automatically on all new instances." "This plugin isn’t intended for existing instances." (`platform-security.txt` ~115108–115113). "• personalize_dictionary" under Administrator [admin] Contains Roles (`platform-administration.txt` ~20047–20081). "Users with the personalize_dictionary role can personalize dictionary entries and labels." (`platform-administration.txt` ~21395–21396). "they need roles to access the Table [sys_db_object] and Dictionary Entry [sys_dictionary] tables" (`integrate-applications.txt` ~116857–116860). "Flow designers must have read access to the sys_dictionary and sys_db_object tables" (`integrate-applications.txt` ~126587–126591).

**Source:** `platform-security.txt`, `platform-administration.txt`, `integrate-applications.txt`.

**Live check:** Still required before PR 7. One admin and one ordinary developer, Australia (or the instance's actual release). Read one extended table's `sys_db_object` row and its `sys_dictionary` rows. Record the role, not names. The jump-start list is the plugin's ACLs, not a proof that no other read ACL exists on an existing instance.

## V7 — documented client API that lists a loaded form's field names

**Verdict:** not documented.

**Fact:** GlideForm (`g_form`) customizes a form field by field (`getValue`, `setValue`, `getUniqueValue`, `getTableName`). `getSections()` returns the form's section HTML elements, not field names. `getElement` / `getFormElement` are single controls and are deprecated on mobile. `getEditableFields` does not appear in the corpus or in the GlideForm reference that was retrieved.

**Quote:** "The GlideForm API provides methods to customize forms." "Access GlideForm methods using the g_form global object." https://www.servicenow.com/docs/access?context=c_GlideFormAPI&version=australia&pubname=australia-api-reference . "getSections() … Array of HTML elements | Form's sections." (GlideForm reference, Brazil mirror of the same API page).

**Source:** Australia GlideForm page above; `api-reference.txt` uses `g_form.getUniqueValue` / `getTableName` only.

**Live check:** None until a documented method is found. Do not add the form fallback on an undocumented `g_form` call. If V6 fails, the fallback in the plan has no documented API.

## V8 — `sys_script` fields and values

**Verdict:** documented as form labels and values. The column tokens `collection`, `action_insert`, `action_update`, `action_delete`, `action_query` are not documented.

**Fact:** Business rule form fields: Name; Table (the table the rule runs on); Active; When = display, before, async, or after; Order (lowest to highest); Insert; Update; Delete; Query. Query is for before rules and runs only for the table queried, not for reference-field tables. No Inherited field is listed.

**Quote:** "When … display, before, async, or after the database operation is complete." "Order … from lowest to highest." "Insert / Update / Delete / Query" check boxes (`api-reference.txt` ~3624–3658). "Most business rules run on a specific table, which is defined in the Table field." (`api-reference.txt` ~3526–3527).

**Source:** `~/snow-data/docs/australia/text/api-reference.txt` ~3526–3658.

**Live check:** `sysparm_fields` names. Map Table → whatever column the instance returns (the plan's `collection`), and the four action checkboxes, before requesting them. Drop any name the instance omits.

## V9 — `sys_script_client` fields, including child tables

**Verdict:** documented (labels). The Inherited column's technical name is not documented.

**Fact:** Client script form: Name, Table, UI Type (Desktop, Mobile / Service Portal, All), Type (`onLoad`, `onSubmit`, `onChange`, `onCellEdit`), Field Name (only for onChange and onCellEdit), Active, Inherited, Global, View. Inherited is the child-table flag, and it is opt-in. Global here means "runs on all views," which is a different field from Table = Global.

**Quote:** "Inherited — Indicates whether the client script applies to extended tables." "Field Name — Name of the field to which the script applies. Available only if the script responds to a field value change (onChange or onCellEdit script types)." (`api-reference.txt` ~16380–16397). "A global client script is any client script where the selected Table is Global." (`api-reference.txt` ~16079).

**Source:** `~/snow-data/docs/australia/text/api-reference.txt` ~16079 and ~16311–16397.

**Live check:** The column name behind Inherited (do not guess it). UI Type values if the plan filters classic vs workspace scripts.

## V10 — business rules of a parent also run for child tables

**Verdict:** not documented.

**Fact:** No Australia statement that a business rule whose Table is the parent also runs for rows in an extended table. The client-script Inherited flag shows that child-table behavior is explicit for client scripts. A hit that "Business rules are metadata inherited from the base instance" is about developer sandboxes, not table extension. Table extension docs say child classes derive fields, not that parent business rules fire.

**Quote:** none for the claim. Nearest unrelated sentence: "Business rules are metadata inherited from the base instance." (`application-development.txt` ~103750–103751, Developer Sandboxes).

**Source:** searched `application-development.txt`, `api-reference.txt`, `platform-administration.txt`.

**Live check:** One extended table, one parent business rule, with and without a `sys_class_name` condition. Until then, do not claim inheritance. The plan's fallback wording ("defined on parent table", no execution claim) matches this gap.

## V11 — list address and `sysparm_query`, including the navigation shell

**Verdict:** documented for `/{table}_list.do` and `sysparm_query`. Not documented for the navigation-shell frame.

**Fact:** A list URL is `<table>_list.do`. `sysparm_query=[column][operator][value]` filters it. Examples use `incident_list.do?XML&sysparm_query=priority=1` and the same parameter without the export processor. `nav_to.do` appears as an instance URL prefix in another book, not as the frame that holds a list.

**Quote:** "Specify the table form or list to export. For example: incident_list.do" and "Query for specific records by adding the sysparm_query parameter. The required syntax is sysparm_query=[column name][operator][value]." (`platform-administration.txt` ~37463–37479).

**Source:** `~/snow-data/docs/australia/text/platform-administration.txt` ~37428–37500.

**Live check:** A classic list opened inside the navigation shell: which frame's address has `*_list.do` and `sysparm_query`. If it is not there, the plan already says no list commands.

## V12 — address follows filters applied in the page

**Verdict:** not documented.

**Fact:** Docs show how to put `sysparm_query` on a URL. They do not say the address bar updates when the user changes the filter in the list.

**Quote:** none.

**Source:** searched the corpus for the list URL and `sysparm_query`.

**Live check:** Filter a list in the page, then read the address before and after. Until then keep the "query from the address" label.

## V13 — rate limits for a handful of parallel reads

**Verdict:** not documented.

**Fact:** No Table API rate limit for a few parallel GETs. Related, not the same: "Unusually large sysparm_limit values can impact system performance" (default limit 10000). Transaction quotas exist as a performance control. Scripted REST APIs can have their own rate-limit rules. None of these state a number for a handful of Table API reads.

**Quote:** "Unusually large sysparm_limit values can impact system performance." "Default: 10000" (`api-reference.txt` ~40049–40052). "set REST API rate limits" is under a custom chat scripted REST procedure (`conversational-interfaces.txt` ~26414), not the Table API.

**Source:** `api-reference.txt`, `conversational-interfaces.txt`, `platform-administration.txt` (transaction quotas ~157435).

**Live check:** Only if the live instance returns 429. The plan's cap (four at a time, no retry) is not contradicted.

## V14 — lookups from pages that are not classic forms

**Verdict:** not documented.

**Fact:** The Table API is a REST endpoint (`/api/now/table/...`), not a classic-form feature. Nothing found says a session GET issued from a workspace page succeeds, or that it fails. Client scripts with UI Type "Mobile / Service Portal" run in configurable workspace UIs; that is script execution, not Table API access from the page.

**Quote:** "UI Type … Mobile / Service Portal: The script runs only in mobile, portal, or configurable workspace UIs." (`api-reference.txt` ~16324–16329). No quote for the lookup claim.

**Source:** `api-reference.txt` Table API and client-script UI Type.

**Live check:** One Table API GET from a workspace page with the same signed-in session the extension uses, and one from a classic form. The plan already says to ask for a classic page if this fails.

## What changes the plan

- V1: keep `nameLIKE` for "contains". Do not switch the Table API query to `CONTAINS`. Treat case as sensitive unless a live check shows otherwise.
- V6: do not assume an ordinary developer can read `sys_dictionary`. Documented read role is `personalize_dictionary` (admin contains it; `personalize_rules` does not). `sys_db_object` is still unknown. Decision 3 stands: do not build job B as if V6 passed. PR 7's live check (admin and one ordinary developer) is still required, because the ACL list is the jump-start plugin.
- V7: there is no documented form API to list field names, so the form fallback is not backed by docs.
- V9: client scripts apply to child tables only when Inherited is set. Do not copy the business-rule assumption onto them.
- V10: parent business-rule inheritance is not documented. Do not claim those rules run for the child.
- V5: the table's own dictionary row is the one with an empty column name and type Collection. Exclude it. Do not invent the undocumented column names.
- V12 and V14 stay open. V11's `table_list.do?sysparm_query=` can be used; the navigation frame cannot, until a live check.
