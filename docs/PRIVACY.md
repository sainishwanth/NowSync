# NowSync privacy policy

This describes NowSync 0.3.0: the browser extension, the `nowsync` program on your computer, and the Neovim, VS Code and Emacs clients. It is a pre-release. The builds are unsigned. There is no automatic update and no store listing.

NowSync is an independent tool. It is not affiliated with ServiceNow.

NowSync does not send telemetry. It does not contact the author of NowSync or an analytics host. A request leaves your computer only for the origin of a page you already have open, and only to that origin. Opening the toolbar can request a saved Script Include before you click Connect. After you connect, the extension can also read that origin when you are not using the toolbar. This policy states what the program does today.

There is no contact address for privacy questions yet.

## What NowSync reads

It reads through a browser tab that is already open. It does not open a tab to call the API. The only tabs it opens are the table list and the form of a script you found, both described below, and only when you choose them. Opening the toolbar reads the active tab. After you connect an origin, a later read can use any open tab on that origin, not only the tab you clicked. That list of open tabs is not your browser history.

For reads, the service can try another connected browser for the same account and origin if the newest session is unavailable or signed out. It does not switch browsers on a timeout or instance error, or retry a push through another browser.

Some reads happen when you are not using the toolbar. While an origin stays connected, an alarm named `reconnect` runs once a minute. If that origin is not registered with the local program, the alarm reads who is signed in, the current update set and scope, and the production property, on a tab that is already open, and then tries the local program again. Browser startup, a dropped native host, and a finished load of a tab on that origin do that same read, and only when the origin is not registered. Registration is kept in memory, so it is lost when the extension starts again. The alarm does not open a tab. It is removed when no origin is connected.

From the page, without an API call, it reads whether the page is a ServiceNow form, the table name, the sys_id, and whether the form has unsaved edits. The session token (`g_ck`) is used inside that page as the `X-UserToken` header. The extension does not receive the token, does not store it, and does not read cookies. The browser attaches the existing session cookie because the request is same-origin.

From the instance, same-origin JSON only:

