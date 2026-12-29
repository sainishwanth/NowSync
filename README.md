# NowSync

Edit a saved ServiceNow script in your own editor. NowSync reads and writes through a browser tab you are already signed in to. It does not need an application registry, an OAuth setup, or any other change on the instance.

The browser uses your existing session without passing the cookie or user token to the local service. Script text travels between the instance, the browser and your computer.

New users: [docs/USER_GUIDE.md](docs/USER_GUIDE.md). When something fails, [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## What you can do

- Connect multiple instances from the browser extension. Grant access separately for each origin.
- Open a saved script, or one field of a widget, into a file under `~/NowSync`, or a folder you choose.
- Refresh it. Local edits, including unsaved text in an editor, are kept and reported. They are never overwritten.
- Compare the file with the instance.
- Push a writable field after a review. Pushing is off until you turn it on for that instance. An instance that looks like production stays read-only, unless you mark that one instance as not production.

These fields can be opened and pushed. The second table lists fields that can only be opened. Any other table or field is refused.

| Record | Field | File |
|---|---|---|
| Script Include | `sys_script_include.script` | `<name>.script.js` |
| Business rule | `sys_script.script` | `<name>.script.js` |
| Client script | `sys_script_client.script` | `<name>.script.js` |
| Widget, server script | `sp_widget.script` | `<name>.script.js` |
| Widget, HTML template | `sp_widget.template` | `<name>.template.html` |
| Widget, CSS | `sp_widget.css` | `<name>.css.css` |
| UI script | `sys_ui_script.script` | `<name>.script.js` |
| Fix script, not in 0.2.1 | `sys_script_fix.script` | `<name>.script.js` |
| Widget client script, not in 0.2.1 | `sp_widget.client_script` | `<name>.client_script.js` |
| Widget link function, not in 0.2.1 | `sp_widget.link` | `<name>.link.js` |
| UI action, not in 0.2.1 | `sys_ui_action.script` | `<name>.script.js` |
| Catalog client script, not in 0.2.1 | `catalog_script_client.script` | `<name>.script.js` |

Update the program and browser extension together. If either only reads a field, the push stops before the instance gets an update.

**Unreleased:** The following fields are not in 0.2.1. You can open, refresh and compare them. A scope pull can now create additional files. These fields cannot be pushed, even when push is enabled for the instance.

| Record | Field | File |
|---|---|---|
| UI page, HTML | `sys_ui_page.html` | `<name>.html.html` |
| UI page, client script | `sys_ui_page.client_script` | `<name>.client_script.js` |
| UI page, processing script | `sys_ui_page.processing_script` | `<name>.processing_script.js` |
| UI macro | `sys_ui_macro.xml` | `<name>.xml.xml` |
| Scheduled script | `sysauto_script.script` | `<name>.script.js` |
| Script action | `sysevent_script_action.script` | `<name>.script.js` |
| Scripted REST resource | `sys_ws_operation.operation_script` | `<name>.operation_script.js` |
| Angular provider | `sp_angular_provider.script` | `<name>.script.js` |
| Service Portal style sheet | `sp_css.css` | `<name>.css.css` |
| Header or footer | the five fields of a widget, on `sp_header_footer` | as for a widget |

A widget has five files. Choose a field in the popup or pass `--field`. Push any one of the five at a time. All five share one record revision. After a push of one, or a change of another field by somebody else, you can push the next file as usual. Its review says that the record changed and that this field on the instance matches your base exactly. If the text of the field itself changed on the instance, it is a conflict: compare the file before you resolve it.

The toolbar can still preview a Script Include when the service is not running. That preview does not open a file.

## Try it

You need Go and Node.js.

```sh
go build -o nowsync ./cmd/nowsync
(cd clients/browser && npm ci && npm test && npm run build)
```

The commands below use that program. Run `./nowsync` from this directory, or put it on your PATH and call it `nowsync`.

Load `clients/browser/dist` as an unpacked extension in Chrome, Brave, Chromium or Edge. This development build has a fixed id, `fkkjlbnipecgbggiglbjmjhidjjemmgp`. Point the browser at the program you built:

```sh
nowsync host install --browser chrome --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp
nowsync config set default-editor neovim
nowsync doctor
```

Use `brave`, `chromium` or `edge` instead of `chrome` if that is the browser you loaded. Open the instance, click the NowSync icon and choose Connect. On the form of a saved record listed above, choose Open in editor, or press Alt+Shift+O. The shortcut opens the `script` field, or the first listed field of a table without one.

`nowsync help` lists every command. The ones you will use first:

| Command | What it does |
|---|---|
| `nowsync open <origin> <sys_id>` | Read a Script Include and open the file. For the others add `--table` and `--field`, for example `--table sp_widget --field css` |
| `nowsync refresh <file>` | Read again, and keep local edits |
| `nowsync diff <file>` | Show the server text beside the file |
| `nowsync push enable <origin>` | Allow pushes for a `https://name.service-now.com` instance, after you confirm the limit below. Other domains can be opened but not enabled |
| `nowsync push not-production <origin>` | Mark one known development or test instance, such as a clone, as not production. Asks for the host name. `--remove` takes it back |
| `nowsync push <file>` | Review, then send that field once |
| `nowsync history <file>` | Show text that a push replaced. The newest 50 entries are kept, and entries older than 90 days are removed |
| `nowsync doctor` | Say what is missing and the next step |
| `nowsync stop` | Stop the service so an upgrade can replace it |

The same steps work inside an editor. In Emacs use `nowsync-push` and the other `nowsync-` commands. In Neovim use `:NowSyncLocal push`, `conflict`, `history`, `queue` and `report`. `explorer` in Neovim lists the workspace files, and `pull <origin> <scope>` reads a whole scope. The browser popup can copy a record's sys_id, link or query and open its table list without the service. In VS Code use the NowSync commands and sidebar. A push shows a review first and is sent once, after you confirm it. Saving a file never pushes.

To keep the program outside this folder, run `./nowsync install`. It copies the program into a folder of your own, registers it in the browsers it finds, and prints what to add to your PATH. Run `install` of a newer build to update, and `nowsync uninstall` to remove it. Your files, queue and settings stay.

This build upgrades the queue to schema version 7. Programs that only understand earlier schemas cannot open it. `nowsync install --rollback` swaps programs, not databases. If the old program cannot open your queue, switch back to the newer build.

The service starts when a command needs it. `nowsync status` does not start it unless you pass `--start`.

Settings live in `nowsync config`. `default-editor` is `neovim`, `vscode`, `emacs`, `ask` or `none`. `editor.neovim`, `editor.vscode` and `editor.emacs` are the program and its arguments, passed literally, with `{file}` replaced by the path. There is no shell. Details are in [cmd/nowsync/README.md](cmd/nowsync/README.md).

## How a push stays honest

The documented Table API cannot say "save only if nobody else changed this". NowSync does not call a push atomic.

Use an in-progress update set that is neither marked as default nor named `Default`. Update and reload the browser extension: without a readable `is_default` flag, review is blocked.

1. The review compares the text on the instance with the text that your file is based on. If they differ in any byte, it is a conflict. If only the revision is newer, the review says so and takes the new revision.
2. It reads the record again immediately before the update and stops if the revision, text, user, scope or update set differs from the review.
3. It sends one update for the reviewed field. It does not send that update again, including when the page goes away after the request. A failure after the request is unknown, not a clean refusal.
4. It reads the record back. The text must match and the revision must have moved by one. Anything else is a possible overlap.
5. It looks for a new or changed update-set entry attributable to the push for that record. Without one, the result is "saved, capture not proven", not verified.

Someone else can still change the record between the check and the update. The previous text stays in local history. Run `nowsync push enable` only after you accept that.

For an uncertain push, run `nowsync job reconcile <id>` rather than sending again. `nowsync job export <id> <FILE>` saves any remaining job text. For an unresolved job, `nowsync job abandon <id>` unblocks the record but cannot stop a late update. Rejected and abandoned jobs count toward the 64 MiB limit until discarded. See [job recovery](docs/USER_GUIDE.md#recover-or-remove-job-text).

Every REST call the extension makes is listed in [clients/browser/README.md](clients/browser/README.md).

## Tests

```sh
go test -race ./...
nvim -l clients/neovim/tests/run.lua
emacs -Q --batch -L clients/emacs -l clients/emacs/tests/nowsync-test.el -f ert-run-tests-batch-and-exit
(cd clients/browser && npm test)
(cd clients/vscode && npm ci && npm test)
```

The tests use a fake instance and do not contact ServiceNow. Run them yourself before a release. A workflow for hosted CI is configured for Linux, Windows and macOS, but the recorded results are mostly from Linux. [QUALIFICATION.md](docs/planning/QUALIFICATION.md) lists what is proven and what still needs a real machine or instance. `npm run test:editor` in `clients/vscode` runs a real VS Code.

On 2026-12-26 one Script Include was pushed four times to a personal developer instance, from Brave on Linux: twice from the command line, once from Neovim and once from VS Code. The value and the update set entry were confirmed each time. On 2026-12-28 a fix script was pushed there the same way from the command line; it was not run. Other tables, an account without the admin role and a lost reply have not been tried on an instance.

`npm run e2e` in `clients/browser` drives the toolbar in a temporary browser profile. Set `BROWSER_PATH` to Chrome, Brave or Chromium. It does not sign in anywhere.

## Layout

| Path | What it is |
|---|---|
| `cmd/nowsync` | The command, the service and the browser's native host |
| `contracts/v1` | The messages the service and its clients share |
| `clients/browser` | The extension |
| `clients/neovim` | The Neovim client (`:NowSyncLocal`) |
| `clients/emacs` | The Emacs client (`nowsync-mode`) |
| `clients/vscode` | The VS Code client |
| `packaging` | The unsigned zips and the other files of a release, with checksums and third-party notices |
| `docs/USER_GUIDE.md` | Install, first script, push, editors, and where files are kept |
| `docs/TROUBLESHOOTING.md` | The program name, the service, install and removal, push states, and exit codes |
| `docs/planning` | Scope, architecture and the roadmap |

Set `NOWSYNC_ROOT` to a private absolute folder when you want a trial kept apart from your real queue. On Linux and macOS keep that path short. A socket path is limited to about 104 bytes.

## Not in this tree yet

- Signing, notarisation, or an automatic update. `go run ./packaging` zips an unsigned build for the computer it runs on, or for the systems you name. See [RELEASING.md](docs/RELEASING.md).
- Pushing the fields of the second table, and fields that are in neither table.
