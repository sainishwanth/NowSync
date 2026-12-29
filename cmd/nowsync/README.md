# nowsync

One program: the command line, the local service, the browser's native host and the editors' connection.
`nowsync help` lists every command. The messages are described in [contracts/v1](../../contracts/v1/README.md).

## First steps

```text
./nowsync install
nowsync config set default-editor neovim
nowsync config set editor.neovim <terminal> -e nvim {file}
nowsync doctor
```

## Find a script

After Connect, run `nowsync find https://acmedev.service-now.com Greeting [--json]`. Check for denied, missing or unsearched tables and hidden or incomplete results. A newer search through the same browser on that instance can replace this one. Search reads names, not source. Use `nowsync open` separately to read a field.

## Install, update, repair, remove

Everything here is for the current user and needs no administrator rights.

| Command | What it does |
| --- | --- |
| `nowsync install` | Copies the program that you run into the program folder and registers that copy in the browsers it finds |
| The same, from a newer nowsync | Updates: stops the service, replaces the program and keeps the previous one |
| `nowsync install --rollback` | Exchanges the program and the previous one. A second time returns to the newer one |
| `nowsync install --repair` | Replaces a missing or changed program with the one that you run, and corrects the registrations. An unchanged program stays, whatever its version |
| `nowsync uninstall` | Removes the program, the previous one and the registrations that start them |

| System | Program folder |
| --- | --- |
| Linux | `~/.local/share/nowsync` (or below `XDG_DATA_HOME`) |
| macOS | `~/Library/Application Support/NowSync/program` |
| Windows | `%LocalAppData%\Programs\NowSync` |

- `install` never edits a shell profile or the Windows PATH. It prints the folder and what to add.
- `--browser` names one browser, also one that was not found. `--extension-id` is only needed for an extension with another
  ID than the one in this repository; a registered ID is kept.
- A registration of another program is reported and never changed. The program is installed then, but the command exits
  with 1, as it does when it finds no browser.
- After an update the new program must start and report its own version. If it does not, the program before it is put
  back. `install.json` in the program folder holds the version and checksum of both programs.
- On Linux and macOS the program is replaced in one step. Windows does not replace or delete a program that runs, so there
  it is first moved aside as `nowsync-old-*.exe` and deleted by the next update. If the computer stops between those two
  moves, run `install --repair`.
- A newer nowsync can upgrade the database. If the service cannot open it after `--rollback`, run `--rollback` again. The
  copies made before an upgrade are next to the database, named `queue.db.backup-*`.

`uninstall` keeps the workspace, queue, history and settings and prints where they are. It also leaves registrations of other
programs and of other copies of nowsync, and a program that was changed after it was installed. It refuses, with exit code
9, while a push is under way or its outcome is unknown, and when it cannot check that. `--force` skips this check, but
never deletes a job. On Windows a program that still runs, such as the one that uninstalls, is moved to the temporary
folder and named, so that you can delete it.

There is no signed installer, no notarization and no store publication of the extension. `go run ./packaging` makes an
unsigned zip with the program, `INSTALL.txt`, the user documents, `THIRD-PARTY-NOTICES.txt`, `SHA256SUMS` and, when
`clients/browser/dist` was built, the extension.

## Register a browser only

```text
nowsync host install --browser all --extension-id <ID from the browser's extensions page>
```

`nowsync install` does this for the installed copy. Use `host install` for a program that you built and want to run from
where it is. `--browser all` installs for the browsers it finds. Name one browser to install for it anyway.
A later install without `--extension-id` keeps the extension and points the browser to this copy of nowsync.
Registrations that belong to another program are reported as `foreign` and never changed.

## Settings

`nowsync config set <key>` without a value returns a setting to its default.

| Key | Values | Default |
| --- | --- | --- |
| `default-editor` | `neovim`, `vscode`, `emacs`, `ask`, `none` | `ask` |
| `editor.neovim`, `editor.vscode`, `editor.emacs` | A program and its arguments | Not started by nowsync |
| `workspace` | Absolute path of a folder | `NowSync` in your home folder |

The file is `nowsync/config.json` in `~/.config` (or `XDG_CONFIG_HOME`) on Linux,
`NowSync/config.json` in `~/Library/Application Support` on macOS and in `%AppData%` on Windows:

