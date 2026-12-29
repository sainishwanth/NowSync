# Changelog

## Unreleased

- Popup, fields panel, column names and command palette have a new, light look. They use it also when the system is dark.
- The first page of the popup adapts to the page in the tab. A script leads with **Open in** your editor, another record with **Show fields on form**, a list with the script search, and an instance that is not connected with **Connect**. The arrow beside **Open** chooses the editor. It does not open the file. The keyboard starts on the first action of a record, and in the search on other pages.
- The current update set is one row with its warnings. Click it to find, pin and switch sets. On pages without a record you can switch to two recent sets directly.
- **Disconnect**, the double-click option and, on pages without a script, the choice of the editor are under **Settings** at the end of the popup. The saved source and the field values open in their rows. The rows show the shortcuts that your browser really uses.
- If the local program is missing, too old or does not answer, the popup says so in place of **Open** and offers the install command or **Refresh**.

## 0.3.0

- A push is no longer refused as a conflict when only another field of the record changed. After you push the script of a widget, you can push its CSS without another step. The review says it in one line, for example: "The record changed: revision 7, now 9. This field on the instance matches your base exactly." It also names the last change if the instance tells it. VS Code repeats a short form in the title, which typing does not filter.
- If the text of the field on the instance differs in any way from the text that your file is based on, it is a conflict as before. That is also so for an older revision and after a push of this field that you gave up without a result. A change between the review and the update still stops the push.
- A changed text that NowSync has seen is not forgotten when a later read returns an older revision, or the old text at the same one. It does not matter whether a refresh, a comparison, a review, a push or `nowsync conflict` saw it, and a restart does not matter either. Review, refresh, compare and resolve then refuse with `stale_base`. A comparison reads once more first. It ends when you decide, or when a newer revision has the text again that your file is based on.
- If the answer to a push was lost, a change of another field or another text no longer counts as its result. The job stays unknown until 120 seconds after the send, and becomes a conflict only then. Its text can still arrive after that. So NowSync does not replace the file without a question until it has read that text or you have decided.
- If a push has certainly arrived while you went on editing, and the instance then gets the old text back, the next push is no longer refused as a conflict.
- If an editor held unsaved text during a refresh, looking up the file no longer takes over the new text of the instance. If you put that text into the file yourself, refresh the file once.
- After you give up a push (`nowsync job abandon`), no refresh ends the doubt whether its text still arrives, except when it finds that text. A push of that file is refused until you decide with `nowsync conflict <file> --keep local` or `--keep remote`. While the earlier push is still unknown, the review now already says `unresolved_push`.
- The queue is upgraded to schema version 7. Older programs cannot open it. A backup is made first, as with every upgrade. If an earlier push of a file is still in doubt and the queue no longer shows which one was sent last, you decide with `nowsync conflict`.
- Refresh and compare keep your edit and take the new revision when the text of the field is unchanged.
- Update the program and the editor packages together. An older editor package still gets the conflict, because it cannot show the new line. Refresh or compare the file there once and push again. The browser extension needs no update for this.
- Find scripts by name with **NowSync: Find script…** in VS Code, `:NowSyncLocal find [text]` in Neovim or `nowsync find <origin> <text> [--json]`. Searches report denied, missing and unfinished tables, hidden matches and incomplete results. Neovim shows the host while searching; `:NowSyncLocal find-cancel` ignores a pending answer. Both editors keep local edits and name unreadable fields when opening all fields. Find needs an updated browser extension and service. An older version leaves other commands working. Emacs has no Find command yet. Checked live on a personal developer instance on 2026-12-29 from the command line and Neovim; VS Code was checked with a simulated instance.
- VS Code and Neovim show the last reported scope and update set, their age and warnings for Default, closed sets and production. Older services still work without these details. Push checks are unchanged.
- Open a record or copy its link or sys_id in VS Code and Neovim. VS Code also recognises files opened from disk. The system default browser opens. It may use another profile.

- You can review and push widget client scripts, widget link functions, UI action scripts and catalog client scripts. Each push changes one field. Update the program and browser extension together. On 2026-12-29 one push of each field was checked live on a personal developer instance, as admin: the text matched and the chosen update set captured it.
- A push of a widget, UI action, client script or catalog client script stops if the record’s class is hidden or differs from the reviewed table. Nothing is sent, and the message gives the class as a possible reason.
- When NowSync's own last check stops a push (`update_rejected`), the command line and all three editors now say so, and that nothing was sent. Before, they said that the update was refused.
- When the instance did not confirm a push, they name the missing role `snc_required_script_writer_permission` (HTTP 403) as one possible cause. The advice stays when a later check finds the old text.

- The browser has a command palette on a connected instance. Press Alt+Shift+K, or **Command palette** in the popup. It runs the actions for the open record, opens plain lists, and searches scripts. A typed table name opens its list, filtered if you add a number or a sys_id. New records and direct record links are offered only for the supported script tables and the table of the open form, because a page with any other name could do something as soon as it opens. Typing sends no request to the instance.

