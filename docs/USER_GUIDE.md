# NowSync

This is a pre-release. The builds are unsigned and not notarized, and the extension is not from a browser store. Windows and macOS may warn about the program or block it. Run it only if you trust the person you got it from.

A program you build yourself reports `nowsync dev`. A packaged build reports its version and, when it was set, the commit. The installation examples use version 0.3.0.

NowSync opens a saved ServiceNow script as a file on your computer. The browser tab you are already signed in to does the reading and writing. NowSync does not need an application registry, an OAuth setup, or any other change on the instance. The session cookie and the user token stay in the page.

Examples below use `https://acmedev.service-now.com`.

## What it does

- Reads one supported field into a file, and can read every supported field of one application scope.
- Keeps local edits, including unsaved text in an editor. A refresh never overwrites them.
- Compares the file with the instance, with a saved copy, or with the same record on another connected instance.
- Pushes a writable field after you review it. Pushing is off until you turn it on for that instance.
- Lists the records in your current update set. That list is read-only.

These fields can be opened and pushed. Each one is its own file. A second table below lists fields that can only be opened. Any other table or field is refused.

| Record | Field | File name ends with |
|---|---|---|
| Script Include (`sys_script_include`) | `script` | `.script.js` |
| Business rule (`sys_script`) | `script` | `.script.js` |
| Client script (`sys_script_client`) | `script` | `.script.js` |
| Widget server script (`sp_widget`) | `script` | `.script.js` |
| Widget HTML template (`sp_widget`) | `template` | `.template.html` |
| Widget CSS (`sp_widget`) | `css` | `.css.css` |
| UI script (`sys_ui_script`) | `script` | `.script.js` |
| Fix script (`sys_script_fix`) | `script` | `.script.js` |
| Widget client script (`sp_widget`) | `client_script` | `.client_script.js` |
| Widget link function (`sp_widget`) | `link` | `.link.js` |
| UI action (`sys_ui_action`) | `script` | `.script.js` |
| Catalog client script (`catalog_script_client`) | `script` | `.script.js` |

**A push of a fix script saves its text and never runs it.** To run it, use ServiceNow.

Update the program and the browser extension together. If either only reads a field, the push stops before the instance gets an update.

The following fields can only be opened, refreshed and compared. A scope pull also creates files for them. They cannot be pushed, even when push is enabled for the instance.

| Record | Field | File name ends with |
|---|---|---|
| UI page, HTML (`sys_ui_page`) | `html` | `.html.html` |
| UI page, client script (`sys_ui_page`) | `client_script` | `.client_script.js` |
| UI page, processing script (`sys_ui_page`) | `processing_script` | `.processing_script.js` |
| UI macro (`sys_ui_macro`) | `xml` | `.xml.xml` |
| Scheduled script (`sysauto_script`) | `script` | `.script.js` |
| Script action (`sysevent_script_action`) | `script` | `.script.js` |
| Scripted REST resource (`sys_ws_operation`) | `operation_script` | `.operation_script.js` |
| Angular provider (`sp_angular_provider`) | `script` | `.script.js` |
| Service Portal style sheet (`sp_css`) | `css` | `.css.css` |
| Header or footer (`sp_header_footer`) | `script`, `template`, `css`, `client_script`, `link` | as for a widget |

A widget has five files. Choose a field in the popup or pass `--field`. Push any one of the five at a time. All five share one record revision. After a push of one, or a change of another field by somebody else, you can push the next file as usual. Its review says that the record changed and that this field on the instance matches your base exactly. If the text of the field itself changed on the instance, it is a conflict: compare the file before you resolve it.

The file is `<workspace>/<instance>/<scope>/<table>/<name>.<field>.<extension>`. The instance folder is the host without `.service-now.com`, such as `acmedev`. If two records would share a name, the later file gets the first eight characters of its sys_id, or the whole sys_id. The database, not the file name, decides which record a file belongs to. A renamed or copied file is not connected to a record.