```json
{
  "defaultEditor": "vscode",
  "editors": {
    "vscode": ["/usr/bin/code", "{file}"]
  },
  "workspace": "/home/dev/NowSync"
}
```

An editor that is already connected is always used first. Otherwise nowsync starts the program:

- `{file}` in an argument becomes the path of the opened file.
- Every argument is passed literally. There is no shell, so quotes, `$` and `~` have no special meaning.
- `config set` looks the program up once and stores its absolute path. Windows batch files are refused, because
  Windows would interpret their arguments; use `Code.exe` instead of `code.cmd`.
- The command comes from this file only. A browser can name an editor, never a command.

`push` and `notProduction` in the same file belong to `nowsync push`. Do not edit them by hand: NowSync
trusts this file, so a mark that is written there counts. Commands that change the settings take turns with the lock file
`config.json.lock` beside it, which stays there and is empty.

## Mark an instance as not production

`nowsync push not-production <origin>` is for a known development or test instance that NowSync treats as production, such as a
clone. It asks the connected browsers about the instance, shows what will be possible, and goes on only when you type the
full host name. It needs a terminal, has no `--yes`, and takes one exact `https://name.service-now.com`. It does not enable
push. `--remove` takes the mark back without a question.

- The mark is on this computer only. Reviews of a push and `nowsync doctor` show it with its date.
- Exit code 9 means that nothing was changed: no terminal, another answer, no browser that is signed in to the instance, or
  settings that changed while the question was open.
  Exit code 5 means that an older service is running. Run `nowsync stop` and try again.
- A program of 0.2.1 or older refuses settings with a mark. `install --rollback` to such a program stops before it changes
  anything and lists the `--remove` commands to run first.

## Files

Scripts are at `<workspace>/<instance>/<scope>/<table>/<name>.<field>.js`. The template of a widget ends in
`.template.html` and its CSS in `.css.css`. UI page HTML ends in `.html.html` and UI macro XML in `.xml.xml`.
When two records would share a name, the
later one gets part of its sys_id. The database, not the name, decides which record a file belongs to, so a renamed or
copied file is not connected to a record.

Local edits are never overwritten. `refresh` keeps them, reports it and exits with 1; `diff` shows both versions.

## Pull a scope

`nowsync pull <origin> <scope>` reads every supported field of one scope into the workspace. The scope is its technical
name, such as `x_acme_app`, or `global`. There is no way to pull every scope at once.

```text
$ nowsync pull https://acmedev.service-now.com x_acme_app
skipped: sys_ui_page: NowSync does not support this table (records: 2)
opened: sys_script_include Greeting (11111111111111111111111111111111) script: created /home/dev/NowSync/acmedev/x_acme_app/sys_script_include/Greeting.script.js
kept: sys_script Set greeting (55555555555555555555555555555555) script: the file has local edits /home/dev/NowSync/acmedev/x_acme_app/sys_script/Set greeting.script.js
failed: sys_ui_script Shared (66666666666666666666666666666666) script: the browser did not answer in time; check the instance in your browser and try again
Opened 1 of 3 supported fields of x_acme_app on https://acmedev.service-now.com; kept: 1, failed: 1
```

| Line | Meaning |
| --- | --- |
| `opened` | The file holds the server version: `created`, `updated` or `unchanged`. No editor is started |
| `kept` | Local or unsaved edits were found, so the file was left alone, as with `refresh` |
| `failed` | Why the field could not be read. For a whole table: why its records could not all be listed |
| `cancelled` | The pull was interrupted before this field was read |
| `skipped` | A table that NowSync does not support. Nothing of it is written, and it is not a failure |

- The command exits with 0 only when every listed field was opened and every supported table was listed completely.
- At most four fields are read at a time.
- Ctrl+C starts no new reads. The reads already sent are finished and reported, and none is sent again. A second Ctrl+C
  leaves at once.
- Instances that look like production can be pulled. A pull never pushes and does not enable push.
- With `--json` the whole report is one object, printed at the end.
- A browser must be connected to the instance, with an extension of the same version as nowsync.

## Report the current update set

`nowsync report <origin>` lists the records in your current update set on that instance: table, name and sys_id.

