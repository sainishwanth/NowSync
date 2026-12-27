# NowSync browser extension

Opens a saved ServiceNow script in your editor. The signed-in page does the reading. Cookies and the session token stay in the page.

Development ID: `fkkjlbnipecgbggiglbjmjhidjjemmgp`

## Set up

1. Build: `npm ci && npm run build` in this directory. Load `dist` as an unpacked extension.
2. Install the native host for your browser, using the ID above:

   `nowsync host install --browser chrome --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp`

   `brave`, `chromium` and `edge` work the same way. `nowsync host status` shows what is installed.
3. Open the instance, click the toolbar icon, then Connect. That grants this origin only.
4. On the form of a saved Script Include, business rule, client script, UI script or widget, choose Open in editor. For a widget, choose the field first: `script`, `template` or `css`. **Send scripts to** chooses Neovim, VS Code, Emacs or only a file. The choice is kept, and Alt+Shift+O opens the `script` field there too.

The Phase 0 preview still works when the service is not running.

## Which page counts as a record

A saved record on a classic form, opened directly or in the classic frame of the navigation shell. The loaded form names the record, so a query link such as `/sys_script_include.do?sysparm_query=name=Greeting` works too. A list and a new form are not records. If the URL and the form name different records, nothing is offered. Workspace pages are not recognised.

## Record commands

On a saved record of any table, the popup offers four commands. They need neither the service nor Connect, and they send no API request:

- Copy sys_id
- Copy link: `{origin}/{table}.do?sys_id={sys_id}`
- Copy encoded query: `sys_id={sys_id}`
- Open table list in a new tab: `{origin}/{table}_list.do`, an ordinary page load

They are hidden on every other page. Each click first checks that the tab still shows the same record.

## What it reads

Same-origin GETs to `/api/now/table` unless noted, with `sysparm_display_value=false` and `sysparm_exclude_reference_link=true`. Lists use `sysparm_limit` 2 unless noted.

- Who is signed in: `sys_user` where `sys_id=javascript:gs.getUserID()`, fields `sys_id,name,user_name`. Exactly one row is accepted.
- Current update set and scope: `sys_user_preference` where `user={id}^nameINsys_update_set,apps.current_app` (limit 10, fields `name,value`). Then `sys_update_set/{id}` (`sys_id,name,state,is_default`) and `sys_scope/{id}` (`sys_id,name`). `global` needs no second read. When the update set is saved but no application is, the scope is global. An empty answer leaves both unknown.
- Production hint: `sys_properties` where `name=glide.installation.production`, field `value`. A personal developer instance (`dev` and at least five digits on `service-now.com`) is never treated as production, because it ships with this property set to `true`. For every other host `true` or `false` wins. If the read fails, for example with a timeout or a server error, the host is treated as production until a later read succeeds. If the user may not read the property or it is not there, a host that looks like a developer, test or UAT instance is not treated as production, and any other host is.
- The saved script: `/{table}/{sys_id}` with `sys_id`, `name`, the requested field, and `sys_scope,sys_scope.scope,sys_mod_count,sys_updated_on,sys_updated_by`. The user is read again afterwards; a different user is refused.
- Immediately before a push, the current update set: `sys_user_preference` where `user={id}^name=sys_update_set` (limit 10, fields `name,value`). One value is required, and it must be the reviewed set. Anything else sends nothing.
- A push, only after the service has reviewed it: one `PATCH /{table}/{sys_id}` whose body is that field and nothing else. It is not repeated, even if the page goes away after the request. Immediately before it, the user, the update set (`sys_update_set/{id}`, same fields as above) and the record are read again. If the revision, user, scope or update set no longer matches, or the set is a default one or does not say so, nothing is sent. A failure after the request is unknown.
- For `nowsync pull`, the scope: `sys_scope` where `scope={name}`, fields `sys_id,scope` (not for `global`). Then the number of records per table: `/api/now/stats/sys_metadata` where `sys_scope={id}`, grouped by `sys_class_name`.
- For `nowsync pull`, the record names of a supported table: `/{table}` where `sys_scope={id}^sys_class_name={table}`, ordered by `sys_id`, fields `sys_id,name,sys_class_name,sys_scope`, in pages of up to 1000. Each script is then read like a single one. The user is read before and after, as for a script.
- For `nowsync report`, the size of the current update set: `/api/now/stats/sys_update_xml` where `update_set={id}`. Then its entries: `sys_update_xml` where `update_set={id}`, ordered by `sys_id`, fields `sys_id,name,target_name,update_set`, in pages of up to 1000. The payload is not requested. The user is read before and after.
- After a push, the update-set entries of that record: `sys_update_xml` where `update_set` is the reviewed set and `name` is `{table}_{sys_id}`, fields `sys_id,update_set,sys_mod_count,sys_updated_on,sys_updated_by`, limit 20.

The toolbar preview of a Script Include is a separate GET of `sys_script_include/{sys_id}` with `sys_id,name,script,sys_scope,sys_scope.name,sys_mod_count,sys_updated_on,sys_updated_by,active`.

A field omitted from the reply is hidden. HTTP 403 is denied, 404 is missing. A login page or 401 means the session has ended.
