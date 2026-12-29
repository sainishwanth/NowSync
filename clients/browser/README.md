# NowSync browser extension

Opens a saved ServiceNow script in your editor. The signed-in page does the reading. Cookies and the session token stay in the page.

Development ID: `fkkjlbnipecgbggiglbjmjhidjjemmgp`

## Set up

1. Build: `npm ci && npm run build` in this directory. Load `dist` as an unpacked extension.
2. Install the native host for your browser, using the ID above:

   `nowsync host install --browser chrome --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp`

   `brave`, `chromium` and `edge` work the same way. `nowsync host status` shows what is installed.
3. Open the instance, click the toolbar icon, then Connect. That grants this origin only.
4. On a saved [supported record](../../docs/USER_GUIDE.md#what-it-does), choose a field if offered, then Open in editor. The arrow beside it (**Send scripts to**, on other pages under **Settings**) chooses Neovim, VS Code, Emacs or only a file. Alt+Shift+O uses the saved choice and opens `script` or the first listed field if there is no `script`.

The Phase 0 preview still works when the service is not running.

## First page of the popup

`src/first-page.ts` decides what leads. The preview, the look at the page and the answer of the worker report there in any order. At most one button is filled: Open for a script, Show fields on form for another record, Connect without a connection, Copy command without the local program, and Refresh when you are signed out or the program cannot be used. On other pages the search has the focus. None of this sends a request of its own.

`node tests/popup-states.mjs [folder]` draws every state with fictional data in the browser of `BROWSER_PATH`, checks focus, filled button and clipping, and saves the pictures. `tests/browser.mjs` runs it too.

## Which page counts as a record

A saved record on a classic form, opened directly or in the classic frame of the navigation shell. The loaded form names the record, so a query link such as `/sys_script_include.do?sysparm_query=name=Greeting` works too. A list and a new form are not records. If the URL and the form name different records, nothing is offered. Workspace pages are not recognised.

## Record commands

On a saved record of any table, the popup offers four commands. They need neither the service nor Connect, and they send no API request:

- Copy sys_id
- Copy link: `{origin}/{table}.do?sys_id={sys_id}`
- Copy encoded query: `sys_id={sys_id}`
- Open list of the table in a new tab: `{origin}/{table}_list.do`, an ordinary page load

They are hidden on every other page. Each click first checks that the tab still shows the same record.

## Find a script

The popup and palette use the same search as the editors. It names unfinished tables and warns about hidden matches when a total is available. An unexpected name is skipped and the table marked incomplete. Editor cancellation ignores replies locally; it does not send a cancel message to the browser.

On any page of an instance, type part of a name in the popup and press Enter. It searches all 16 supported tables and shows name, type and scope. Each record appears under its own table. Choosing a result opens its form in a new tab. It needs neither the service nor Connect. Letters, digits, spaces, `_`, `.` and `-` are accepted, 2 to 80 characters. Each table shows at most 50 results and says when more exist. A table that your account may not read is named. Missing tables are listed under **Not on this instance**. Not proven live yet, also not from workspace pages.

## Field names and values

On a saved record of any table, **Field names and values** in the popup lists each field that the instance returns: its technical name, the stored value, and the display value where it differs. The filter works on the loaded data. Copying gives the exact value; on screen, long values are shortened and characters that hide or reorder text appear as codes such as `<U+202E>`.

These are saved values. Unsaved form edits are not included, and fields that your account may not read can be missing. The values stay in the popup. They are cleared on refresh, and within about a second when the page shows another record or loads again.

## Fields on the form

On a connected instance, double-click an empty part of a classic form or a field label. You can also press Alt+Shift+F or click **Show fields on form** in the popup.

Each classic form label shows its column name as a small button. Click copies the column name. Shift+click copies `table.column`. A side panel lists all fields that the instance returns, with stored values, display values, unsaved form changes, reference links (when the target table is known), and encoded query copies. Double-click again or press Escape to close it.

The panel shows the saved record at the time it was read. **Refresh** reads the saved record again and marks labels that the form added later.

The filter searches column, label, stored value, display value and unsaved form value, also the part of a long value that is not shown. Long values are cut to 200 characters and 5 lines. **Show all** opens one. Copying always gives the full value.

Drag the left edge to change the width, or focus it and use the left and right arrow keys, Home and End. The width lasts until the page loads again. It is not stored.

**Changed** checks the form again each time you choose it. It accepts the saved value or its display text. It ignores differences in line endings. It skips currency, prices, durations, journals and read-only text. It also skips a list if the saved choice is missing. An editor may not have put your latest text in the form yet. The panel cannot see that text.

On a form that still loads, the panel opens with **Waiting for the form…** and reads nothing until the page is complete enough to show all its fields.

The panel hides password fields and columns whose names contain `password`, `passwd` or `secret`, or end in `_token`. The type of the label or of the input tells what is a password field. The worker finds the password fields in the form itself, before and after the read, and gives no values to a page that is still being read. The panel checks again when the reply arrives, and then twice a second: if the form adds a password field later, its value is hidden again. A password field that is not on the form is hidden only if its name matches. The popup list uses only the name rule. An unreadable value gets its own note. **Copy query** skips `^`, control characters, line breaks, `javascript:` prefixes and special words such as `NULL`.

The worker checks the form URL, table, record ID and document before and after the read. It refuses an ambiguous form. Disconnecting, losing site access or reloading the extension closes the panel. The panel is in a closed shadow root, so scripts of the page cannot read its content directly. The page can still see the keys you type in the filter and the text you select in the panel.

This works on classic forms, directly and inside `iframe#gsft_main`. Workspace pages have no classic labels, so it does nothing there. On a new record, the panel shows labels and column names only. It has no values, value buttons or value filters, and it reads no record. An option under **Settings** in the popup turns double-click off.

## Command palette

On a connected instance, press Alt+Shift+K or click **Command palette** in the popup. The popup closes and a box opens over the top page, also over the navigation shell and a workspace. It opens in a page that still loads, too. The button in the popup never closes a palette that is already open. If it cannot open, the popup says why. After the shortcut the NowSync button shows **!**, and its tooltip says why.

Type to narrow the list. Every word you type must appear, and a match at the start of a word comes first. The arrow keys move, and Enter runs the row. If you press them before the list has caught up, they apply to the list for the text you typed. Holding Enter down is one press, and a second Enter does not repeat an action that is still running. Ctrl+Enter, or Cmd+Enter on macOS, opens a page in a background tab. Escape, the shortcut again, or a click outside closes the box and returns the focus. If the fields panel is also open, Escape closes the palette first. A key that closed the palette is kept from the page until you let go of it. Alt+Shift+F closes the palette and moves the keyboard to the panel.

On a saved classic form you can copy the sys_id, the link or the query `sys_id=<id>`, open the table list, show fields, and open a supported table in the editor chosen in the popup. The result of the editor, or the problem, stays in the palette. **Show fields** closes the palette and moves the keyboard to the panel. It reads the record, as the button in the popup does. The list also offers plain lists: each script table, update sets in progress, the system log, scheduled jobs, tables, the dictionary and properties. Those are ordinary page loads.

A name such as `incident` offers **Open list incident**. A name and a number, such as `incident INC0010001`, opens the list with `number=` that value, and a name and a sys_id opens the list with `sys_id=` that value. **New record in …** and **Open record** open a form directly. They are offered only for the supported script tables and for the table of the saved form that is open now, because only those names are known to have a form. For any other name, `/{name}.do` can be a page that does something when it opens, such as `cache` or `logout`, and no list of such names can be complete. The worker applies the same rule again when it opens a page (`hasForm` in `src/palette.ts`). The palette cannot tell whether the table exists, so it never says that it found one. This relies on ServiceNow's rule that `/{name}_list.do` is the list of a table. A custom page whose own name ends in `_list` would open too.

**Search scripts for "…"** is the last row when the text is one that the popup search accepts. Nothing is searched until you choose it. Results replace the list and show the name, type and scope. Enter opens the record. Escape, or Backspace in an empty box, goes back, and so does typing. Tables that your account cannot read, missing tables and tables with more than 50 matches are named as in the popup. The palette closes when another page loads, you disconnect, site access ends, or the extension reloads. It also closes when the form that its record commands belong to is replaced or gets another URL, also inside the navigation shell. If only the URL of the shell or workspace around it changes, the palette stays with its text and asks for its commands again. On a page that still loads, the record commands appear as soon as the form can be identified, at the latest shortly after the page has loaded.

While the palette is open it keeps the keyboard focus, even if the page asks for it. A page can still win, for example with an open modal dialog or a field that takes the focus back each time it loses it. Then the palette closes or does not open, and the NowSync button shows **!** with the reason. The page's own shortcuts do not run for keys typed in the palette. In a page that was already open when you connected or updated the extension, a shortcut that the page registered on its window earlier can still run until you reload that page.

`command-palette.js` is a classic script and cannot import, so it repeats the two small functions that build elements and show hidden characters in `form-fields.js`. The texts that the popup and the palette share are in `src/wording.ts`.

## Update set switcher

On a connected instance, the popup shows the current set and scope in one row, with the warnings below it. A click on the row opens the search, the pins and the list. Without access to the picker it shows what the session read found, so the current set and its warning stay visible. **↻ Sets** reads them again for each click. It warns about Default, also about any set named Default, because a push refuses both. If the flag cannot be read, it says **Default status unknown**. If the name of the current set or its scope is empty or has hidden characters, the popup says that it cannot be shown. The Default warning still works. The list is still there, but nothing can be switched, undone or pushed.

The list starts with the current scope. It counts unreadable rows and skips them. Search by set name or scope. Typing always searches the instance, because the instance can leave out rows without saying so. The text can have up to 80 characters. `^`, control or hidden characters, line breaks and `javascript:` at the start are refused. Clear the box to load the first page again.

You can pin sets with a star. A pinned set that the instance does not find is shown as **Not found** with an **Unpin** button. NowSync remembers the last 5 sets you switched to per instance. It offers only scopes that the picker allows. If that list is unavailable, you can still switch within the current scope. By default, ServiceNow lets only administrators use its picker.

A push and a switch never overlap in this extension while answers arrive in time. Try again after the first finishes. Entering a scope selects the last set used there. On a first visit, ServiceNow selects Default and can create it if missing. NowSync checks the scope before selecting another set. It skips that step if the target is already current. It checks both IDs before reporting success.

Before each write (scope change, set change or push) NowSync stores a marker for that instance in session storage. If it cannot store the marker, it sends nothing. The marker of a push comes before its last checks, so that nothing waits between them and the `PATCH`. If a check stops the push, the marker goes at once. A definite answer removes the marker too. Every answer below 500 is definite, including an oversized reply below 500, a refused push, a redirect to sign-in, or a saved push whose reply lacks a field. A timeout, any 5xx answer (whatever the size of its body), a lost tab or a stopped worker is not. Then no push and no switch starts for 120 seconds after the marker was stored. This is also so if the worker stopped during the checks of a push, because the next worker cannot know that nothing was sent. The popup shows the last read set, "not known yet" and the time when the wait ends. Without access to the picker it shows the set that the session read found. A switch ends the wait earlier when a read shows its target scope and set. After 120 seconds the marker itself stops nothing, even if nobody can read the picker. But a check of a switch marker after the wait can refuse a push or switch for up to 5 seconds more, while it reads the current set. A marker with a time in the future does not count and is removed. A page that wakes up after the 18-second limit sends nothing. For a push, the time to store the marker counts towards this limit.

The marker of a switch can explain the current set for 10 minutes after the write. If the writes got definite answers but the check afterwards failed, NowSync keeps the previous pair in a separate session record. This record blocks nothing, also not while NowSync checks it. If a push or switch starts during that check, or you disconnect, the check may be incomplete. For example, **Undo** can be there while the recent set is still missing. After a push, the next check completes it. If the worker cannot read the current set but the popup can, the popup asks the worker once more. The first good read after any wait, or a read that shows the target, uses the marker or record up. If the scope is the target scope and the pair differs from the one before, the popup says "Now in" with the set and scope. It offers **Undo** for the exact target and **Go back** for any other set. It cannot know whether the switch or you chose that set. Only the exact target becomes a recent set. A push in between keeps both. The first write of a new switch, or Disconnect, removes the separate record. After 10 minutes NowSync ignores either one. The next check removes it without a message.

While a push or switch still runs, or while a write result is not known yet, a refreshed popup, **↻ Sets**, or a second popup says so and offers no switch, Undo or Go back. Refresh to check.

Some cases are not covered:

- Another tab, another browser or ServiceNow's own picker can still switch between the last check and the write.
- An instance can finish a write after more than 120 seconds.
- Reloading the extension or closing the browser clears session storage, and the marker with it.

Use **Undo** after success or **Go back** after a partial switch. Both work after you reopen the popup in the same browser session. They stop if the current set or scope has changed. If the previous set was closed, deleted or moved, the click is refused and Undo goes away. If NowSync cannot save the way back, it does not offer **Undo** or **Go back**, and it forgets the older one. While a result is not known yet, the popup shows the last read set but no Undo, no Go back and no working switch button. **Reload active tab** asks for a second click on new forms, with unsaved changes or when the popup cannot tell. After a late reply or a stopped worker, NowSync only reads. It never repeats a write.

Disconnect removes pins, recent sets, Undo and any unverified-switch record for that instance. A check that is still running then brings none of them back, even if you connect again. It also stops a running switch before its next write, and a push that has not sent its write yet. The marker of a write without a definite answer stays, because that write can still arrive. It counts until its 120 seconds are over, also after you connect again. After that, a check of a switch marker can refuse a push or switch for up to 5 seconds more. The marker of a switch can still explain the current set for 10 minutes after the write. So a new check after you connect again can offer **Undo** or **Go back** and add the recent set again.

## What it reads

Same-origin GETs to `/api/now/table` unless noted, with `sysparm_display_value=false` (unless noted) and `sysparm_exclude_reference_link=true`. Lists use `sysparm_limit` 2 unless noted.

- Who is signed in: `sys_user` where `sys_id=javascript:gs.getUserID()`, fields `sys_id,name,user_name`. Exactly one row is accepted.
- Current update set and scope: `sys_user_preference` where `user={id}^nameINsys_update_set,apps.current_app` (limit 10, fields `user,name,value`). If a row belongs to another user or has another name, or does not show either, none of them is used. Then the set is asked for once more alone, as before a push, and `apps.current_app` is not used. Then `sys_update_set/{id}` (`sys_id,name,state,is_default,application`). The set's `application` gives the scope. If the set does not show it, the scope stays unknown and the service holds a push. Only without a readable set does NowSync use `apps.current_app`. In that case a saved set preference alone means Global. An empty answer leaves both unknown. For a non-global scope it reads `sys_scope/{id}` (`sys_id,name`).
- Production hint: `sys_properties` where `name=glide.installation.production`, field `value`. A personal developer instance (`dev` and at least five digits on `service-now.com`) is never treated as production, because it ships with this property set to `true`. For every other host `true` or `false` wins. If the read fails, for example with a timeout or a server error, the host is treated as production until a later read succeeds. If the user may not read the property or it is not there, a host that looks like a developer, test or UAT instance is not treated as production, and any other host is.
- The saved script: `/{table}/{sys_id}` with `sys_id`, `name`, the requested field, and `sys_scope,sys_scope.scope,sys_mod_count,sys_updated_on,sys_updated_by`. The user is read again afterwards; a different user is refused.
- Immediately before a push, the current update set: `sys_user_preference` where `user={id}^name=sys_update_set` (limit 10, fields `user,name,value`). Each row must belong to this user. One value is required, and it must be the reviewed set. Anything else sends nothing.
- A push, only after the service has reviewed it: one `PATCH /{table}/{sys_id}` whose body is that field and nothing else. It is not repeated, even if the page goes away after the request. Immediately before it, and after the marker is stored, these are read again in this order: the user, the update set (`sys_update_set/{id}`, same fields as above), the record, and the current update set as in the line above together with the user once more. If the user differs between the two reads, nothing is sent. If the revision, user, scope or update set no longer matches, nothing is sent. The same is true if the set is not in progress, belongs to another application than the reviewed scope, is a default one, or does not show one of these. For `sp_widget`, `sys_ui_action`, `sys_script_client` and `catalog_script_client`, `sys_class_name` must match the reviewed table. This prevents a header or footer from being pushed as a widget. A failure after the request is unknown.
- For `nowsync pull`, the scope: `sys_scope` where `scope={name}`, fields `sys_id,scope` (not for `global`). Then the number of records per table: `/api/now/stats/sys_metadata` where `sys_scope={id}`, grouped by `sys_class_name`.
- For `nowsync pull`, the record names of a supported table: `/{table}` where `sys_scope={id}^sys_class_name={table}`, ordered by `sys_id`, fields `sys_id,name,sys_class_name,sys_scope`, in pages of up to 1000. Each script is then read like a single one. The user is read before and after, as for a script.
- For `nowsync report`, the size of the current update set: `/api/now/stats/sys_update_xml` where `update_set={id}`. Then its entries: `sys_update_xml` where `update_set={id}`, ordered by `sys_id`, fields `sys_id,name,target_name,update_set`, in pages of up to 1000. The payload is not requested. If the list changes meanwhile, it is read once more. The user is read before and after.
- For a review of an update set (`nowsync review` and the editors), the set: `sys_update_set/{id}`, fields `sys_id,name,state,is_default,application,application.name`. Then the size, as for `nowsync report`, and its entries: `sys_update_xml` where `update_set={id}`, ordered by `sys_id`, fields `sys_id,name,type,target_name,action,application,application.name,replace_on_upgrade,update_set,sys_updated_by,sys_updated_on`, in pages of up to 1000. If the list changes meanwhile, it is read once more. If the instance shows no current update set, one such page with an ID of zeros tells whether the account may read update sets at all. It counts as refused if either table is refused.
- For the possible overlaps of a review: the count and the entries of `sys_update_xml` where `nameIN{names}^update_set!={id}^update_set.state=in progress`, at most 50 names and 200 entries per request. The fields are the same, with `update_set.name,update_set.state,update_set.application,update_set.application.name`. Names with other characters than letters, digits, `_`, `.` and `-` are not sent. The payload is not requested, and each row must match the question. The user is read before and after. This operation is optional: an older service or extension only turns the review off.
- After a push, the update-set entries of that record: `sys_update_xml` where `update_set` is the reviewed set and `name` is `{table}_{sys_id}`, fields `sys_id,update_set,sys_mod_count,sys_updated_on,sys_updated_by`, limit 20.
- For a script search from the popup, command palette, editor or CLI, per supported table: `/{table}` where `sys_class_name={table}^nameLIKE{text}`, ordered by `name`, fields `sys_id,name,sys_class_name,sys_scope,sys_scope.scope`, limit 51, two tables at a time. The user is read before and after. Only editor and CLI searches need Connect. Their results pass through the local service and are not saved or logged. The palette sends this only after you choose the search row. Opening a list or a form from the palette is an ordinary page load. Unfinished tables are marked not searched. A larger X-Total-Count on an uncut page indicates hidden matches.
- For **Field names and values** in the popup: one `/{table}/{sys_id}` with `sysparm_display_value=all` and no field list, so the instance returns every field that the account may read. The user is read before and after.
- For Fields on the form: one `/{table}/{sys_id}` with `sysparm_display_value=all` and `sysparm_exclude_reference_link=false` (so reference links can name the target table on the same origin), and no field list. The user is read before and after. Never reads `sys_dictionary`.
- The switcher reads `GET /api/now/ui/concoursepicker/application` once when the popup opens. It reads `GET /api/now/ui/concoursepicker/current` for the current scope and set, including during recovery. Opening the popup and **↻ Sets** also read who is signed in, the current update set and scope, and the production hint, as listed above. The popup shows that set if the picker does not answer.
- The list uses `GET /api/now/table/sys_update_set` with `state=in progress`, ordered by name. Fields: `sys_id,name,application,application.name,application.scope,is_default,state,parent,parent.name,sys_updated_on`. First it asks for `application={current scope ID}` (limit 201). If there is room it asks for `application!={current scope ID}` up to the remaining limit. Row 201 signals more results. Server searches add `nameLIKE`, `application.nameLIKE` or `application.scopeLIKE` to each query. Clearing a server search repeats the unfiltered reads.
- One extra list GET checks the current, pinned and recent sets missing from the page. It uses the same fields and `sys_idIN{IDs}` with the number of distinct IDs as the limit. It does not filter by state. A missing row does not remove a pin. A reported closed state does.
- A switch, including **Undo** or **Go back**, reads `current` first. It checks the target again with `GET /api/now/table/sys_update_set/{id}` and the same fields.
- A scope change sends one `PUT /api/now/ui/concoursepicker/application` (`{"app_id":...}`). The reply must name that scope. A fresh `GET /api/now/ui/concoursepicker/current` must confirm it. If necessary, one `PUT /api/now/ui/concoursepicker/updateset` selects the set (`{"name":"<name> [<scope>]","sysId":...}`). A final `GET /api/now/ui/concoursepicker/current` verifies both choices. The worker then reads the session again for registration.

The toolbar preview of a Script Include is a separate GET of `sys_script_include/{sys_id}` with `sys_id,name,script,sys_scope,sys_scope.name,sys_mod_count,sys_updated_on,sys_updated_by,active`.

A field omitted from the reply is hidden. HTTP 403 is denied, 404 is missing. A login page or 401 means the session has ended.