```text
$ nowsync report https://acmedev.service-now.com
Update set: Greeting work (in progress) of Dev Example on https://acmedev.service-now.com
sys_script_include Greeting (11111111111111111111111111111111)
sys_ui_page [no name shown] (55555555555555555555555555555555)
Records: 2; hidden: 1; entries without a sys_id: 1
```

- It only reads. It never changes a record or an update set, never enables or starts a push, and writes no file. Nothing
  has to be installed or configured on the instance. Instances that look like production can be reported.
- The list comes from the entries of the update set (`sys_update_xml`), so it includes tables that NowSync cannot open.
  The records themselves are not read. A record that the update set deletes is listed like any other.
- `hidden` is the number of entries that the instance counts but does not show you. An entry that the instance leaves out
  of its count as well cannot be reported.
- `entries without a sys_id` are changes such as dictionary entries and form layouts. The update set names them by their
  content, so there is no sys_id to print. They are counted, not listed.
- If no browser is connected, or there is no current update set that NowSync can see, the command says so, prints no
  records and exits with 9. A report that fails half-way prints no records either.
- If entries are added or removed while the list is read, the command reads it once more. If that happens again, it gives 9 and
  prints no records. It notices a changed count, order or repeated entry, not every possible change.
- With `--json` the report is one object: `origin`, `user`, `updateSet`, `records`, `hidden` and `unnamed`.
- The extension must be of the same version as nowsync.

## Review an update set

`nowsync review <origin>` lists every entry of your current update set, after what you should look at before you hand it
over. `--set <sys_id>` reviews another set.

```text
$ nowsync review https://acmedev.service-now.com
Update set: Greeting work (in progress), application Acme App
Instance: https://acmedev.service-now.com, read as Dev Example
Entries: 2; hidden from you: 1

Things to look at
  - 1 entry has the action DELETE.
  - 1 entry is hidden from you, so this review does not cover it.

Possible overlaps: the same name in another update set in progress
  - Greeting (sys_script_include_11111111111111111111111111111111): in Other work, application Global, changed by other.example on 2026-01-03 03:04:05 UTC
  - 1 entry is hidden from you, so its name was not checked.

Script Include (2)
  DELETE Farewell (sys_script_include_22222222222222222222222222222222), changed by dev.example on 2026-01-02 03:04:05 UTC
  INSERT_OR_UPDATE Greeting (sys_script_include_11111111111111111111111111111111), changed by dev.example on 2026-01-02 03:04:05 UTC
```

- It only reads, like `report`, and works for instances that look like production. It never reads the payload of an entry.
- The checks know only this list. They do not say that a set is safe.
- A possible overlap is an entry with the same name in another update set in progress. It need not be a conflict. At most
  1000 names are checked, for at most a minute. The command says how many were not checked and why. That never hides the list.
- Reading update sets usually needs an administrator role. Without it the command says so and gives 9.
- If entries are added or removed while the list is read, the command reads it once more. If that happens again, it gives 9 and
  shows no list. It notices a changed count, order or repeated entry, not every possible change.
- `hidden from you` is the number of entries that the instance counts but does not show you. `[... not shown]` stands for a
  value that the instance does not show you, `[... empty]` for one that is empty.
- Characters that could hide or reorder text are shown as codes such as `<U+001B>`, line breaks as well. `--json` keeps the
  text, and has the sys_id of each entry.
- Exit codes are those of `report`: 0 when the list was read, whatever is in it, and 9 when it was refused. A set with more
  than 10,000 entries or more than 8 MiB of text is refused. If only the possible overlaps do not fit, some of them are left
  out and the command says how many. A lost connection to the service gives 1. A service from before this command gives 5.
- An extension from before this command gives a message to update it. Everything else goes on working.

## Compare

| Command | Compares the file with |
| --- | --- |
| `nowsync diff <file>` | The current version on the instance the file came from |
| `nowsync diff <file> --history <id>` | A saved version of this file. `nowsync history <file>` lists the IDs. Works without a browser |
| `nowsync diff <file> --with <origin>` | The same table, sys_id and field on another connected instance |

```text
$ nowsync diff Greeting.script.js --with https://acmedevtest.service-now.com
--- https://acmedevtest.service-now.com (revision 4)
+++ /home/dev/NowSync/acmedev/global/sys_script_include/Greeting.script.js (https://acmedev.service-now.com, base revision 7)

$ nowsync diff Greeting.script.js --history 3
--- history 3 (saved 2026-01-02T03:04:05Z, revision 7)
+++ /home/dev/NowSync/acmedev/global/sys_script_include/Greeting.script.js (https://acmedev.service-now.com, base revision 8)
```