- The palette stays open with its text when only the URL around the form changes, and closes when the form itself changes. If a dialog of the page keeps the keyboard, the palette closes and the NowSync button says why. It opens again at the first try after the page has replaced its content. Alt+Shift+F moves from the palette to the fields panel. The key that closes the palette does not reach the page. **Command palette** in the popup no longer closes an open palette. A busy page is called busy. Typing is quicker on very large pages.

- The fields panel reads nothing until the page of the form has loaded, so a password field that arrives late is not taken for a normal one. The background worker now finds the password fields itself and gives no values to a half-loaded form. A password field that the form adds later is hidden again.

- Right before a push the browser extension asks once more who is signed in, together with the current update set, and sends nothing if the user changed since its first check. Before, a new sign-in or an impersonation in another tab within these few requests could save the text as the new user. The 18 seconds for a push now also include the time to store its marker. So a computer that sleeps in that step can no longer send the update later than the marker counts.

- A push is held at the review, with the reason `set_scope_unknown`, when NowSync cannot read which application the current update set belongs to. Before, you could approve it, and it was then always refused with a text that blamed the instance. The popup then takes no scope from your preferences for such a set either. Every client explains the reason. An older `nowsync` command refuses the reply and also cannot list the jobs while one of them has this reason.

- `nowsync report` and the report in the editors compare the pages of a large update set like the review does. If entries are added or removed meanwhile, the list is read once more, and then refused. Before, a set with more than 1000 entries could miss one and still say that nothing is hidden.

- When no current update set can be seen, the message now also says that it may only have failed to read it just now, and to try again.

- Review an update set before you hand it over: `nowsync review <origin> [--set <sys_id>]`, `:NowSyncLocal review` in Neovim and **NowSync: Review update set** in VS Code. It lists every entry by type. First it names what to look at: deletions, a Default set, a set that is not in progress, entries of another application, hidden entries and entries that name no single record. It also shows possible overlaps, which are entries with the same name in other update sets in progress. In the editors you can open an entry that NowSync supports. The review only reads. It never requests the payload, stores nothing and does not say that a set is safe. It needs the new extension and the new program. With an older one of them only the review is off. Reading update sets usually needs an administrator role, and the review says so when the account may not read them. If the list changes while it is read, NowSync reads it once more and then refuses. If only the possible overlaps change meanwhile, it asks once more, and then says that this check is not complete. If the possible overlaps do not fit into the answer, it leaves some of them out and says so, never entries. Emacs does not have it yet. A live check on a personal developer instance passed on 2026-12-29, as an administrator and as a user who may not read update sets.

- The browser extension makes its last checks before a push later: after it has stored the note about the push, and right before the update. Before, another update set chosen in that short time was missed. It now also refuses if the set is no longer in progress, or does not belong to the scope that you reviewed. ServiceNow's own picker or another browser can still switch between the last check and the update. If the browser stops the extension during the checks, pushes and switches on that instance wait for up to 120 seconds, although nothing was sent.

- `nowsync report` and the report in the editors say when your account may not read the entries of the update set. Before, they could show an empty report, or count the entries as hidden. Neovim, VS Code and Emacs now speak of update sets there, not of a field.

- The browser extension uses the current update set and scope only when the instance shows that these preferences belong to the signed-in user. Before, an instance that ignored the user in the question could have shown the set of somebody else as the current one, also before a push. Then a push is now refused. If only the scope preference is odd, the extension reads the update set once more alone.

- `nowsync report` gives exit code 1, not 6, when the connection to the service is lost.

- Fix scripts (`sys_script_fix.script`) can be pushed after a review, like the other writable fields. A push saves the text and does not run the script. Update the program and the browser extension together. A live check on a personal developer instance passed on 2026-12-28: the push was refused for the Default set, then saved once and captured in the chosen set. The text was identical and the script was not run.
- An older browser extension that cannot push a field yet now gives "not sent, update the extension" instead of an unknown result.
- `nowsync open` names Emacs too when no default editor is set.
- NowSync often treats a clone of production as production too and refuses to push to it. If you know that it is a development or test instance, `nowsync push not-production <origin>` marks that one instance on your computer. It asks for the full host name. `nowsync push enable` is still a separate step. Every review of a push and `nowsync doctor` show the mark and its date. `--remove` takes it back.
- `nowsync push enable` refuses an instance that NowSync treats as production, if a connected browser can tell and you have not marked it. Every push is checked again.
- An instance counts as production when any connected browser says so. A push is held if that decision or the mark is not the same as in its review. The settings are read once more right before the update goes to the browser.
- Commands that change the settings at the same time no longer undo each other.
- The review of a push also ends when the clock is set back to before the review.
- Update the program and the editor packages together. An older editor package cannot use the mark. The mark does not need a newer browser extension.
- To go back to 0.2.1 or older, first remove every mark with `nowsync push not-production <origin> --remove`. Older programs refuse settings with a mark, so `nowsync install --rollback` stops before it changes anything and lists the marks.

- Fixed four review findings in the browser extension: oversized 5xx replies to a PUT or PATCH now keep the 120-second write marker (oversized replies below 500 stay definite); **↻ Sets** now checks with the worker for a running or unclear write and shows the held state; a switch whose writes got definite answers but whose final check failed now keeps a non-blocking session record so the next verified read can still offer **Undo** or **Go back** (the record is ignored after 10 minutes and removed at the next check); and **↻ Sets** after an invalid search keeps the search box editable.

