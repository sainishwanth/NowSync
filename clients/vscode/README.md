# NowSync for VS Code

Opens a script that the local `nowsync` service has projected into a file. Saving writes that file only. Save, Save All and autosave never push: a push is its own command, with a review and a confirmation.

## Install

Needs VS Code 1.150 or newer.

Install `nowsync-<version>-vscode.vsix` from a release with **Install from VSIX**. The program it talks to is `nowsync`. It is in the zip for your computer of the same release, `nowsync-<version>-<system>.zip`, and `INSTALL.txt` in that zip shows how to install it. The Arch Linux package has it too.

In the source repository you can build this folder (`npm ci && npm run package`) and install the `.vsix`, or run the extension from the checkout. There, `go build -o nowsync ./cmd/nowsync` in the top folder makes the program.

Set **NowSync: Binary** (`nowsync.binary`) to the full path of that program. The setting is for this computer. A workspace cannot change it. The extension does not run in an untrusted workspace.

A name without a folder, such as the default `nowsync`, is looked up in the absolute folders of PATH only, never in the current or the workspace folder. If it is not there, a message says so and offers the setting.

## Commands

NowSync looks up the active file even if you opened it from disk. Use **NowSync: Open in browser**, **NowSync: Copy link** or **NowSync: Copy sys_id**. The system default browser opens. It may use another profile.

All commands work on the active file and need a connection, except Reconnect.

| Command | What it does |
|---|---|
| Refresh from instance | Reads the record again and updates the file if nothing local would be lost |
| Compare with instance | Shows the saved file beside the instance text |
| Push saved file… | Reviews and sends the saved text, see below |
| Resolve conflict… | Shows base, local and instance text, then keeps the one you choose |
| Show saved versions | Opens an earlier version of this file from the local history |
| List current update set | Lists the records in your current update set on the instance of this file |
| Review update set | Lists every entry of that set, after what to look at and possible overlaps with other sets in progress, see below |
| Show record | Names the instance, record, field and revision |
| Reconnect | Starts the connection again. It never repeats a push |
| Open workspace folder | Opens the NowSync folder |

Compared texts, saved versions, the list and the review are read-only. They are kept in memory while their tab is open, and closing them never asks to save.

The status bar shows the active file's instance, scope and update set: `acmedev · Global · Greeting work · 2m ago`. It marks local differences and warns in colour for Default, a closed set or production. Hover for the user, set state, push setting and any not-production mark. Click to compare, push, open the record or copy its link or ID.

The age is for the last browser report, not a live check. `?` means unknown. `Default?` means the browser did not say whether the set is Default. `production (last known)` stays when the browser or the service is no longer connected. If browsers differ, check the accounts and sets. If the browser is not connected, connect it for this instance. `context unavailable` means that the service is older or did not answer. Push checks again.

## Find a script

Run **NowSync: Find script…** or click the search icon above Files. The prompt shows the host. It uses the current NowSync file, otherwise the only connected instance or one you pick. If none is connected, open the instance in the browser and click **Connect** in NowSync.

Enter part of a name and press Enter. Pick a name by type and scope. Choose a field if asked, or **All fields** for a widget. Files open here, keeping local edits. **Open only** means NowSync cannot push that field. Check the warnings for unreadable, missing or unsearched tables, hidden matches and incomplete results. **All fields** skips unreadable fields and names them. Cancel ignores the reply locally; it sends no cancel message to the browser. A new editor search on that instance through the same browser stops the previous search before its next request.

There is no default shortcut. In **Keyboard Shortcuts**, search for `nowsync.find` and click **+** to bind it.

## Review

**NowSync: Review update set** only reads. It names entries that delete something, a Default or closed set, entries of another application, hidden entries and entries without a single record. These checks read the list, not the scripts, so they never show that a set is safe. A possible overlap is an entry with the same name in another update set in progress. It need not be a conflict. Reading update sets usually needs an administrator role on the instance.

The name of an entry that NowSync supports is a link. Ctrl+click it (Cmd+click on macOS), or put the cursor on it and run **Open Link**. The file opens in this window. A record with several fields asks which one.

## Push

Push is off for an instance until you turn it on with `nowsync push enable <origin>`, which explains its limit: an edit made on the instance at the same moment can still be overwritten. An instance that NowSync treats as production is read-only, unless you marked it with `nowsync push not-production <origin>` in a terminal. The title and the list of the review then say so.