All three only read: they never write the file or an instance, and never enable or start a push. Lines with `-` are the
other version, lines with `+` are the file. Equal texts print nothing and exit with 0.

`--with` needs the full origin, such as `https://acmedevtest.service-now.com`, and a browser that is connected to it.
It never searches by name: a script that has another sys_id there is reported as missing. The two flags cannot be combined.

### Hidden characters

A script can hold characters that hide or reorder lines on a terminal. nowsync shows them by their code, such as
`<U+001B>` for escape or `<U+202E>` for a right-to-left override: control characters, a carriage return without a line
feed, bidirectional and zero-width characters, and Unicode line separators. Tabs and line endings stay as they are. When
the shown texts use both CRLF and LF, each CRLF appears as `<U+000D>` at the end of its line, so a line whose ending is
all that changed does not look the same twice.

| Output | On a terminal | Redirected to a file or a program |
| --- | --- | --- |
| `diff`, `history --show` | Codes | The exact bytes, because this is a patch or a copy of a saved version |
| Review of `push`, comparison of `conflict` | Codes | Codes, because a person decides by it, even through a pager |

So `nowsync diff <file> | less -R` can still show control characters as they are. `--json` output, files, exports and pushed
texts always hold the exact text.

## Jobs

Every push is a job. `nowsync jobs` lists them.

| Command | What it does |
| --- | --- |
| `nowsync job export <id> <FILE>` | Saves the text to a new file, in every state that still holds it |
| `nowsync job cancel <id>` | Ends a job that was not sent. If the file no longer has the same text, the job is kept as held. A saved version in the history does not count, because it expires |
| `nowsync job reconcile <id>` | Checks an unknown job on the instance. This only reads |
| `nowsync job abandon <id>` | Gives up a job that stays unknown. Its text may already be on the instance, or still arrive, so this asks first; `--yes` answers for scripts. The job keeps its text. The same file can be pushed again after `nowsync conflict <file> --keep local` or `--keep remote`, other fields of the record at once |
| `nowsync job discard <id>` | Removes a held, conflict, rejected or abandoned job and its text. `--export FILE` saves the text first |

A `rejected` job with the problem `not_sent` never left the browser, so the record can be pushed again at once. `nowsync push`
names the reason. A timeout or a lost answer is always `unknown`.

If you put a file back to the text from before a push, it counts as a local change until the push has become the base of the
file or a newer revision on the instance has that text again. `refresh` keeps it.

## Clean-up

At startup the service deletes verified, saved and discarded jobs older than 30 days and all but the two newest database backups.
Held, conflict, rejected and abandoned jobs stay until `nowsync job discard <id>`, whatever their age. They count toward the 64 MiB
that the queue holds. When it is full, export and discard some.

A discarded or cleaned text is also overwritten in `queue.db`, and the log beside it (`queue.db-wal`) is emptied. If another
program is reading the database at that moment, the job is discarded all the same and the log is emptied at the next change
or start. Earlier versions left such texts in unused space: the first start of this version rebuilds the database once to
remove them. A damaged database is not rebuilt. Copies elsewhere stay: the history of a file, the `queue.db.backup-*` files,
your own backups, and what the disk or file system keeps of deleted blocks.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Request failed; also: the versions differ (`diff`), local edits were kept (`refresh`), a field was not opened (`pull`), problems found (`doctor`, `install`), a changed program was left (`uninstall`) |
| 2 | Wrong usage |
| 3 | The service is already running (`daemon`) |
| 4 | Permission refused |
| 5 | Incompatible protocol |
| 6 | Startup failure or timeout |
| 7 | Database failure |
| 8 | Job not found |
| 9 | Operation refused; the message says what to do next. `diff` uses it for every failed request |

With `--json`, results go to stdout and errors to stderr, both as JSON.

## NOWSYNC_ROOT

A private absolute path that replaces every folder above, for tests and trials: database, socket, `config.json`,
`workspace/`, `program/` (what `install` puts there) and `browsers/` (native host manifests, which real browsers then do not see). Keep it short on Linux and
macOS, where socket paths are limited to about 104 bytes.