- Fixed the last review findings in the update set switcher. Checking a switch whose final read failed no longer refuses a push or another switch. A late check no longer brings back Undo or recent sets after Disconnect. **↻ Sets** still shows the current set and the Default warning without access to the picker. The search box stays editable when only the search failed. If the worker cannot read the current set but the popup can, the popup asks once more, so **Undo** is not missing. A read with an oversized answer always reports that it is too large.

- The popup searches update sets on the instance. It checks Default, pins and recent sets beyond the first 200 rows. Undo survives closing the popup. It stops if the selection changed. For 10 minutes after a switch without an answer, the popup still offers the way back. It no longer offers an Undo that it could not save. It says when a push or switch is still running. Disconnect clears saved sets. It stops a switch before its next write, and a push before it is sent. Reload asks again if edits could be lost. If the picker is not allowed, the popup still shows the current set. The Default warning also works for a set whose name cannot be shown.

- Pushes and switches now exclude each other on the same instance. After a write without a definite answer, no push or switch starts there for 120 seconds. A refused push causes no wait, and a page that wakes up late sends nothing. The switcher checks the scope between writes. It never resumes an interrupted switch. The session scope now comes from the current update set, even when the application preference is stale. The popup hides switches into unavailable scopes and handles long set names.

- The fields panel checks the record and frame before and after reading. It hides password values, also of fields that appear while it reads, and marks unreadable fields. A password field that is not on the form is hidden only if its name contains `password`, `passwd` or `secret`, or ends in `_token`. The popup list uses only this name rule. **Changed** skips differences in display format and line endings. The panel closes when site access ends or the extension reloads.

- The fields panel is quicker and easier to use. Typing in its filter stays fast with hundreds of fields and long scripts. Long values are shortened, with **Show all**. You can change the width at the left edge, with the mouse or the keyboard. **Refresh** also marks labels that the form added later. A new record shows names only. Screen readers get distinct button names, the count, and loading and error messages. The privacy text now says that the page can see keys typed in the filter and text selected in the panel.

- Find a script searches all 16 supported tables. Catalog client scripts and headers or footers appear once, under their own type.
- Classic forms on a connected instance now show technical column names beside labels and a right-hand fields panel on double-click, Alt+Shift+F, or **Show fields** in the popup. It shows stored values, display values, unsaved form changes, same-origin reference links, and safe encoded query copies inside closed shadow roots, without reading `sys_dictionary`. A switch in the popup turns double-click off.
- The popup now has an update set switcher for connected instances. It shows the current scope and set, warns on default sets, lists in-progress sets across readable scopes with search, pins and last 5 recent sets, switches across scopes in order (application then set), verifies what is current afterwards, and offers **Undo**, **Go back**, and **Reload active tab**.
- Nineteen more fields can be opened, refreshed, compared and pulled: widget client scripts and link functions, UI actions, UI pages, UI macros, catalog client scripts, scheduled scripts, fix scripts, script actions, scripted REST resources, Angular providers, Service Portal style sheets, and headers and footers.

## 0.2.1

- NowSync works in Emacs 28.1 or newer: open, refresh, compare, push after a review, conflicts, history, queue, update set report, scope pull and a list of the workspace. The release has an Emacs package, and the Arch Linux package installs it.
- The popup keeps the chosen editor under Send scripts to: Neovim, VS Code, Emacs or only a file. Alt+Shift+O uses it too. Before, the choice was lost when the popup closed.
- NowSync has the MIT licence. Every package holds it.
- The privacy policy no longer has a placeholder for a contact.
- To go back to 0.2.0, first clear `default-editor` and `editor.emacs` if they name Emacs, because 0.2.0 refuses them.
- Update the program and the browser extension together. An older extension refuses replies that name Emacs.

## 0.2.0

- Release builds show the version and commit in `version`, `doctor` and the installation record.
- Unsigned packages cover Windows x64, Linux x64 and arm64, and macOS Intel and Apple silicon. The release includes checksums, a browser extension zip, the Neovim plugin, a VS Code package and the files for an Arch Linux package.
- Every system package also holds the user guide, the troubleshooting page, the privacy policy and `THIRD-PARTY-NOTICES.txt` with the licences of the code in the program. The Arch Linux package installs them too.
- On Windows, `nowsync install` no longer takes the program in the current folder for the one on PATH.
- Installation checks the target system before replacement and warns when switching to an older numbered version.
- Neovim has a file explorer and can pull a scope.
- The popup recognises records opened by a query link and has commands to copy a sys_id, link or query and to open the table list.
- The popup finds a script by part of its name in the five supported tables and opens its form. Not proven live yet.
- The popup shows the field names and stored values of the open record, with a filter and exact copies. Not proven live yet.
- A declined push no longer stays in the queue. Rejected texts can be exported, and only two queue backups are kept.
- `nowsync doctor --trace FILE` saves a report without names, texts or paths.
