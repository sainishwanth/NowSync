# Changelog

## Unreleased

- The browser has a command palette on a connected instance. Press Alt+Shift+K, or **Command palette** in the popup. It runs the actions for the open record, opens plain lists, and searches scripts. A typed table name opens its list, filtered if you add a number or a sys_id. New records and direct record links are offered only for the supported script tables and the table of the open form, because a page with any other name could do something as soon as it opens. Typing sends no request to the instance.

- The palette stays open with its text when only the URL around the form changes, and closes when the form itself changes. If a dialog of the page keeps the keyboard, the palette closes and the NowSync button says why. It opens again at the first try after the page has replaced its content. Alt+Shift+F moves from the palette to the fields panel. The key that closes the palette does not reach the page. **Command palette** in the popup no longer closes an open palette. A busy page is called busy. Typing is quicker on very large pages.

- The fields panel reads nothing until the page of the form has loaded, so a password field that arrives late is not taken for a normal one. The background worker now finds the password fields itself and gives no values to a half-loaded form. A password field that the form adds later is hidden again.

- Fixed four review findings in the browser extension: oversized 5xx replies to a PUT or PATCH now keep the 120-second write marker (oversized replies below 500 stay definite); **↻ Sets** now checks with the worker for a running or unclear write and shows the held state; a switch whose writes got definite answers but whose final check failed now keeps a non-blocking session record so the next verified read can still offer **Undo** or **Go back** (the record is ignored after 10 minutes and removed at the next check); and **↻ Sets** after an invalid search keeps the search box editable.

- Fixed the last review findings in the update set switcher. Checking a switch whose final read failed no longer refuses a push or another switch. A late check no longer brings back Undo or recent sets after Disconnect. **↻ Sets** still shows the current set and the Default warning without access to the picker. The search box stays editable when only the search failed. If the worker cannot read the current set but the popup can, the popup asks once more, so **Undo** is not missing. A read with an oversized answer always reports that it is too large.

- The popup searches update sets on the instance. It checks Default, pins and recent sets beyond the first 200 rows. Undo survives closing the popup. It stops if the selection changed. For 10 minutes after a switch without an answer, the popup still offers the way back. It no longer offers an Undo that it could not save. It says when a push or switch is still running. Disconnect clears saved sets. It stops a switch before its next write, and a push before it is sent. Reload asks again if edits could be lost. If the picker is not allowed, the popup still shows the current set. The Default warning also works for a set whose name cannot be shown.

- Pushes and switches now exclude each other on the same instance. After a write without a definite answer, no push or switch starts there for 120 seconds. A refused push causes no wait, and a page that wakes up late sends nothing. The switcher checks the scope between writes. It never resumes an interrupted switch. The session scope now comes from the current update set, even when the application preference is stale. The popup hides switches into unavailable scopes and handles long set names.

- The fields panel checks the record and frame before and after reading. It hides password values, also of fields that appear while it reads, and marks unreadable fields. A password field that is not on the form is hidden only if its name contains `password`, `passwd` or `secret`, or ends in `_token`. The popup list uses only this name rule. **Changed** skips differences in display format and line endings. The panel closes when site access ends or the extension reloads.

- The fields panel is quicker and easier to use. Typing in its filter stays fast with hundreds of fields and long scripts. Long values are shortened, with **Show all**. You can change the width at the left edge, with the mouse or the keyboard. **Refresh** also marks labels that the form added later. A new record shows names only. Screen readers get distinct button names, the count, and loading and error messages. The privacy text now says that the page can see keys typed in the filter and text selected in the panel.

- Find a script searches all 16 supported tables. Catalog client scripts and headers or footers appear once, under their own type.
- Classic forms on a connected instance now show technical column names beside labels and a right-hand fields panel on double-click, Alt+Shift+F, or **Show fields** in the popup. It shows stored values, display values, unsaved form changes, same-origin reference links, and safe encoded query copies inside closed shadow roots, without reading `sys_dictionary`. A switch in the popup turns double-click off.
- The popup now has an update set switcher for connected instances. It shows the current scope and set, warns on default sets, lists in-progress sets across readable scopes with search, pins and last 5 recent sets, switches across scopes in order (application then set), verifies what is current afterwards, and offers **Undo**, **Go back**, and **Reload active tab**.
- Nineteen more fields can be opened, refreshed, compared and pulled: widget client scripts and link functions, UI actions, UI pages, UI macros, catalog client scripts, scheduled scripts, fix scripts, script actions, scripted REST resources, Angular providers, Service Portal style sheets, and headers and footers. They cannot be pushed yet.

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
