# Troubleshooting

This is a pre-release, and the builds are unsigned. Get the zip from [GitHub Releases](https://github.com/sainishwanth/NowSync/releases), or build an unsigned one with `go run ./packaging` in the source repository. How to check it is in [USER_GUIDE.md](USER_GUIDE.md). Start with `nowsync doctor`. It prints what is wrong and the next step.

The command, the popup, Neovim, VS Code and Emacs each print their own sentence. Do what that sentence says. This page does not list those sentences again. It covers the program name, the service, install and removal, a push that did not come back verified, and the exit codes.

`nowsync help` lists the commands. A source build says `nowsync dev`. A packaged build says its version.

When the command has no sentence for a code, it prints `the service refused the request (<code>); run nowsync doctor`.

## The name nowsync

Symptom: `nowsync version` is not NowSync, or install prints `For now, nowsync starts` and a path, or doctor says the running service is newer or older than this program and tells you to check PATH.

Cause: The plain name `nowsync` may be another program. The shell runs whichever file is first on PATH. Install looks up that name and does not change PATH.

Fix: See which file the name starts.

```text
Linux and macOS    command -v nowsync
                   nowsync version
Windows            where.exe nowsync
                   nowsync version
```

On Windows the first line from `where.exe` is the one that runs. Put the NowSync program folder at the front of PATH, or call the program by its full path. Set that full path in Neovim with `cmd` in VS Code with `nowsync.binary` and in Emacs with `nowsync-command`. Then run `nowsync stop` so the next command starts the copy you just chose. Run `nowsync doctor` again.

## The service does not start

Symptom: `service already running`. Exit code 3.

Cause: A nowsync service already holds the lock.

Fix: Use the one that is running, or `nowsync stop` and try again. If stop cannot reach it, end that process and retry.

Symptom: `permission refused`. Exit code 4. Doctor may say the private folder belongs to another user or is open to others, and to make it mode 0700.

Cause: On Linux and macOS the socket folder must be yours and mode 0700. The queue folder has the same rule on those systems. Another user, or a mode such as 0755, is refused. `NOWSYNC_ROOT` has the same rule on Linux and macOS. Windows does not check mode 0700.

Fix: Make the folder yours and private (`chmod 0700` on that folder only). Do not make it world-readable. Run `nowsync doctor`.

Symptom: `daemon failed to open queue: check schema and private file modes`. Exit code 7. Doctor says the service cannot open its database.

Cause: `queue.db` cannot be opened, or a newer program has upgraded it.

Fix: Check ownership and private file modes. This build upgrades the queue to schema version 7. Programs that only understand earlier schemas cannot open it. `nowsync install --rollback` swaps programs, not databases. Switch back to the compatible program or reinstall it. Keep the live queue: `queue.db.backup-*` files contain sensitive text and lack changes made since the backup.

Symptom: `daemon failed to start: check queue schema, file permissions and local endpoint`. Exit code 6. Doctor says the service does not answer and to run `nowsync daemon`.

Cause: The service exited before it could listen. A socket path that is too long, a leftover file that is not a socket, or a folder that is not private can cause this.

Fix: Run `nowsync daemon` in a terminal and read the line it prints. On Linux the socket path must be at most 107 bytes. The error `IPC socket path exceeds N bytes` names the limit on that system. Shorten `NOWSYNC_ROOT`. `unexpected IPC file` means something that is not a socket is in the socket's place. Stop every nowsync process, remove that file, and start again. `absolute state directory required` means `NOWSYNC_ROOT` is not an absolute path.

Symptom: `service did not stop in time`.

Cause: Stop waited and the process was still there.

Fix: End the nowsync process, then retry the update or uninstall.

Symptom: `cannot locate nowsync executable` or `cannot launch nowsync daemon`.

Cause: The program file cannot be found, or the operating system refused to start it. An unsigned build may be blocked.

Fix: Run the program by its full path. On Windows or macOS, allow that file only if you trust the person who gave it to you. The macOS steps are in [USER_GUIDE.md](USER_GUIDE.md#macos).

Symptom: `nowsync stop` prints `nowsync is not running`. Exit code 0.

Cause: Nothing was running. Stop does not print `service not running`. When stop does stop a service, it prints `nowsync stopped`.

Fix: None. A later command that needs the service starts it.

Symptom: `nowsync pull` reports `service not running`, or status prints `nowsync stopped`.

Cause: `service not running` is the client error. Pull prints it when the service is gone and does not start one that stopped during the pull. Status does not start the service, and it prints `nowsync stopped` rather than that error.

Fix: Run a command that needs the service, such as `nowsync doctor`, or `nowsync status --start`.

Symptom: status prints `nowsync starting`.

Cause: The service is up but not ready, and you did not pass `--start`.

Fix: Wait and run status again, or run `nowsync doctor`.

Symptom: `incompatible protocol: upgrade client` or `upgrade server`. Exit code 5. Doctor says an older service is still running, or the running service is newer than this program.

Cause: The program you typed and the running service are different generations.

Fix: `nowsync stop`, then run the newer program. If doctor says this program is the older one, fix PATH so the newer one is first.

Symptom: `cannot reach local endpoint` or `service request failed or invalid reply`. Exit code 1.

Cause: The socket or pipe is there but the answer was not a valid reply.

Fix: `nowsync stop`, then `nowsync doctor`. If it persists, run `nowsync daemon` and read its error.

Symptom: `Queue backups contain script text. Keep them private.` Status also lists `queue.db.backup-*` files. `Cannot list queue backups.` means the folder could not be read.

Cause: Those files are copies of the database from before an upgrade. Removing text from the live queue overwrites it there. The backups are left as they are.

Fix: Leave them in place unless you have a reason to delete old ones. Do not send them to anyone. The service keeps the two newest.

## doctor

Each line is `Problem` and `Next`. Do what `Next` says.

Symptom: `cannot read the configuration file`, or the file is not valid JSON or has an unknown setting. Next: correct or delete the settings path.

Cause: `config.json` is unreadable or has a key the program does not know. A program of version 0.2.1 or older does not know `notProduction`.

Fix: `nowsync config list`. If it cannot load the file, fix the JSON or delete that file. The next command uses defaults. Push settings are in that file. Copy it first if you still need them. If you went back to an older program, return to the newer one, run `nowsync push not-production <origin> --remove` for each marked instance, and go back again.

Symptom: `Rollback to X stopped. That version cannot read settings with an instance marked as not production.`

Cause: The previous program does not know the mark. Nothing was changed, and the service still runs.

Fix: Run the listed `nowsync push not-production <origin> --remove` commands, then `nowsync install --rollback` again.

Symptom: `another nowsync is changing the settings`

Cause: Another command kept `config.json.lock` for five seconds. The file itself can stay; only a running program locks it.

Fix: Try again. If it stays, end the other `nowsync` command.

Symptom: `the running service has version X, this program Y`. Next: `nowsync stop`.

Cause: An older or different binary is still running.

Fix: Stop it. The next command starts the program you just ran.

Symptom: `no browser can start nowsync`. Next: `nowsync host install --browser all --extension-id ID`.

Cause: No browser registration points at this program.

Fix: Load the extension, copy its id from the extensions page, and run that command.

Symptom: `<browser> starts another copy of nowsync`. State `outdated`.

Cause: The registration points at a different nowsync.

Fix: `nowsync host install --browser <browser>`.

Symptom: `another program owns the <browser> registration at <path>`. State `foreign`.

Cause: That manifest is not NowSync's. Install never changes it.

Fix: Remove it yourself only if you do not need that other program. Then `nowsync host install --browser <browser>`.

Symptom: `no browser is connected`.

Cause: The extension is not talking to the service.

Fix: Turn the extension on, reload it, and open the browser.

Symptom: `the browser is connected, but to no instance`.

Cause: No origin has been connected.

Fix: Open the instance and click Connect.

Symptom: `<origin>: <reason>`.

Cause: That connected instance failed the check doctor just made. The reason is the sentence the command prints for that failure.

Fix: Do what that sentence says.

Symptom: `the program for neovim is missing` or the same for vscode or emacs.

Cause: `editor.neovim`, `editor.vscode` or `editor.emacs` points at a file that is gone.

Fix: `nowsync config set editor.<name> <program> {file}`, or set the key with no value to clear it.

Symptom: `no editor is connected or configured`.

Cause: No editor is connected, and none has a start command.

Fix: Start the editor plugin, or set `editor.neovim`, `editor.vscode` or `editor.emacs`.

Symptom: `the workspace <path> is not a writable folder`.

Cause: The workspace path is not a folder this user can write.

Fix: Fix its permissions, or `nowsync config set workspace <folder>` with an absolute path.

Symptom: `cannot list jobs`. Next: check the service version.

Cause: Doctor was saving a trace and the running service has no job list.

Fix: `nowsync stop` and run doctor with the newer program.

Symptom: `cannot create trace file, choose a new writable file`.

Cause: `nowsync doctor --trace FILE` only creates a new file. It does not replace one.

Fix: Pick a path that does not exist yet, in a folder you can write.

A trace file has counts and versions only. It has no script text, names or paths.

## Install, update, rollback, uninstall

Symptom: `this package is for <system> and this computer is <other>; nothing was changed`.

Cause: The binary was built for another operating system or processor.

Fix: Use the zip whose name contains the second system, such as `linux-amd64` or `darwin-arm64`.

Symptom: `cannot write in <folder>`.

Cause: The program folder is not writable.

Fix: Fix that folder, or choose another `NOWSYNC_ROOT` that you own.

Symptom: `no supported browser was found; name one with --browser`.

Cause: Install looks for Chrome, Brave, Chromium and Edge, and found none of them.

Fix: `nowsync install --browser chrome` (or brave, chromium, edge), after that browser has been run once so its folder exists.

Symptom: `another program owns the <browser> registration at <path>; it was left alone`.

Cause: Same as the foreign registration above. The program itself was still installed. Exit code 1.

Fix: Leave that registration if you need the other program. NowSync's files are installed. The browser will not start NowSync until that registration is yours.

Symptom: `<browser>: the installed program could not register itself`.

Cause: The copied program failed when asked to register the host.

Fix: Run `nowsync host install --browser <browser> --extension-id <id>` with the new program's full path and read its error.

Symptom: `the service of the earlier program may still run`.

Cause: Something started the old service again during the replacement.

Fix: `nowsync stop`.

Symptom: `This version is older than <version>, which it replaced`.

Cause: You installed an older numbered version over a newer one.

Fix: Run `nowsync doctor`. If the older program cannot open the upgraded queue, return to the newer build. Rolling back the program does not downgrade the queue.

Symptom: `the replacement does not start or reports another version`. The rest of the line says the previous program was put back, or that it is at a path you must restore, or that the new file was removed, or that you must delete it yourself.

Cause: After the copy, the new program did not run or did not report the version that was installed. An unsigned file blocked by the system does this.

Fix: If the previous program was put back, you are still on that one. Allow the new file only if you trust it, then install again. If the line names a leftover path, that file is the previous program.

Symptom: `nowsync was updated, but the program before it could not be kept`.

Cause: The new program is in place. The previous file could not be saved beside it.

Fix: Keep the zip you installed from. `nowsync install --rollback` needs that previous file.

Symptom: `cannot replace <program>`.

Cause: The old file could not be moved aside. On Windows a running program cannot be replaced.

Fix: `nowsync stop`, close browsers and editors, and install again. If a `nowsync-old-*.exe` remains, the next update deletes it. `nowsync install --repair` fixes a program that was left half-replaced.

Symptom: `this program itself was changed; run install --repair with a nowsync that you downloaded`.

Cause: Repair was asked to replace the installed program with itself, and that file no longer matches what was installed.

Fix: Run repair from an unpacked zip, not from the installed copy.

Symptom: `there is no unchanged earlier program in <folder>`.

Cause: `--rollback` found no previous program that still matches `install.json`.

Fix: Install a trusted build that supports your queue schema.

Symptom: `an extension ID has 32 letters from a to p`.

Cause: `--extension-id` is the wrong length or uses other characters.

Fix: Copy the id from the browser's extensions page. The unpacked development build has `fkkjlbnipecgbggiglbjmjhidjjemmgp`.

Symptom: `--extension-id is required for the first installation; copy the ID from the browser's extensions page`.

Cause: Nothing is registered yet, and no id was given. `nowsync install` fills in the development id. `host install` does not, the first time.

Fix: Pass `--extension-id`.

Symptom: `another program owns <path>; remove it first if you do not need it`.

Cause: `host install` will not overwrite a foreign manifest.

Fix: Remove that file yourself only if you do not need it. Then install again.

Symptom: `cannot write <path>`, `cannot register the host in the Windows registry`, `cannot remove <path>`, or `cannot remove the host from the Windows registry`.

Cause: The manifest file or the per-user registry key could not be changed.

Fix: Check that the folder is yours. On Windows, retry; the key is under the current user, not the machine.

Symptom: `this extension is not registered; run nowsync host status --browser all`.

Cause: The browser started the host with an extension id that is not in the manifest. You do not run `native-host` yourself.

Fix: `nowsync host status --browser all`, then `nowsync host install` with the id the extensions page shows. Reload the extension.

Symptom: uninstall says `nothing was removed` and names a job that `may still change or have changed the instance`. Exit code 9. Or `the jobs cannot be checked`.

Cause: A job is `dispatching`, `verifying` or `unknown`, or the queue could not be read. Uninstall will not remove the program while an update might be in flight.

Fix: `nowsync job reconcile <id>`, then uninstall. `--force` skips the check and still does not delete the job.

Symptom: `not installed`.

Cause: There was no program folder and no registration that starts this copy.

Fix: Nothing to remove. The workspace, queue and settings are still where the command prints them.

Symptom: `Left alone, belongs to another program`.

Cause: That browser registration is not NowSync's.

Fix: Leave it.

Symptom: `Left alone, changed since it was installed or cannot be removed`.

Cause: The program file does not match `install.json`, or it could not be deleted. Exit code 1.

Fix: Delete that file yourself if you are sure it is the copy you want gone.

Symptom: `Still running, delete it later` and a path in the temporary folder.

Cause: On Windows the running uninstaller cannot delete itself, so it was moved.

Fix: After the command has exited, delete that file.

## Push

Read the review before you answer `y`. It names the instance, user, scope, update set, revision and whether NowSync treats the instance as production, then a diff. Characters that can hide or reorder text are shown as codes, such as `<U+001B>`. Any answer other than `y` sends nothing and exits with 9. `nowsync push enable` does the same.

Exit code 0 means the job is `verified`. Exit code 9 means the job that came back is not `verified`, or you did not answer `y`. A review that cannot be printed exits with 1, and nothing is sent. If the stage, the review, or the commit fails, the exit code is 1, 4, 5, 6, 7 or 8. It is 9 only when that failure is the service refusing the request. The message is the reason.

| State | Meaning |
|---|---|
| verified | The text matched, the revision moved by one, and the update set has an entry attributable to this push. Value is `matched` and capture is `proven`. |
| saved | The instance has the text. The update-set entry was not proven. This is not verified. |
| unknown | Delivery or verification is uncertain. Check the job instead of repeating the push. |
| rejected | `not_sent` and `update_rejected` mean the update never went out. Fix the reported cause before pushing again. `not_saved` means the check found the record unchanged. |
| abandoned | You stopped checking an uncertain push. It might still arrive. |
| held | Nothing was sent. The problem on the job line names the reason. |
| conflict | The instance has different text, or the record changed after the review. The value line says whether anything was sent. |

`nowsync job reconcile <id>` checks the instance without resending. Use it for an unknown job or an interrupted send or verification. Matching text can be confirmed immediately. If the answer to the push was lost and the instance does not have its text, the job stays unknown until 120 seconds after the send, also when somebody changed the record since. After that an unchanged record gives `rejected` with `not_saved`, and any other one `conflict`. An unreadable record or a revision older than the one the instance confirmed still leaves the result unknown, even after that wait.

The job line names the problem, for example `production`, `wrong_scope`, `default_set`, `unsaved_edits` or `delivery_unknown`. Do what the sentence on screen says. `production` means that the production check blocked the push: NowSync treats the instance as production, or that decision or your mark is not the same as in the review. Only for a known development or test instance, such as a clone, run `nowsync push not-production <origin>` in a terminal. If you did that and an editor still says `production`, update the editor package. If the mark or the answer of a browser changed after the review, review again. The current update set must be in progress and must not be Default. The application scope must be the record's scope. Save the file before you push. Saving does not push. If the commit fails, the command also prints `Check job <id> before another push.` Look at that job before you send the record again.

Use an in-progress update set. NowSync blocks a set marked as default even if renamed, and any set named `Default` (ignoring case and surrounding spaces). It checks at review and again before sending. A missing or unreadable `is_default` flag blocks approval (`default_set_unknown`); the old `defaultSet` setting cannot override this. Update and reload the browser extension first: older extensions omit the flag. If it is still missing, check whether your account can read `sys_update_set.is_default`. `set_scope_unknown` means that NowSync could not read which application the set belongs to. Push again. If it stays, check that the set has an application and that your account can read `sys_update_set.application` and that `sys_scope` record. After a scope or set change, review again.

`too_large` can mean the encoded update exceeds the 1 MiB message limit, even if the file itself is smaller. The review stops before sending.

### Recover a job or free queue space

`nowsync job export <id> <new-file>` saves the proposed text without changing the job, even during review or while the outcome is unknown. It works in any state that still has text. `no_text` means the snapshot is gone.

`nowsync job cancel <id>` ends an unsent review. If the workspace file contains the exact proposed text, the job becomes discarded. Otherwise it stays held so you can export it. A history entry is not enough because it expires.

If reconciliation cannot settle the result, `nowsync job abandon <id>` asks for confirmation (`--yes` skips the prompt). It releases the record for a new review and keeps the job text. **It does not cancel or undo the update.** The change may already be on the instance or arrive later. Check the record before pushing again; a new push reads it first.

After you abandon a push, or a push without an answer ended as a conflict, a new push of the same file ends with `stale_base` until you decide, also when the instance shows no change. Check the record, then run `nowsync conflict <file> --keep local` or `--keep remote`. An editor may say that there is no conflict; use the terminal then.

If `refresh`, `diff` and `conflict` all answer `stale_base`, NowSync has already seen another text of this field at the same or a later revision, and the browser now returns an older or contradictory one. Reload the ServiceNow page and try again. If the text was changed back on the instance without a new revision, for example by a script, this lasts until the next saved change of the record raises the revision. If the instance was restored or cloned over, its revision stays behind: copy your text elsewhere, set another workspace folder and open the field there.

`queue_full` means the next edit would exceed the limit. The 64 MiB queue limit counts the proposed and previous texts of all jobs except verified, saved and discarded ones. Held, conflict, rejected and abandoned jobs count until discarded. Run `nowsync jobs`, then save and discard jobs you no longer need:

```text
nowsync job discard <id> --export <new-file>
```

`--export` writes a new file and will not replace one that exists. The job is discarded only after that write succeeds.

Exporting or abandoning alone does not free space. Discard clears the proposed text, not the previous text or separate field copies. At startup, the service removes verified, saved and discarded jobs last updated more than 30 days ago. It keeps the highest job id to prevent reuse, but clears both texts if that row qualifies for cleanup. No other state expires by age. Keep `queue.db.backup-*` private: cleanup does not erase their contents. Do not delete `queue.db` to make room.

## The sentence on screen

The popup, Neovim, VS Code and Emacs use their own words for the same result. Follow the sentence you see. When it tells you to run `nowsync doctor`, or when the service will not start, do that.

A Neovim connection that cannot find the program says `the program nowsync was not found. Install nowsync, or set cmd to its full path`. `:NowSyncLocal pull` stops at `the program nowsync was not found`. Those are not the same sentence. `:checkhealth nowsync_client` says `<program> was not found. Install nowsync or configure cmd.` Set `cmd` to the full path, or put the right program first on PATH.

The popup prints its own sentence. Connect and Open in editor need the service. The Script Include preview does not, and neither do the four record actions: copy the sys_id, the link or the query `sys_id=<id>`, and open that table's list. If the popup shows a `nowsync host install` command, run it, then `nowsync doctor`.

A wrong command line prints the usage and exits with 2. `nowsync help`.

## Settings

`nowsync config list` prints every setting and the path of the settings file. The keys are `default-editor`, `editor.neovim`, `editor.vscode`, `editor.emacs` and `workspace`. `nowsync config set <key>` with no value returns that setting to its default. The default editor is `ask`, which does not start an editor.

Symptom: `unknown setting; use default-editor, editor.neovim, editor.vscode, editor.emacs, workspace`. Exit code 2.

Cause: `config set` or `config get` was given another key.

Fix: Use one of those four keys.

Symptom: `default-editor must be neovim, vscode, emacs, ask or none`.

Cause: The value is not one of those words.

Fix: Set one of them.

Symptom: `workspace must be an absolute path`.

Cause: The path is relative, or it contains a control character.

Fix: Pass a full path.

Symptom: `only neovim, vscode and emacs can be configured`.

Cause: The settings file names another editor.

Fix: Correct `config.json`, or delete the `editors` entry.

Symptom: `editor.<name> must start with the absolute path of a program`.

Cause: The command is empty or the program is not a full path.

Fix: `nowsync config set editor.neovim nvim {file}` looks the name up and stores the full path. If lookup fails the error is `program not found`.

Symptom: `editor.<name> must be a program, not a batch file; for VS Code use Code.exe`.

Cause: The program path ends in `.bat` or `.cmd`. On Windows those files would interpret the arguments.

Fix: Point at `Code.exe`, not `code.cmd`.

Symptom: `<key> takes one value`.

Cause: `default-editor` and `workspace` take a single value. An editor command may take many.

Fix: Pass one value for those two keys.

Symptom: `cannot write <config path>`.

Cause: The settings file or its folder is not writable.

Fix: Fix the permissions of that folder.

## Exit codes

| Code | What it means |
|---|---|
| 0 | Success. Status of a stopped or starting service is also 0. `nowsync stop` with nothing running is 0. Diff with no difference is 0. Push is 0 only when the job is verified. |
| 1 | The request failed, or a push review could not be printed. Also: diff found a difference, refresh kept local edits, a pull did not open every field, doctor found problems, install found problems, uninstall left a changed file. |
| 2 | The command line was wrong. The usage is printed. |
| 3 | Already running. |
| 4 | Permission refused. |
| 5 | The protocol does not match. Update the older side. |
| 6 | The service did not start, or the wait timed out. |
| 7 | The database could not be opened. |
| 8 | That job does not exist. |
| 9 | You did not answer `y`, the service refused the request, or a push job is not verified. A failed stage, review or commit is not 9 unless that failure is a refusal. Diff uses 9 when the read itself fails. Uninstall uses 9 while a push may still be in flight. |
