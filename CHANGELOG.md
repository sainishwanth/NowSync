# Changelog

## Unreleased

- A push is no longer refused as a conflict when only another field of the record changed. After you push the script of a widget, you can push its CSS without another step. The review says it in one line, for example: "The record changed: revision 7, now 9. This field on the instance matches your base exactly." It also names the last change if the instance tells it. VS Code repeats a short form in the title, which typing does not filter.
- If the text of the field on the instance differs in any way from the text that your file is based on, it is a conflict as before. That is also so for an older revision and after a push of this field that you gave up without a result. A change between the review and the update still stops the push.
- A changed text that NowSync has seen is not forgotten when a later read returns an older revision, or the old text at the same one. It does not matter whether a refresh, a comparison, a review, a push or `nowsync conflict` saw it, and a restart does not matter either. Review, refresh, compare and resolve then refuse with `stale_base`. A comparison reads once more first. It ends when you decide, or when a newer revision has the text again that your file is based on.
- If the answer to a push was lost, a change of another field or another text no longer counts as its result. The job stays unknown until 120 seconds after the send, and becomes a conflict only then. Its text can still arrive after that. So NowSync does not replace the file without a question until it has read that text or you have decided.
- If a push has certainly arrived while you went on editing, and the instance then gets the old text back, the next push is no longer refused as a conflict.
- If an editor held unsaved text during a refresh, looking up the file no longer takes over the new text of the instance. If you put that text into the file yourself, refresh the file once.
- After you give up a push (`nowsync job abandon`), no refresh ends the doubt whether its text still arrives, except when it finds that text. A push of that file is refused until you decide with `nowsync conflict <file> --keep local` or `--keep remote`. While the earlier push is still unknown, the review now already says `unresolved_push`.
- The queue is upgraded to schema version 7. Older programs cannot open it. A backup is made first, as with every upgrade.
- Refresh and compare keep your edit and take the new revision when the text of the field is unchanged.
- Update the program and the editor packages together. An older editor package still gets the conflict, because it cannot show the new line. Refresh or compare the file there once and push again. The browser extension needs no update for this.
- Fix scripts (`sys_script_fix.script`) can be pushed after a review, like the other writable fields. A push saves the text and does not run the script. Update the program and the browser extension together. The live check on a developer instance is still open.
- An older browser extension that cannot push a field yet now gives "not sent, update the extension" instead of an unknown result.
- `nowsync open` names Emacs too when no default editor is set.
- NowSync often treats a clone of production as production too and refuses to push to it. If you know that it is a development or test instance, `nowsync push not-production <origin>` marks that one instance on your computer. It asks for the full host name. `nowsync push enable` is still a separate step. Every review and `nowsync doctor` show the mark and its date. `--remove` takes it back.
- `nowsync push enable` refuses an instance that NowSync treats as production, if a connected browser can tell and you have not marked it. Every push is checked again.
- An instance counts as production when any connected browser says so. A push is held if that decision or the mark is not the same as in its review. The settings are read once more right before the update goes to the browser.
- Commands that change the settings at the same time no longer undo each other.
- A review also ends when the clock is set back to before the review.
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
- Nineteen more fields can be opened, refreshed, compared and pulled: widget client scripts and link functions, UI actions, UI pages, UI macros, catalog client scripts, scheduled scripts, fix scripts, script actions, scripted REST resources, Angular providers, Service Portal style sheets, and headers and footers. Only fix scripts can be pushed yet.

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