Letters, digits, space, dot, underscore and hyphen are kept in a name. Anything else becomes `_`. Dots and spaces at the start or the end are dropped. If nothing is left, the name is `unnamed`. A Windows reserved name gets `_` in front: `CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, and `LPT0` to `LPT9`. The part before a dot is what counts, so `CON.backup` is reserved too. A name is at most 80 characters, and that extra `_` counts. A field larger than 8 MiB is refused.

## What it does not do

- It does not sign in for you, and it does not store the session cookie.
- It does not push when you save. Save, Save All and autosave write the local file only.
- It does not push to an instance it treats as production, unless you [marked that instance as not production](#an-instance-that-nowsync-treats-as-production). This limit applies to record changes, not to the scope and update set picker. You can still open, refresh, compare, pull, report and review it.
- It does not call a push atomic. ServiceNow's Table API cannot say "save only if nobody else changed this". Someone else can change the record between the check and the update. The previous text stays in local history.
- It does not open Workspace pages, lists, or a form that has not been saved. It recognises a saved record on a classic form, including the classic frame inside the navigation shell. A link with no sys_id, such as `/sys_script_include.do?sysparm_query=name=Greeting`, uses the record the saved form is showing. The name in the query does not have to be that record. That query withholds the form's record only when the URL has no sys_id and `sysparm_query` is exactly `sys_id=` plus a different 32-character id. If the URL already has a sys_id and the form is another record, nothing is offered.
- It does not browse the instance from VS Code. Open a record from the browser, or pull a scope.
- It does not edit your PATH or your shell profile.
- It does not sign, notarize, or update itself. There is no store listing.

The toolbar can still preview a Script Include when the service is not running. That preview does not open a file. On a saved record of any table, the popup can copy the sys_id, the link, or the query `sys_id=<id>`, and it can open that table's list. Those four actions need neither the service nor Connect.

The popup can also do two things without the service or Connect. Both only read.

- **Find a script.** On any page of the instance, type part of the name and press Enter. Choose a result to open its form in a new tab, then use Open in editor there. The search covers all 16 supported tables. It skips records from unsupported child tables. Each record appears under its own table. The popup names missing tables, tables it could not read and tables with more than 50 matches. It shows up to 50 per table. If access rules hide some matches, the list may be shorter without a “more exist” notice. "None that your account can see" does not prove that the script does not exist.
- **Field names and values.** On a saved record of any table, this lists the technical name and stored value of each field, and the display value where it differs. Filter the list, or copy a name or a value. Unsaved form edits are not included, and fields that your account may not read can be missing. The values are cleared when you refresh the popup or the page changes.

After you connect an instance, three more tools are available in the browser:

- **Command palette.** Press Alt+Shift+K, or click **Command palette** in the popup. Type to narrow the actions for this page, then use the arrow keys and Enter. On a saved classic form you can copy the sys_id, link or query, open the table list, show fields, or open a supported record in the editor you chose. You can also open plain lists, such as the script tables, update sets in progress, the system log, scheduled jobs, tables, the dictionary and properties. A typed table name offers its list. A table and a number, or a table and a sys_id, opens that list filtered to the record. **New record** and **Open record** open the form directly. They are offered only for the script tables that NowSync supports and for the table of the saved form you have open, because NowSync cannot know what a page with any other name does when it opens. For another table, open its list and go on from there. **Search scripts** is last, and nothing is searched until you choose it. Ctrl+Enter (Cmd+Enter on macOS) opens a page in a background tab. Escape or a click outside closes the palette. It also closes when you leave the page or the form, disconnect, or reload the extension. If the page keeps the keyboard for itself, for example in an open dialog, the palette does not stay open. If it cannot open or stay open, the NowSync button shows **!** and its tooltip says why.
- **Fields on the form.** Double-click an empty part of a classic form or a field label, press Alt+Shift+F, or click **Show fields on form** in the popup. Each label gets a small button with its column name (click copies the column; Shift+click copies `table.column`). A right-hand panel lists every field with its stored value, display value, unsaved form changes, reference links, and encoded query copies. Double-click again or press Escape to close it. Classic forms only; Workspace pages have no classic labels, so nothing is shown there. On a new record, the panel shows labels and column names only, because nothing is stored yet. You can turn double-click off in the popup.

  The panel shows the saved record at the time it was read. **Refresh** reads the saved record again and marks labels that the form added later. If a read fails, the panel says why and shows no old values.

  The filter searches column, label, stored value, display value and unsaved form value, also the part of a long value that is not shown. Long values are cut to 200 characters and 5 lines. **Show all** opens one. Copying always gives the full value.

  Drag the left edge to change the width, or focus it and use the left and right arrow keys, Home and End. The width lasts until the page loads again. It is not stored.

  **Changed** checks the form again each time you choose it. It accepts the saved value or its display text. It ignores differences in line endings. It skips currency, prices, durations, journals and read-only text. It also skips a list if the saved choice is missing. An editor may not have put your latest text in the form yet. The panel cannot see that text.

  On a form that still loads, the panel opens with **Waiting for the form…** and reads nothing until the page is complete enough to show all its fields.

  The panel hides password fields and columns whose names contain `password`, `passwd` or `secret`, or end in `_token`. The type of the label or of the input tells what is a password field. NowSync checks this in the form before and after the read, and hides a value again if the form adds its password field later. A password field that is not on the form is hidden only if its name matches. The popup list uses only the name rule. The page can see the keys you type in the filter and the text you select in the panel. An unreadable value gets its own note. **Copy query** skips `^`, control characters, line breaks, `javascript:` prefixes and special words such as `NULL`.
- **Update set switcher.** The popup shows your current scope and set. It warns about Default. Click that row to find and switch sets. On a page without a record, two of your recent sets can be switched directly. Pin a set with a star or pick from the last 5 sets you switched to. Some readable sets belong to scopes you cannot enter. If the picker cannot list scopes, you can only switch within your current scope.

  Search by set name or scope. The current scope comes first. Typing searches the instance after a short pause. `^`, control or hidden characters, line breaks and `javascript:` at the start are not allowed. Clear the box to see pins and recent sets again. A pinned set that the instance does not find is marked **Not found**. You can unpin it there. An unknown Default status means the popup could not verify that flag. The update set table and the picker have separate permissions. By default, only administrators can use the picker. Without it you still see your current set, but no list.

  Wait for a push to finish before switching, and vice versa. ServiceNow remembers the last set you used in each scope. On your first visit it selects Default and may create one. NowSync checks the scope before selecting a set. It checks both choices afterwards.

  Use **Undo** after success or **Go back** if either choice changed unexpectedly. Reopen the popup in the same browser session to find them again. If the writes finished with definite answers but the check afterwards failed, NowSync keeps the previous pair without blocking new writes. It offers **Undo** or **Go back** on the next verified read if you are in the target scope. After 10 minutes it ignores this record and removes it at the next check. Then, or after Disconnect or a new switch, select the previous set yourself if needed. If the selection changed elsewhere, NowSync will not overwrite it. Disconnect clears pins, recent sets, Undo and that temporary record for this instance, and stops a running switch before its next write. It also stops a push that has not sent its write yet. If the result of a write is still unknown, the wait described below goes on, even if you connect again. Open forms may keep the old scope. **Reload active tab** asks again on new forms, with unsaved input or when it cannot check for edits.

  If a push or switch gets no definite answer (such as a timeout, a lost tab, or any 5xx reply regardless of size), NowSync starts no other push or switch on that instance for 120 seconds, because the write can still arrive. The popup shows the last read set, "not known yet" and the time when the wait ends. Refresh the popup or click **↻ Sets** to check. If a read shows the set you switched to, the wait ends at once. NowSync never resumes or repeats the switch. A definite answer below 500, including an oversized one or a refused push, causes no wait.

  For 10 minutes after such a switch, or after definite writes whose check failed, the popup can still offer **Undo** or **Go back** if you are now in its target scope and your scope or set differs from the one before. It names the current set and where the button leads. It cannot tell whether the switch or you chose that set.

  If you refresh or click **↻ Sets** while a push or switch still runs, the popup says so. You cannot switch there until you refresh again.

  NowSync cannot rule out every overlap. Another tab, another browser or ServiceNow's own picker can still switch between the last check and the write. An instance can also finish a write after more than 120 seconds. Reloading the extension or closing the browser ends the wait early.

## Requirements

- Your own user account. Nothing here needs administrator rights, except the update set switcher: by default, ServiceNow lets only administrators use its picker.
- Chrome, Brave, Chromium or Edge, version 106 or newer. Incognito windows are not used.
- A signed-in tab on `https://<name>.service-now.com`.
- For Neovim: Neovim 0.10 or newer.
- For Emacs: Emacs 28.1 or newer.
- For VS Code: VS Code 1.150 or newer. The extension does not run in an untrusted workspace.
- To build from the source repository: the Go version in its `go.mod` (Go 1.27) and Node.js. The release steps use Node 26.