1. Save the file. Unsaved text is refused.
2. Run **NowSync: Push saved file…**. The changes open as a diff, with a list of the instance, record, user, scope, update set and revision. If somebody changed another field of the record, or you pushed one, the list says that the record changed and that this field on the instance matches your base exactly, with both revisions. The title has a short form that typing does not filter. You can push then. The list also names what a diff can hide: different line endings (`LF`, `CRLF` or `mixed CRLF and LF`), an added or removed final newline (`[noeol]` means there is none), and a whitespace-only change.
3. Choose **Push to …** in that list. Escape or **Cancel** cancels the review, and nothing is sent.

The review ends when the connection changes, and expires after five minutes. The confirmed text is sent once and never repeated.

| Result | Meaning |
|---|---|
| Verified | The instance has the text, and the update set has its entry |
| Saved, capture not proven | The instance has the text. Look for its entry in the update set yourself |
| Rejected | The instance does not have the text. The message says what is known about the cause |
| Not sent | A check stopped the push, or it never left the browser. The message says why |
| Held | Nothing was sent. The message says why |
| Conflict | The record changed on the instance. The message says whether your text was sent |
| Unknown | The reply was lost. Do not push again: check the job in the queue |

## Conflicts

There is a conflict when the text of this field changed on the instance. A change of another field is none. **Resolve conflict…** opens three diffs: base and your file, base and instance, your file and instance. **Keep my text** leaves the file as it is and bases it on the new revision, ready for a push. **Keep the instance text** replaces the file, and your text moves to its history. Without a choice nothing changes. If the file or the record changed after the comparison, nothing is replaced either.

After an abandoned push of this file, or one without an answer that ended as a conflict, there can be a conflict without a change on the instance, because the old text can still arrive. If **Resolve conflict…** finds no difference then, check the record and run `nowsync conflict <file> --keep local` in a terminal.

## Sidebar

- **Files**: the workspace by instance, scope, table and file. A folder is read when you open it.
- **Job queue**: every push with its instance, user, scope, update set and result, newest first. An unknown job has a **Check the result** button. It only reads the instance. While the old text is still there, the job stays unknown for two minutes after the push, because the instance may still be saving. Nothing checks or repeats a job by itself.

## Limits

- One `nowsync connect` process per window.
- A dirty document is not reloaded. A file opened through a link counts as the file behind it. While the real path of an unsaved document cannot be read, its text counts as unsaved for every file, so a refresh leaves files as they are.
- Commands work through a linked folder. A link to the file itself is refused by the service: open the file in the NowSync folder instead.
- Save As drops the record identity, because the new path is not the projected file.
- Line-ending settings are left as you set them. If a save changes the bytes because of those settings, the status bar still says the file differs.
- The status bar knows a file once NowSync has opened it in this window. A file opened from the sidebar can be pushed, compared and resolved, but its status is not shown.
- Use `nowsync job export` for any job that still holds text. `nowsync job discard` removes text from held, conflict, rejected or abandoned jobs. Abandoning an unknown job does not stop an update already in flight.
- The file tree lists what was opened before. Records are opened from the browser extension; the client cannot browse a scope on the instance.

## Tests

`npm test` runs the extension against a small stand-in for the `vscode` module and for the service. Every message is checked against `contracts/v1/schema.json`.

`npm run test:editor` packages the extension and installs it into four temporary VS Code profiles.
It exercises the installed VSIX in trusted and restricted workspaces, including the sidebar,
Save As, review picker and diff tabs. Two profiles open the same folder against one service to
check routing and preservation of unsaved edits. It builds the repository's Go program offline and connects a fake
browser through native messaging. No signed-in browser or running service is needed.

Use Node 24.5 or newer, the repository's Go toolchain and a populated Go module cache.
For an offline run, set `NOWSYNC_TEST_CODE` to the absolute path of the VS Code 1.150.0 desktop
executable (on Linux, the actual Electron binary, not the CLI script). Otherwise the first run downloads the minimum version in `engines.vscode` into `.vscode-test/`. Later runs use that copy.
On headless Linux use `xvfb-run -a npm run test:editor`. The test environment must permit local
IPC and a loopback connection to the temporary editor's DevTools port.