- Who is signed in: one `sys_user` row, fields `sys_id`, `name`, and `user_name`. The name kept for display is `name`, or `user_name` if `name` is missing.
- The current update set and application scope, from `sys_user_preference` (`user`, `name`, `value` of your own two preferences), then `sys_update_set` (`sys_id`, `name`, `state`, `is_default`, `application`) and `sys_scope` (`sys_id`, `name`). The set's application takes priority over the scope preference. `global` needs no second read.
- The property `glide.installation.production`, field `value` only, as a hint. A personal developer instance whose host is `dev` plus at least five digits on `service-now.com` is not treated as production.
- One supported field of one saved record: `sys_id`, `name`, that field, `sys_scope`, `sys_scope.scope`, `sys_mod_count`, `sys_updated_on`, and `sys_updated_by`. The [field tables](USER_GUIDE.md#what-it-does) list the fields that can be read and which of them can also be pushed. Any other table or field is refused.
- For a pull of one scope: the scope row, a count of records by table, then record names (`sys_id`, `name`, class, scope) and each supported field as above. The user is read again before and after.
- For a report of the current update set: a count of `sys_update_xml` rows, then each entry's `sys_id`, `name`, `target_name`, and `update_set`. The payload, which holds the record body, is not requested.
- For a review of an update set: the set (`sys_id`, `name`, `state`, `is_default`, `application` and its name) and a count of its entries. Then for each entry `sys_id`, `name`, `type`, `target_name`, `action`, `application` and its name, `replace_on_upgrade`, `update_set`, `sys_updated_by`, and `sys_updated_on`. To find possible overlaps it sends the names of up to 1000 entries back to the same instance and reads the same fields of entries with these names in other update sets in progress, with the name, state and application of those sets. So you can see the user names of other people who changed the same thing. The payload, which holds the record body, is not requested. If no current update set is shown, it asks once for an update set that does not exist and its entries, to learn whether your account may read update sets at all. The review writes nothing to the instance. NowSync does not store it: it is on your screen, and in the memory of your editor while its page is open. Opening an entry from it writes that one field to a file, as every open does.
- Immediately before a push: who is signed in (twice, before and with the last of these reads), the record's revision and scope, and the current update set, again. For widgets, UI actions, client scripts and catalog client scripts, the extension also checks the record's class (`sys_class_name`). The extension rechecks the reviewed set’s name, state, application and `is_default` flag. A default set, a set named `Default`, a set that is not in progress or belongs to another application, or a value that cannot be verified stops the update.
- After a push: update-set entries for that record (`sys_id`, `update_set`, `sys_mod_count`, `sys_updated_on`, `sys_updated_by`), at most 20. Not the payload.

Opening the toolbar looks for a saved Script Include. It sends that request only when the active tab's address is `https://` plus a label plus `.service-now.com`. The request does not need Connect, and it does not need the local service. The preview is one GET of `sys_script_include` for `sys_id`, `name`, `script`, scope, revision, `sys_updated_on`, `sys_updated_by`, and `active`. The text is shown in the popup. It is not written to extension storage.

On a saved record of any table, Copy sys_id, Copy link, and Copy encoded query read the table and sys_id from the page and put text on the clipboard. They send no API request. **Open list of** followed by the table name asks the browser to open `{origin}/{table}_list.do`. That is an ordinary page load.

Find a script sends your text to the instance only when you press Enter or choose Find. It checks who is signed in before and after the search. It sends up to one request per supported table per search attempt, two at a time. Each request asks for `sys_id`, `name`, class and scope for up to 51 matches. On an uncut page the extension compares the row count with `X-Total-Count` when available. Only the affected table names, not the counts, are reported for hidden matches. No script text is requested. Choosing a result opens its form in a new tab, an ordinary page load.

After Connect, an editor or `nowsync find` can request the same search. The search text goes through the local program and the extension to the chosen instance. Record IDs, names, types, scopes and table status return through the same route. NowSync does not save or log those searches or results. Your shell or editor may keep command history. Opening a result separately saves a workspace file as usual.

**Field names and values** in the popup sends a request only when you click it. It is one GET of the open record, of any table, and it returns every field that your account may read, with stored and display values. That can include business and personal data. For both, the signed-in user is read before and after. Neither needs Connect or the local service.

The results and values of these popup actions stay in the popup. They are not sent to the background worker or the local program, and not written to storage or a log. They are gone when you refresh or close the popup. Values are also cleared within about a second when the page shows another record or loads again. A value you copy is on the clipboard.

On a connected instance, **Fields on the form** registers a content script for connected origins only and removes it on Disconnect. When you double-click a classic form, press Alt+Shift+F, or click **Show fields on form** in the popup, it reads the signed-in user, makes one GET of the open record, and reads the user again. **Refresh** in the panel does the same. A new record is not read. The GET of the record has `sysparm_display_value=all` and `sysparm_exclude_reference_link=false` (so same-origin reference links can name the target table). Nothing is read while the page of the form is still loading. The names of the password fields on the form go to the worker, not their contents. The worker also looks for them in the form itself, before and after the read, and drops their values from the reply. It also drops values for names containing `password`, `passwd` or `secret`, or ending in `_token`. It checks the document and record again before replying to that frame. It keeps nothing. Disconnecting, losing site access or reloading the extension removes the panel. Values never go to the local program, storage, logs, or error text.

The panel is part of the page that you have open. Scripts of that page cannot read its content directly, but they can see the keys you type in the filter and the text you select in the panel. The panel's width is kept in memory until the page loads again. A value you copy is on the clipboard.

The command palette is a second content script on those same connected origins, and only in the top page. Disconnect, lost site access and an extension reload remove it. What you type goes to the background worker, which builds the list. It sends no request to the instance until you choose a row. Choosing **Search scripts** runs the same reads as Find a script. Here the results pass through the worker, because the palette is part of the page. **Show fields** and **Open in editor** read the record as their buttons do. The other rows open an ordinary page of the instance, or copy to the clipboard without a request. The palette does not show stored field values. Scripts of the page cannot read the box. NowSync keeps the keys from the page's shortcuts, but do not rely on that as protection: scripts of the page can still notice what you type in it. What you type and the results are not stored or logged.

On a connected instance, the **Update set switcher** reads the current selection, the available applications and in-progress rows of `sys_update_set`. A click checks the target again. It can send one application PUT and one update set PUT. It reads the current selection after each change. Entering a scope can create a Default set there.

When you type in the search box, the switcher sends that text to this instance. It also sends the IDs of current, pinned and recent sets missing from the page in one request. It removes saved entries only when the instance reports that they are no longer in progress. A pinned set that the instance does not find stays until you unpin it. Session storage keeps the previous and resulting set (ID, name, scope ID and scope name) and whether the switch succeeded. This lets you undo a change after closing the popup. Disconnect clears this Undo, the pins and the recent sets for that origin.

Before each PUT, and before the last checks and the PATCH of a push, session storage records a marker: the origin, the kind of write and the time. For a switch it also holds the target set and scope IDs, and the previous set and scope (IDs and names). A definite answer below 500 removes it, even if the reply body is over the size limit. So does a check that stops a push. A 5xx answer of any size, a timeout, or a lost tab keeps it. While it counts, it stops new pushes and switches on that origin for 120 seconds, or until a read shows the target of the switch. After the wait, a check of a switch marker can stop them for up to 5 seconds more, while it reads the current set. The next check after the wait removes the marker of a push. The marker of a switch can explain the current set for 10 minutes after the write, so that you can still go back. A read that shows the current set after the wait removes it. A push in that time keeps it. After 10 minutes NowSync ignores it and removes it at the next check. If a switch's writes got definite answers but the check afterwards failed, session storage keeps the same target and previous pair in a separate record. It blocks nothing. The next verified read, the first write of a new switch or Disconnect removes it. After 10 minutes NowSync ignores it and removes it at the next check. Until that check, or the end of the browser session, it stays in session storage. Opening the popup only reads the current selection. It never repeats the write. Disconnect does not remove the blocking marker, because the write can still arrive. It keeps its time limits if you connect again. So a new check after that can save the previous and resulting set again and offer **Undo** or **Go back**. It can also save the recent set again. Both records also go when the browser session ends or the extension reloads.

Example origin used in this document: `https://acmedev.service-now.com`.

## Where it is stored

All of this stays on your computer, in your user account. The files are not encrypted. On Linux and macOS the queue directory must be mode 0700 and the queue files mode 0600, or NowSync refuses to open them. New workspace files are created mode 0600; a file that already exists keeps its mode. Workspace folders are created mode 0700.

If `NOWSYNC_ROOT` is set to an absolute folder, the queue, settings, workspace, program copy, and browser-registration files for a trial all live under that folder. Otherwise:

| What | Linux | macOS | Windows |
|---|---|---|---|
| Scripts you open | `~/NowSync`, or the folder in settings | same | `%USERPROFILE%\NowSync`, or the folder in settings |
| Settings | `~/.config/nowsync/config.json`, or under `XDG_CONFIG_HOME` | `~/Library/Application Support/NowSync/config.json` | `%AppData%\NowSync\config.json` |
| Queue | `~/.local/state/nowsync/queue.db`, or under `XDG_STATE_HOME` | `~/Library/Application Support/NowSync/queue.db` | `%LocalAppData%\NowSync\queue.db` |
| Program copy after `nowsync install` | `~/.local/share/nowsync`, or under `XDG_DATA_HOME` | `~/Library/Application Support/NowSync/program` | `%LocalAppData%\Programs\NowSync` |

The queue is a SQLite file, `queue.db`, plus `queue.db-wal` and `queue.db-shm` while it is open, and sometimes `queue.db-journal`. A lock file `queue.db.lock` sits beside it. The socket directory also holds `nowsync.owner`, which stores the process id and the queue path, not script text.

On Linux the local socket is `nowsync.sock` in `/run/user/<your uid>` when that directory is yours and mode 0700, otherwise in `/tmp/nowsync-<uid>`. On macOS the socket is in the same Application Support folder as the queue. On Windows the service listens on a named pipe for your account only. The pipe is created so that remote clients are rejected.

The queue holds:

- Each opened field: instance origin, table, sys_id, field name, record name, file path, your user sys_id, the revision, and the field text (the base, and the last other text that a refresh, comparison, review or push read from the instance). Scope is not its own column. It is one folder in that file path.
- Each job: which client opened it, an operation id, instance origin, table, sys_id, field name, your user sys_id, scope id, update-set id, a connection generation, the revision, and the field text. The job row also has a domain column. The browser connection leaves it empty. A push job also stores the previous field text. It stores a JSON record with the file path, record name, your user sys_id and display name, scope, update set, whether the instance was treated as production, and when you marked it as not production if the push relied on that. It can also hold the dispatch time and the revision confirmed by the instance. It stores a map from update-set entry id to revision. That map is not the script.
- History rows: field text, where it came from (`local`, `server`, or `replaced`), revision, and time.
- Open requests: editor name, a production flag, and an expiry. No field text.
- A short outbox of job state changes. No field text. It keeps the last 1024 events.

Settings (`config.json`) hold the editor command, the workspace path, and whether push is enabled for an origin such as `https://acmedev.service-now.com`. They do not hold field text. The file can also contain a `defaultSet` flag; it no longer permits a push to a default set. `nowsync push enable` writes only the enabled flag. `nowsync push not-production` stores the origin and the time at which you marked it, until you remove the mark. An empty `config.json.lock` beside the file lets commands take turns. The mark stays on your computer and is not sent to the instance or the browser extension.

The extension stores, in Chrome's local extension storage, the list of origins you clicked Connect for, the editor you chose in the popup (`editor`), whether double-click to show form fields is on (`doubleClickFields`), and per connected origin your pinned update sets and last 5 switched update sets (`updateSets`, storing only `sys_id`, `name`, and `scope`). In session storage, for the current browser session, it stores the origin you are about to grant, and for each connected origin the tab id, the record sys_id, and the last open result (file path, revisions, and status). It also stores the last switch for **Undo**, the record of a switch whose final check failed (ignored after 10 minutes and removed at the next check), and the marker of a write without a definite answer, all described above. It does not store field text there. Disconnect removes all of this for that origin, except the blocking marker. Session storage ends when the browser session ends.

Native-messaging registration stores the path of the `nowsync` program and the extension id (`com.nowsync.host`). It does not store field text. `nowsync doctor --trace FILE` writes a new local file of counts only: versions, and how many jobs and problems of each kind. It does not write paths, origins, names, tokens, or script text, and it does not upload the file. It will not replace a file that already exists.

NowSync does not keep its own log of script text. `nowsync diff`, a push review, and a conflict diff can show that text on your screen. A push review and a conflict diff always show characters that could hide or reorder text as codes such as `<U+001B>`, including when the output is redirected. `nowsync diff` does that on a terminal. Redirected, or as JSON, it keeps the original bytes. `nowsync history`, when you show one saved text, does the same: codes on a terminal, original bytes when redirected. The text stored in the queue, and the text sent to the instance, are not rewritten. The popup preview shows the script as the page returned it.

## How long it is kept

- Workspace files stay until you delete them. Refresh does not overwrite a file that has local edits.
- History keeps the newest 50 texts for each field. That cap is applied when a history row is saved. A row older than 90 days is removed then, and again when the service starts.
- At startup, the service removes verified, saved and discarded jobs last updated more than 30 days ago. It keeps the highest job id to prevent reuse, but clears both texts if that row qualifies for cleanup. No other state expires by age. The 64 MiB queue limit counts the proposed and previous texts of all jobs except verified, saved and discarded ones. Held, conflict, rejected and abandoned jobs count until discarded. Unknown jobs keep their text while unresolved. Field copies in the queue are separate from job cleanup.
- The extension's origin list stays until you disconnect or remove the extension. The per-tab open result stays for the browser session, or until you disconnect that origin.
- `nowsync uninstall` removes the program and the browser registrations that start it. It does not delete the workspace, the queue, history, or settings, and it prints where they are.

## What backups contain

Before a newer program upgrades the queue, NowSync copies the whole database to `queue.db.backup-<digits>` in the same folder. The copy includes committed pages, so it contains field text, history, job rows, paths, and the user sys_id and display name stored with a push.

This build upgrades the queue to schema version 7. Programs that only understand earlier schemas cannot open it. `nowsync install --rollback` swaps programs, not databases.

The service keeps the two newest of those files, and only after the live queue passes its integrity checks. If the queue is damaged, every backup is kept. A backup is not made on ordinary writes. On Linux and macOS the backup is mode 0600. On Windows its access list allows your user account only. The queue files themselves are not given that Windows access list.

While the queue is opening, a crash can leave a temporary copy in a folder whose name starts with `.inspect-`, or a file whose name contains `.partial-`. The partial file is removed the next time the queue opens. The inspect folder is removed when the service starts. Until then it can hold field text.

## How to delete it

1. Run `nowsync stop` so the service is not using the files.
2. Run `nowsync uninstall` if you also want the program and the browser registrations removed. Your scripts and queue stay. The command prints their paths. `--force` skips the check for a push still in progress. It still does not delete the queue.
3. Delete the workspace folder and any files you exported separately.
4. Delete `queue.db`, `queue.db-wal`, `queue.db-shm`, `queue.db-journal`, `queue.db.lock`, every `queue.db.backup-*` file, and any folder beside the queue whose name starts with `.inspect-`.
5. Delete `config.json`.
6. In the popup, open **Settings** and choose Disconnect for each instance. That drops the origin from extension storage and removes that site permission. Remove the extension to clear the rest.
7. If you used a copy button in the popup or in the fields panel, the clipboard still has that text until you copy something else. Your editor can also keep its own undo or backup of a file. NowSync does not remove those.

`nowsync job export <id> <FILE>` saves the proposed text to a new file in any state that still holds it. Export does not remove it. `nowsync job cancel <id>` discards an unsent edit only if the workspace file still has exactly that text. Otherwise it keeps the job held; expiring history does not count as a safe copy.

For an unknown push, `nowsync job reconcile <id>` checks the instance without resending. `nowsync job abandon <id>` gives up that check after confirmation. It unblocks the record but keeps the job text. It cannot undo or prevent a late update.

`nowsync job discard <id>` clears the proposed text of a held, conflict, rejected or abandoned job. Add `--export FILE` to save it first. The previous text remains until startup cleanup. Discard does not clear the field copies, history, exports or backups.

The live queue is opened with SQLite secure delete on. When a value is removed, SQLite overwrites that removed content. The write-ahead log is then cut, so the removed snapshot is not left in `queue.db` or `queue.db-wal`. If another program is reading the queue, that last step waits until the next write. This does not remove text that is still a row: the previous field text, history, and an unknown job. It does not change upgrade backups. Those backups are made with `VACUUM INTO`, which copies the database. It is not a wipe of `queue.db`. Until the queue is marked, startup rebuilds it with `VACUUM`, which drops text an earlier version left in free space. The rebuild does not touch the backups. Deleting the database file, or discarding a job, does not scrub the disk. The workspace, the clipboard, and your editor's own undo are separate copies.

## What is sent, and to whom

The only network requests in the program are made by a page you have open, to that page's own origin. The Script Include preview runs only when that origin is `https://` plus a label plus `.service-now.com`, and it does not need Connect. An origin you connect can be any `https` origin with no `*` in it. The toolbar offers Connect for a host ending in `.service-now.com`, and for any other `https` page that defines `g_ck`. For example, a granted instance can be `https://acmedev.service-now.com`.

Those requests are:

- GET `/api/now/table/...` for the reads listed above, with `sysparm_exclude_reference_link=true` (or `false` for Fields on the form), and `sysparm_display_value=false`, or `all` for **Field names and values** and Fields on the form.
- GET `/api/now/ui/concoursepicker/application` and `/api/now/ui/concoursepicker/current`. A switch sends at most one PUT `/api/now/ui/concoursepicker/application` and one PUT `/api/now/ui/concoursepicker/updateset`.
- GET `/api/now/stats/sys_metadata` and GET `/api/now/stats/sys_update_xml` for a pull, a report or a review.
- One PATCH `/api/now/table/{table}/{sys_id}` when you push, after you review it. The body is that one field and nothing else. It never runs a fix script. It is not sent again, including if the page closes after the request. If that answer is lost, or the service stops during the send, the outcome is unknown until checked. For 120 seconds after the send, an unchanged record does not prove that the update failed. The field is still not sent again. Push stays off until you run `nowsync push enable` for a host of the form `https://name.service-now.com`. An instance treated as production is not pushed, unless you marked it with `nowsync push not-production`.

No request is sent to the NowSync author, to an analytics host, or to any other site. The local service, the command line, Neovim, VS Code, and Emacs do not open a network connection. They talk to a Unix socket, a Windows named pipe, or the `nowsync` process on this computer. Native messaging (`com.nowsync.host`) stays on this computer.

The extension does not run in incognito (`not_allowed` in the manifest).