## Install

A release has these files. You need the zip for your computer, and the package of your editor.

| File | Holds |
|---|---|
| `nowsync-0.3.0-<system>.zip` | The program, the browser extension, this guide and the licences of third-party code |
| `nowsync-0.3.0-neovim.zip` | The Neovim plugin |
| `nowsync-0.3.0-emacs.zip` | The Emacs client |
| `nowsync-0.3.0-vscode.vsix` | The VS Code extension |
| `nowsync-0.3.0-aur.zip` | The files that build a package for Arch Linux |
| `nowsync-0.3.0-extension.zip` | Only the browser extension |
| `SHA256SUMS` | The checksum of each file above |

Download them from [GitHub Releases](https://github.com/sainishwanth/NowSync/releases), or build them in the source repository. In its top folder, `go run ./packaging` writes one zip for this computer there, and prints its path. `go run ./packaging release` writes all files of the table into `dist/`. The steps are in the file `docs/RELEASING.md` of the source repository.

Use the zip for your computer. The names use `amd64` for 64-bit Intel and `arm64` for 64-bit ARM: `windows-amd64`, `linux-amd64`, `linux-arm64`, `darwin-amd64`, `darwin-arm64`. A release file is named `nowsync-0.3.0-` plus that system, such as `nowsync-0.3.0-windows-amd64.zip`.

When `SHA256SUMS` sits beside those files, check it before you unpack. It lists the zip files and the `.vsix`. When you have only some of them, add `--ignore-missing` on Linux or macOS. It shows that those files were not damaged. It does not show who made them. It does not list the program inside the zip.

```text
Linux    sha256sum -c SHA256SUMS
macOS    shasum -a 256 -c SHA256SUMS
Windows  Get-FileHash of the zip, or of the .vsix
```

On Windows, compare that hash with the matching line yourself. Upper and lower case do not matter. Do not compare `nowsync.exe` with this file.

After you unpack, the folder has its own `SHA256SUMS`. That one lists every other file in the folder, such as `nowsync` or `nowsync.exe`. It does not list the zip. In that folder:

```text
Linux      sha256sum -c SHA256SUMS
macOS      shasum -a 256 -c SHA256SUMS
Windows    Get-FileHash .\nowsync.exe
```

On Windows, compare the hash with the `nowsync.exe` line. Upper and lower case do not matter. On macOS, read [macOS](#macos) first, because the system may block the program. Then:

```text
Linux and macOS    ./nowsync install
Windows            .\nowsync.exe install
```

`install` copies that program into a folder of your own and registers it in the browsers it finds. It prints the folder to add to your PATH. It does not change PATH.

To name one browser:

```text
nowsync install --browser chrome
```

Use `brave`, `chromium` or `edge` the same way. If no browser is found, name one with `--browser`. An extension id is 32 letters from a to p. You need `--extension-id` only when the loaded extension has a different id from the unpacked development build (`fkkjlbnipecgbggiglbjmjhidjjemmgp`). An id that is already registered is kept.

A registration that belongs to another program is reported and left alone. The program is still installed, and the command exits with 1.

### Linux

The program folder is `$XDG_DATA_HOME/nowsync`, or `~/.local/share/nowsync`.

```sh
export PATH="$HOME/.local/share/nowsync:$PATH"
```

fish: `fish_add_path --move "$HOME/.local/share/nowsync"`

Put that line in the shell file you already use if you want it after a new login. NowSync does not write that file.

### Arch Linux

`nowsync-0.3.0-aur.zip` holds a `PKGBUILD`. It is not in the AUR. Unpack it into an empty folder, and copy the `linux` zip for your computer, the `neovim` and `emacs` zips and the `vsix` into the same folder. `makepkg` reads them from that folder and does not download them. In that folder, as your own user:

```sh
makepkg -si
```

If you ran `nowsync install` before, remove that copy first. Otherwise the plain name `nowsync` can still start it, and pacman does not update it. Your files, queue and settings stay:

```sh
/usr/bin/nowsync uninstall
```

Then register the browser that you use:

```sh
/usr/bin/nowsync host install --browser brave --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp
```

The program is `/usr/bin/nowsync`. The extension, the Neovim plugin, the Emacs client and the VS Code package are in `/usr/share/nowsync`, this guide is in `/usr/share/doc/nowsync-bin`, and the licences of third-party code are in `/usr/share/licenses/nowsync-bin`. Load `/usr/share/nowsync/extension` in the browser.

Pacman updates and removes this program. Do not run `nowsync install`, because that makes a second copy. After an update run `/usr/bin/nowsync stop` and reload the extension. Before you remove the package, stop the service and remove the registrations:

```sh
/usr/bin/nowsync stop
/usr/bin/nowsync host remove --browser all
```

### macOS

The program folder is `~/Library/Application Support/NowSync/program`.

```sh
export PATH="$HOME/Library/Application Support/NowSync/program:$PATH"
```

For fish: `fish_add_path --move "$HOME/Library/Application Support/NowSync/program"`

macOS may block an unsigned program the first time. Allow it only if you trust the person who gave it to you. There are two ways:

- Run `./nowsync version` in the unpacked folder and close the warning. Open System Settings, Privacy & Security, find the message about `nowsync` and choose Open Anyway. Run the command again.
- Or remove the mark that macOS puts on a downloaded file. In the unpacked folder:

```sh
xattr -d com.apple.quarantine ./nowsync
```

If it says `No such xattr`, the file has no such mark. These steps were not tested on a Mac with this build.

### Windows

The program folder is `%LocalAppData%\Programs\NowSync`.

Add that folder at the front of your user Path: Settings, System, About, Advanced system settings, Environment Variables, Path. Open a new terminal afterwards. Windows may show a warning for an unsigned program.

If `install` says the package is for another system, nothing was changed. Use the zip whose name contains your system, such as `windows-amd64`.

### The name `nowsync`

The plain name `nowsync` may already be another program on PATH. The installer looks up that name. If it finds a different file, it prints `For now, nowsync starts` and that file's path. Until you fix PATH, typing `nowsync` runs the other program.

Check which file the name starts:

```text
Linux and macOS    command -v nowsync
                   nowsync version
Windows            where.exe nowsync
                   nowsync version
```

`where.exe` lists every match. The first one is the one that runs. `nowsync version` prints the version of that file. NowSync says `nowsync dev (protocol 1.1)` or `nowsync 0.3.0` with a protocol version. `nowsync doctor` also says when the running service and the program you just typed are different versions, and tells you to check which one is first on PATH.

Put the NowSync program folder at the front of PATH, or call the program by its full path. In Neovim and VS Code you can set that full path and ignore PATH.

### Build from the source repository instead

In the top folder of the repository:

```sh
go build -o nowsync ./cmd/nowsync
(cd clients/browser && npm ci && npm run build)
```

Run `./nowsync` from the repository, or put that file on PATH. A source build has no version number: `nowsync version` says `dev`. Point the browser at this copy, not at an older installed copy:

```sh
./nowsync host install --browser chrome --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp
```

`nowsync install` is the other choice. It copies the program you run into the program folder and registers that copy.

`nowsync doctor` says what is missing and the next step.

## Load the extension

If the zip has an `extension` folder, move it somewhere it can stay. If you built from source, the folder is `clients/browser/dist`.

Open the browser's extensions page, turn on developer mode, and load that folder as an unpacked extension. This development build has the id `fkkjlbnipecgbggiglbjmjhidjjemmgp`. If the page shows another id, register that id:

```text
nowsync host install --browser chrome --extension-id <id from the extensions page>
```

Use the browser you actually loaded. `nowsync host status --browser all` prints each registration and its path. Then run `nowsync doctor` again.

On a script, the popup shows a host-install command in place of **Open** when the program is missing. You can copy it there. If the clipboard is blocked, select the command and copy it yourself.

## Connect

Open `https://acmedev.service-now.com` and sign in. Click the NowSync icon, then Connect. The browser asks for access to that origin only. If you decline, the popup says `Site access was declined.` To end the connection, open **Settings** at the end of the popup and choose Disconnect.

The popup then shows the signed-in user, the application scope, the current update set, and `Treat as production` when this browser concludes that from the instance. You can connect more than one origin. Each grant is that origin only.

For reads, the service can try another connected browser for the same account and origin if the newest session is unavailable or signed out. It does not switch browsers on a timeout or instance error, or retry a push through another browser.

A personal developer instance whose host is `dev` and at least five digits, such as `dev12345.service-now.com`, is never treated as production. For every other host, the property `glide.installation.production` wins when its value is `true` or `false`. If that value is missing, a name that ends in `dev`, `uat` or `sandbox`, or that is or ends in `-test`, `tst`, `qa`, `sit`, `stage`, `staging`, `train`, `training` or `demo`, with optional digits, is not treated as production. Any other host is, including when the property cannot be read.

## Open a first script

Open the form of a saved record listed above. If the popup offers several fields, choose one. The arrow beside **Open** chooses your editor and does not open the file. Then choose Open. On other pages this choice is under **Settings**, **Send scripts to**. The extension keeps your editor choice. Alt+Shift+O opens `script` or, if the table has no `script` field, the first listed field.

From a terminal, a Script Include is:

```text
nowsync open https://acmedev.service-now.com <sys_id>
```

The sys_id is the 32-character id of the saved record. Copy it from the popup if you need it. For another table or field:

```text
nowsync open https://acmedev.service-now.com <sys_id> --table sp_widget --field css
```

The command prints the file path. It also says whether an editor opened it, is starting, is not configured, or did not answer. With no default editor it says to choose one:

```text
nowsync config set default-editor neovim
```

`vscode` and `emacs` work the same way. `ask` is the default and does not start an editor. `none` only writes the file. In the popup, the arrow beside **Open** (or **Send scripts to** under **Settings**) chooses Neovim, VS Code, Emacs or only a file. The browser keeps that choice for Open and for Alt+Shift+O on every instance. Default editor uses the setting above.

To start an editor from NowSync, set the program and its arguments. `{file}` becomes the file path. Arguments are passed as they are. There is no shell, so quotes, `$` and `~` are not special. The program is looked up once and stored as an absolute path.

```text
nowsync config set editor.neovim <terminal> -e nvim {file}
nowsync config set editor.vscode /usr/bin/code {file}
```

On Windows, use `Code.exe`, not `code.cmd`. Batch files are refused. A browser can name an editor. It cannot name a command.

An editor that is already connected is used first. Otherwise NowSync starts the configured program.

`nowsync config list` prints every setting and the path of the settings file. `nowsync config set <key>` with no value returns that setting to its default. The keys are `default-editor`, `editor.neovim`, `editor.vscode`, `editor.emacs` and `workspace`.

## Find by name after Connect

In VS Code, run **NowSync: Find script…** or click the search icon above Files. In Neovim, run `:NowSyncLocal find` or `:NowSyncLocal find Greeting`. Check the host in the prompt. It comes from the active NowSync file. Otherwise you get the only connected instance or a choice. Enter part of the name and press Enter. Choose a result by name, type and scope. Pick a field if asked. A widget also offers **All fields**. The files open in this window. Local edits stay in place.

From a terminal, use `nowsync find https://acmedev.service-now.com Greeting` or add `--json`. For example, if the result names `sys_script_include`, ID `11111111111111111111111111111111` and field `script`, run `nowsync open https://acmedev.service-now.com 11111111111111111111111111111111 --table sys_script_include --field script`.

Use 2–80 letters, digits, spaces, dots, underscores or hyphens. Search reads names, not code. It shows up to 50 records per table. The browser searches two tables at a time and reserves the last 4.5 seconds of its 18-second budget to check the account again. If that check fails, it discards the results. Check for denied, missing or unsearched tables, hidden matches and incomplete results (a cut page or an unexpected name). A missing count cannot rule out hidden scripts. Try a longer name if results were cut. An open-only field cannot be pushed. Other fields still need the usual push checks. **All fields** continues past unreadable fields and names them.

Use Cancel in VS Code or `:NowSyncLocal find-cancel` in Neovim to ignore a pending answer. This sends no cancellation to the browser. A newer editor or CLI search through the same browser on the same origin stops the old one before its next request. A different window may therefore see “another search was started”.

## Edit

In VS Code, use **NowSync: Open in browser**, **Copy link** or **Copy sys_id**. In Neovim use `:NowSyncLocal browser`, `link` or `sys_id` on the file. The system default browser opens. It may use another profile.

Change the file in your editor and save it. Saving does not push.

`nowsync refresh <file>` reads the record again. If the file has local edits, or an editor has unsaved text, the file is left as it is and the command exits with 1. It tells you when the server version is also newer.

If you restore the pre-push text after sending a change, refresh treats the restoration as a local edit rather than replacing it with the pushed text.

`nowsync pull https://acmedev.service-now.com x_acme_app` reads every supported field of one scope. The scope is its technical name, or `global`. There is no way to pull every scope at once. A pull never pushes. At most four fields are read at a time. The command exits with 0 only when every supported field was opened and every supported table was listed. Ctrl+C starts no new reads. A second Ctrl+C leaves at once.

### Check where you are

Look for `acmedev · Global · Greeting work · 2m ago`. The age tells you when the browser last reported the scope and update set. NowSync does not contact the instance for this display. `?` means unknown. `Default?` means the browser did not say whether the set is Default. If you see **Default**, **closed** or **production**, check the instance before you push. **production (last known)** stays when the browser or the service is no longer connected. Change sets in ServiceNow, not in the editor. Push still runs its own checks.

- **Browser not connected**: connect the browser for this instance. **Browsers differ**: check the signed-in accounts, scopes and sets. NowSync does not pick one for you.
- In VS Code, hover over the status to see the user, set state, production flag, any not-production mark and the push setting. Click for Compare, Push and the record commands.
- In Neovim, use `:NowSyncLocal context` for the same details. Add this to your configuration to show the summary without a plugin:

```lua
vim.opt.statusline:append(" %{v:lua.require'nowsync_client'.statusline()}")
```

With an older service you still see file status and **context unavailable**. Update the program and reconnect for context. The same words appear when the service did not answer.

## Diff

`nowsync diff <file>` compares the current instance text with the file. It only reads. Equal texts print nothing and exit with 0. Different texts print a diff and exit with 1. Lines with `-` are the other version. Lines with `+` are the file.

On a terminal, characters that can hide or reorder text are printed as codes, such as `<U+001B>`. A byte that is not UTF-8 is printed as `<0xNN>`. Tabs and line endings stay. A carriage return that is part of a Windows line ending is shown only when the texts also have other line endings. A carriage return on its own is always shown as a code. If you redirect the command, the bytes are unchanged, and the output is a patch.

```text
nowsync diff <file> --history <id>
nowsync diff <file> --with https://acmedevtest.service-now.com
```

`--history` uses a saved copy from `nowsync history <file>` and does not need a browser. `--with` needs the full origin and a browser connected to that instance. It looks up the same table, sys_id and field. It does not search by name. The two flags cannot be combined.

In Neovim, `:NowSyncLocal diff` shows the base, the file and the instance. In Emacs, `nowsync-diff` shows your changes and those on the instance. In VS Code, Compare with instance shows the saved file beside the instance text.

## Push

Push stays off until you enable it for that instance. The origin must be `https://<name>.service-now.com`. Other hosts can be opened. They cannot be enabled.

```text
nowsync push enable https://acmedev.service-now.com
```

Read the question. It says that an overlapping change between the last read and the update can be overwritten, and that the revision check can only detect that afterwards. If NowSync treats the instance as production, it is refused unless you marked it as described below. The command asks the connected browsers. Without one it cannot tell, and you can still turn push on. Every push is checked again. Answer `y` to turn it on. Any other answer leaves it off. `nowsync push disable https://acmedev.service-now.com` turns it off again. In a script, add `--yes` to the enable command. Without a terminal, enable and push refuse to continue unless you passed `--yes`.

Use an in-progress update set. NowSync blocks a set marked as default even if renamed, and any set named `Default` (ignoring case and surrounding spaces). It checks at review and again before sending. A missing or unreadable `is_default` flag blocks approval (`default_set_unknown`); the old `defaultSet` setting cannot override this. If the application of the set cannot be read, the review holds the push too (`set_scope_unknown`). The application scope must match the record and the signed-in user must match the one who opened the file. Changing scope or update set invalidates the approval, not the connection. Start a fresh review.

Then:

```text
nowsync push <file>
```

1. Save the file first. Unsaved text is not pushed.
2. Read the review. It shows the instance, record, user, scope, update set, revision, whether NowSync treats the instance as production, and a diff of the server text and the file. Hidden characters are shown as the codes above, including when you redirect the review. That diff is for reading. It is not a patch. If somebody changed another field of the record, or you pushed one, the review says it in one line: "The record changed: revision 7, now 9. This field on the instance matches your base exactly." You can push then.
3. If the review lists a problem, nothing is sent. Fix that problem and start again.
4. Answer `y` to send the reviewed field once. Any other answer cancels the push. Nothing is sent.

If ServiceNow returns HTTP 403 for a script, NowSync cannot tell you so: the job says `unknown` with `delivery_unknown`. Check the job first. If the text was not saved, check your access to the record and field. Since Zurich, even an admin may also need `snc_required_script_writer_permission`. That is only one possible cause. `update_rejected` is something else: NowSync's own last check stopped the push and nothing was sent. Push again to get a new review.

The review expires after five minutes, or when the clock of the computer is set back to before the review. The update is not sent again, including when the page goes away after the request. A failure after the request is unknown, not a clean refusal.

The command prints a job id, a state, and two lines, `Value` and `Capture`. Exit code 0 means the state is `verified`. Exit code 9 means you did not answer `y`, or the job that came back is not `verified`. It is not the code for every failure. If the review cannot be printed, the command exits with 1 and does not send. If the stage, the review, or the commit fails, the exit code is 1, 4, 5, 6, 7 or 8, or 9 when the service refused the request.

| State | Meaning |
|---|---|
| verified | The instance has the text you sent, the revision moved by one, and the update set has an entry attributable to this push. Value is `matched` and capture is `proven`. |
| saved | The instance has the text. The update-set entry was not proven. Check the update set yourself. This is not verified. |
| unknown | Delivery or verification is uncertain. Check the job instead of repeating the push. |
| rejected | `not_sent` and `update_rejected` mean the update never went out. Fix the reported cause before pushing again. `not_saved` means the check found the record unchanged. |
| abandoned | You stopped checking an uncertain push. It might still arrive. |
| held | Nothing was sent. The problem names the reason. |
| conflict | The text on the instance is another one, or the record changed after the review. Nothing may have been sent, or the text was sent and the instance now has different text. The value line says which. |

`nowsync job reconcile <id>` checks the instance without resending. Use it for an unknown job or an interrupted send or verification. Matching text can be confirmed immediately. If the answer to the push was lost and the instance does not have its text, the job stays unknown until 120 seconds after the send, also when somebody changed the record since. After that an unchanged record gives `rejected` with `not_saved`, and any other one `conflict`. An unreadable record or a revision older than the one the instance confirmed still leaves the result unknown, even after that wait.

`nowsync jobs` lists jobs. `nowsync history <file>` lists text that was replaced. The newest 50 entries of a file are kept. Entries older than 90 days are removed. `nowsync history <file> --show <id>` prints one saved text. On a terminal, hidden characters are shown as the codes above. If you redirect it, the bytes are exact.

`nowsync conflict <file> --keep local` keeps your file and bases it on the current instance revision, so you can push it. If the instance still has the text that your file is based on, there is no conflict to resolve and the command says so. `--keep remote` replaces the file with the instance text and keeps your text in history. The diff it shows first uses the same codes as a push review, including when you redirect it.

### An instance that NowSync treats as production

NowSync reads the property `glide.installation.production` in the signed-in browser. The property can be true or unavailable. A development or test instance is often a clone, so it can still say `true`. If the read fails, NowSync errs on the side of production. If the read gives no usable value, NowSync also looks at the host name. It cannot tell you which of these was the reason. If several browsers are connected to the instance, one that says production is enough.

NowSync does not push to such an instance. If you know that it is a development or test instance, mark it on your computer:

```text
nowsync push not-production https://acmedev.service-now.com
```

The instance must be open in a connected browser, so that NowSync can ask. Read the text, then type the full host name, here `acmedev.service-now.com`. Anything else changes nothing. The command needs a terminal and has no `--yes`.

- The mark is for this one instance and for you on this computer. Nothing changes on the instance.
- It does not enable push. Run `nowsync push enable` too.
- A push changes the instance for everyone who works on it. Every other check stays.
- Each review of a push says: "NowSync treats this instance as production. You marked it as not production on 2026-12-28." `nowsync doctor` lists the marks.
- The browser popup shows the assessment of the browser, not your mark. It can still say `Treat as production`.
- A review is only good for the decision and the mark that it showed. If either is another one when you answer, the push is held. Review again.
- A personal developer instance needs no mark, and the command stores nothing for it.
- Editors cannot set the mark. Update the program and the editor package together: an older editor package cannot use the mark. An older browser extension can stay, because the browser does not decide about the mark.

The mark stays until you remove it. A push that is waiting for your answer is then not sent. NowSync looks at the mark for the last time right before it hands the update to the browser. After that, removing the mark does not stop the update:

```text
nowsync push not-production https://acmedev.service-now.com --remove
```

### Recover or remove job text

`nowsync job export <id> <new-file>` saves the proposed text without changing the job, even during review or while the outcome is unknown. It works in any state that still has text. `no_text` means the snapshot is gone.

`nowsync job cancel <id>` ends an unsent review. If the workspace file contains the exact proposed text, the job becomes discarded. Otherwise it stays held so you can export it. A history entry is not enough because it expires.

If reconciliation cannot settle the result, `nowsync job abandon <id>` asks for confirmation (`--yes` skips the prompt). It releases the record for a new review and keeps the job text. **It does not cancel or undo the update.** The change may already be on the instance or arrive later. Check the record before pushing again; a new push reads it first.

Because the old text can still arrive, NowSync keeps your file as a local change and refuses every push of it with `stale_base`, also when the instance shows no change. Refreshing does not end that, and neither does discarding the job. It ends when NowSync reads the pushed text on the instance, or when you decide: `nowsync conflict <file> --keep local` keeps your file, and `--keep remote` takes the text of the instance. After you discard the job you must decide, even if the same text then appears on the instance, because NowSync no longer has the text to compare. Check the record first. After that decision an update that still arrives is treated like any other change on the instance. The same holds if the answer to a push was lost and a check after 120 seconds ended it as a conflict.

To save a copy and then discard a held, conflict, rejected or abandoned job:

```text
nowsync job discard <id> --export <new-file>
```

Both export forms require a new file. If the export fails, the job is not discarded. Omit `--export <new-file>` only if you no longer need the proposed text. Discard leaves the previous text until cleanup.

The 64 MiB queue limit counts the proposed and previous texts of all jobs except verified, saved and discarded ones. Held, conflict, rejected and abandoned jobs count until discarded. At startup, the service removes verified, saved and discarded jobs last updated more than 30 days ago. It keeps the highest job id to prevent reuse, but clears both texts if that row qualifies for cleanup. No other state expires by age.

## Review an update set

It needs the program and the browser extension of version 0.3.0 or newer. It only reads.

```text
nowsync review https://acmedev.service-now.com
nowsync review https://acmedev.service-now.com --set <sys_id>
```

The first command reviews your current update set, the second one any set that you may read. In Neovim use `:NowSyncLocal review` and in VS Code **NowSync: Review update set**, both in a file from that instance. Emacs has no review yet. Reading update sets usually needs an administrator role. Without it NowSync says so and shows no review. The page has three parts:

- **Things to look at.** Entries that delete something, a Default set, another set with the name Default, a set that is not in progress, entries of another application, hidden entries, and entries that name no single record, such as dictionary entries. The checks read only the list, not the scripts. If they find nothing, that does not show that the set is safe.
- **Possible overlaps.** Entries with the same name in another update set in progress, with who changed them and when. The same name does not prove a conflict: look at both. NowSync checks up to 1000 names for up to a minute. It skips names with spaces or special characters. The page says what was not checked. That includes the names of hidden entries.
- **All entries**, by type. Two entries of one record are both listed.

The instance decides what you see. "Hidden from you" counts entries that it holds but does not show to your account. Text such as `[name not shown]` means the same for one value. NowSync cannot know about entries that the instance does not even count. If entries are added or removed while it reads the list, it reads the list once more, and then asks you to try again later. It cannot notice every change, so review the set when nobody is working in it.

In Neovim press Enter on an entry to open it as a file. In VS Code, Ctrl+click its underlined name (Cmd+click on macOS). This works for the fields in the tables above, not for deleted records. A set with more than 10,000 entries is too large for a review. So is one whose review does not fit into one answer of the program. That limit is 8 MiB, less 2 KiB that stay free for notes. It counts the whole answer, with the names of its parts and the coding of special characters, so the texts alone can be smaller. If only the possible overlaps do not fit, the page leaves some out and says how many.

## Neovim

Needs Neovim 0.10 or newer and the `nowsync` program. Unpack `nowsync-0.3.0-neovim.zip` into a folder that can stay, and add that folder to the runtime path in `init.lua`:

```lua
vim.opt.runtimepath:prepend("/path/to/nowsync-neovim")
```

In the source repository the folder is `clients/neovim`, and with the Arch package it is `/usr/share/nowsync/neovim`. For help tags: `:helptags /path/to/nowsync-neovim/doc`, then `:help nowsync-client`. Where that folder is read-only, the help stays readable as the file `doc/nowsync-client.txt`.

A UI starts one `nowsync connect` child. To point at a full path, or to start it yourself:

```lua
require("nowsync_client").setup({
  cmd = { "/path/to/nowsync" },
  autostart = false,
})
```

Then `:NowSyncLocal start`. `:checkhealth nowsync_client` shows the program, the connection and the protocol version.

| Command | What it does |
|---|---|
| `:NowSyncLocal explorer` | Browse local files by instance, scope and table |
| `:NowSyncLocal open <path>` | Open a workspace file |
| `:NowSyncLocal pull <origin> <scope>` | Read that scope into the workspace |
| `:NowSyncLocal context` | Show the last reported context and push setting |
| `:NowSyncLocal browser`, `link`, `sys_id` | Open the record, copy its link or copy its ID |
| `:NowSyncLocal info` | Show the record and base revision of this file |
| `:NowSyncLocal status` | Connection, workspace and this file |
| `:NowSyncLocal refresh` | Read again, and keep local and unsaved edits |
| `:NowSyncLocal diff` | Compare base, the file and the instance |
| `:NowSyncLocal push` | Review the saved text, then send it once |
| `:NowSyncLocal conflict` | Keep local or remote |
| `:NowSyncLocal history` | View a saved version, read-only |
| `:NowSyncLocal queue` | List jobs. Enter checks an unknown job. That only reads |
| `:NowSyncLocal report` | List the current update set |
| `:NowSyncLocal review` | Review the current update set. Enter opens a supported entry |
| `:NowSyncLocal stop` | Stop this editor's child |
| `:NowSyncLocal start` | Connect or retry now |

`:w` never pushes. In the explorer, Enter opens a file or a folder. `d` compares, `r` refreshes one field, `R` rescans. Close the explorer with `:close`.

On push, read the review and press Enter in the upper window. Choose yes. Any other answer cancels, and so does closing a review window or leaving Neovim. If only another field of the record changed, the review says so in one line and you can push. The words it uses for the result are the same states as the table above: verified, saved on the instance with capture not proven, rejected, held, conflict, and unknown. For unknown, do not push again until `:NowSyncLocal queue` shows a result. A check that does not find the text stays unknown until 120 seconds after the send.

There is no default key map. Each command has a `<Plug>(NowSyncLocal-<command>)` mapping.

## Emacs

Needs Emacs 28.1 or newer and the `nowsync` program. Unpack `nowsync-0.3.0-emacs.zip` into a folder that can stay, and add this to `init.el`:

```elisp
(add-to-list 'load-path "/path/to/nowsync-emacs")
(require 'nowsync)
(nowsync-mode 1)
(global-set-key (kbd "C-c n") 'nowsync-command-map)
```

With the Arch package the folder is `/usr/share/nowsync/emacs`. The README.md there has the steps for Doom Emacs and all commands.

`C-c n p` reviews and pushes the saved file, `C-c n d` compares it, `C-c n r` reads it again and `C-c n e` lists the workspace. Saving never pushes. In the review press `RET` and answer yes. Any other answer cancels, and so does closing the review.

## VS Code

Needs VS Code 1.150 or newer. Install `nowsync-0.3.0-vscode.vsix`: in the Extensions view choose Install from VSIX, or run `code --install-extension nowsync-0.3.0-vscode.vsix`. In the source repository, `npm ci && npm run package` in `clients/vscode` makes the same package.

Set NowSync: Binary (`nowsync.binary`) to the program, for this computer. A workspace setting cannot choose it. If a workspace tries, the extension ignores it and says so. In an untrusted workspace the extension stays off.

Open a projected file from disk or the browser. The status bar shows the instance, scope, update set and whether the file differs. The NowSync sidebar has Files and Job queue. Files are the ones already opened, by instance, scope, table and file. The queue lists pushes, newest first. An unknown job has Check the result. That only reads.

| Command | What it does |
|---|---|
| NowSync: Refresh from instance | Read again, and keep local text |
| NowSync: Compare with instance | Show the saved file beside the instance |
| NowSync: Push saved file… | Review, then send the saved text once |
| NowSync: Resolve conflict… | Keep your text or the instance text |
| NowSync: Show saved versions | Open an earlier local copy, read-only |
| NowSync: List current update set | Records in the current update set of this file's instance |
| NowSync: Review update set | Every entry of that set, with what to look at. Click an underlined name to open it |
| NowSync: Open in browser, Copy link, Copy sys_id | Open the record or copy its address or ID |
| NowSync: Show record | Instance, record, field and revision |
| NowSync: Reconnect | Start the connection again. It does not repeat a push |
| NowSync: Open workspace folder | Open the NowSync folder |

On push, save first. The diff opens with the instance, record, user, scope, update set and revision. Choose Push to …. Escape or Cancel sends nothing. The review ends if the connection changes, and it expires after five minutes or when the clock is set back. The result uses the same states: Verified, Saved with capture not proven, Rejected, Held, Conflict, and Unknown. On Unknown, do not push again. Check that job in the queue. A check that does not find the text stays unknown until 120 seconds after the send.

If the record changed but this field on the instance matches your base exactly, the list says so with both revisions, and the title has a short form. There is nothing to resolve then.

Keep my text leaves the file and bases it on the new revision. Keep the instance text replaces the file and moves your text to history. No choice changes nothing.

Saving never pushes. Save As drops the record identity, because the new path is not the projected file. One `nowsync connect` process runs per window. Use the `nowsync job` commands above to export, cancel, abandon or discard jobs.

## Update

Stop the editors or leave them running. Unpack the newer zip and run its `nowsync install`. It stops the service, replaces the program, and keeps the previous one. The new program must start and report its own version. If it does not, the previous program is put back. `install.json` in the program folder records both.

Replace the extension folder with the new one and reload the extension in the browser. Replace the Neovim plugin folder and restart Neovim, or install the new `.vsix` and reload VS Code. An older browser extension may still connect but cannot supply the default-set flag required for pushes.

On Linux and macOS the program file is replaced in one step. Windows cannot replace a program that is running, so the old file is moved aside as `nowsync-old-*.exe` and deleted by the next update. If the computer stops between those two steps, run `nowsync install --repair` from a copy you trust.

A newer program can upgrade the database. The copies made before an upgrade sit next to the database, named `queue.db.backup-*`. They contain script text.

This build upgrades the queue to schema version 7. Programs that only understand earlier schemas cannot open it. `nowsync install --rollback` swaps programs, not databases.

## Go back

Version 0.2.0 does not know Emacs and refuses settings that name it. Before you go back to it, clear them:

```text
nowsync config set default-editor
nowsync config set editor.emacs
```

Version 0.2.1 and older refuse settings that mark an instance as not production. `nowsync doctor` lists the marks. `nowsync install --rollback` to such a version stops before it changes anything. Remove each mark first:

```text
nowsync push not-production https://acmedev.service-now.com --remove
```

```text
nowsync install --rollback
```

This swaps the installed program with the previous one, if available. It neither restores a queue backup nor undoes a push. If the old program cannot open the queue, swap back or reinstall the compatible build and run `nowsync doctor`. Do not replace the live queue with an older backup: it lacks later jobs and edits.

`nowsync install --repair` replaces a missing or changed program with the one you are running, and corrects the browser registrations. An unchanged program stays, whatever its version. If the program you are running is the damaged copy, repair refuses it. Run repair from a copy you downloaded.

`nowsync stop` stops the service so a replacement can take its place. The next command starts it again. `nowsync status` shows whether it is running, the socket or pipe, and the database. It does not start the service unless you pass `--start`.

## Uninstall

```text
nowsync uninstall
```

This removes the program, the previous one, and the registrations that start them. It keeps the workspace, the queue, history and settings, and it prints where they are. Remove the extension in the browser yourself. Remove the VS Code extension yourself.

It leaves registrations that belong to another program, other copies of nowsync, and a program file that was changed after it was installed. It refuses, with exit code 9, while a push is in progress or its outcome is unknown. Check that job with `nowsync job reconcile <id>` first. `--force` skips this check and still does not delete a job.

On Windows a program that is still running, including the one doing the uninstall, is moved to the temporary folder. The command prints that path so you can delete it later.

## Where files are kept

`nowsync status` prints the socket or pipe and the database for the user you are now. `nowsync doctor` prints the workspace and the settings file.

| What | Linux | macOS | Windows |
|---|---|---|---|
| Program | `~/.local/share/nowsync` or `$XDG_DATA_HOME/nowsync` | `~/Library/Application Support/NowSync/program` | `%LocalAppData%\Programs\NowSync` |
| Settings | `~/.config/nowsync/config.json` or `$XDG_CONFIG_HOME/nowsync/config.json` | `~/Library/Application Support/NowSync/config.json` | `%AppData%\NowSync\config.json` |
| Queue and history | `~/.local/state/nowsync/queue.db` or `$XDG_STATE_HOME/nowsync/queue.db` | `~/Library/Application Support/NowSync/queue.db` | `%LocalAppData%\NowSync\queue.db` |
| Connection | `/run/user/<uid>/nowsync.sock`, or `/tmp/nowsync-<uid>/nowsync.sock` | `nowsync.sock` next to the queue | a private pipe `\\.\pipe\NowSync-` and a hash |
| Scripts | `~/NowSync` unless `workspace` is set | `~/NowSync` unless `workspace` is set | `%USERPROFILE%\NowSync` unless `workspace` is set |

The browser registration is `com.nowsync.host`. On Linux it is under `~/.config` in the browser's own folder (`google-chrome`, `BraveSoftware/Brave-Browser`, `chromium`, or `microsoft-edge`), then `NativeMessagingHosts`. On macOS it is under `~/Library/Application Support` in `Google/Chrome`, `BraveSoftware/Brave-Browser`, `Chromium`, or `Microsoft Edge`. On Windows it is a per-user registry key, and the manifest file is under `%LocalAppData%\NowSync\browsers`. `nowsync host status --browser all` prints the path it is using.

On Linux and macOS the socket folder must be yours and mode `0700`. The queue folder has the same rule, except on Windows. Doctor tells you when a folder is open to others.

The queue stores field copies separately from jobs, including the last other text that was read from the instance. Discarding a job does not remove those copies, history or exports. Text removed from the queue is overwritten in the database. If something else is reading the queue, the next change finishes that overwrite. The queue is rebuilt once so unused space does not keep removed text. Later starts do not rebuild it. It keeps the two newest `queue.db.backup-*` files and deletes older ones after the database checks clean. Those backups are left as they are. They contain script text. `nowsync status` lists them and warns you to keep them private.

`NOWSYNC_ROOT` replaces all of these with one private absolute folder: `config.json`, `queue.db`, `workspace/`, `program/`, `browsers/`, and the socket `nowsync.sock`. Real browsers do not see a host registration under that folder. On Linux the socket path must be at most 107 bytes. The error names the limit on other systems. Keep the path short. On Linux and macOS the folder must be yours and mode `0700`, or the program answers `permission refused`. Windows does not check that mode.

`nowsync help` lists every command. `nowsync <command> --json` prints the result as JSON. `push`, `history`, `conflict`, `daemon`, `connect` and `native-host` do not take `--json`.
