# Qualification for the public beta

This table lists every public beta gate of [ROADMAP.md](ROADMAP.md) with the test that proves it, or what is still needed.

- **Automated**: a test in this repository fails when the property is lost. It uses fictional data, a fake browser and temporary folders.
- **Partly**: a test covers the part that is named; the rest is not proven.
- **Not proven**: needs a real machine, browser, editor or instance, or a test that does not exist yet.

An automated result says nothing about ServiceNow itself, Chrome, or a packaged editor. Go tests are in `internal/` and `cmd/nowsync/`; run them with
`go test ./...`. CI is configured to run them on Linux, Windows and macOS. While this table was written they ran on Linux only, so results for the
other two systems have to be read from CI.

## Clean-machine matrix

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Windows 11 x64, Ubuntu LTS x64, Arch family x64, macOS arm64 and Intel | Not proven | A clean installation of each, with the exact OS, browser, editor and build versions recorded |
| Chrome stable with packaged VS Code and Neovim on every target | Not proven | The same machines. `TestEndToEnd` uses the real `nowsync` program, but a fake browser and a fake editor |
| Clean install, uninstall, reinstallation | Partly | `scripts/qualify/windows.ps1` passed as a standard user in a clean Windows 11 x64 VM (26300.9457), including Edge registration, stop, repair and retained queue. Checksum files and a second account (folder and pipe refused) passed on 97ba2d2. Other systems pending. |
| Upgrade with queued work | Partly | `TestKillDuringMigration` upgrades every earlier queue schema with a waiting edit, `TestUpgrade` checks the backup. An upgrade from a released package is not proven |
| Crash recovery | Partly | Killed processes: see data fidelity. Power loss is not proven: it needs a machine that is really switched off |
| Lock screen, suspend | Not proven | Real machines, with an open push during suspend |
| Rollback | Partly | The Windows VM swapped binaries built from the same source with test labels 0.1.0 and 0.2.0. This does not prove schema downgrade. An older program refuses a newer queue (`TestFuture`, `TestKill/future`); switch back to the compatible build rather than losing newer edits. |

## Data fidelity

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Empty and missing are different | Automated | `TestEmptyIsNotMissing`, `TestExactPush` (to and from empty), `TestChangedSinceReview/field_hidden`, `TestUnavailableField` |
| CRLF, LF, no final newline, Unicode | Automated | `TestExactTexts` (disk), `TestExactPush` (disk to the update request, and history). What an instance does with these texts is not proven |
| Case collisions | Automated | `TestCollisions`, `TestProjectionCollision`, `TestSameDisplayName`. The branch of `TestSaveAsIsAnotherFile` for a disk that ignores case runs only on such a disk |
| Same display name | Automated | `TestSameDisplayName` |
| Long paths | Automated | `TestLongPath` (over 400 characters). Whether each editor opens such a path is not proven |
| Reserved Windows names | Automated | `TestSafeNames`, `TestReservedNames` |
| Locked files | Automated | `TestLockedFile`, `TestLockedFirstWrite`, `TestStageLockedFile` with file permissions on Linux and macOS; `TestFileInUse` with an unshared handle on Windows. Delays by virus scanners are not proven |
| Save As | Partly | `TestSaveAsIsAnotherFile` for the service, "local save and rename" for Neovim, VS Code headless tests for copy identity and Push. `tests/editor/trusted.js` exercises Save As, record lookup and Push refusal in a real VS Code on Linux. Other systems need a CI run |
| Kill before and after each state transition | Automated | `TestKillAtEveryTransition` kills a real process inside the transaction and after the commit. `TestKill` does it for staging and during the send |
| Kill during recovery, cleanup and migration | Automated | `TestKillDuringRecovery`, `TestKillDuringClean`, `TestKillDuringMigration`. `TestKillDuringBackup` kills the process with a truncated temporary copy before publication, then checks the next backup and queued text after restart |
| Kill between file and queue | Automated | `TestCrash`, `TestCrashWhileReplacingAnEdit` (the process is simulated, the files and the queue are real) |
| SQLite integrity | Automated | `integrity_check` and `foreign_key_check` after every kill above |
| Every acknowledged text is recoverable | Partly | The tests above find it in the queue after every kill. `TestCancelNeverEndsASentJob` exports a rejected edit through `job.export`. The 30-day cleanup still applies (`TestCleanedRejectedText`). `TestDeclinedPushEnds`, `TestDeclinedPushFoundInHistory` and `TestDeclinedPushKeepsTheOnlyCopy` check that cancellation of an unsent edit requires an exact copy on disk or in that field’s retained history to discard it |
| A full or failing disk never acknowledges | Automated | `TestFull`, `TestFailedCommit`, `TestDispatchCommitFailure`, `TestQueueFailsAfterTheUpdate` |

## Multi-editor

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Dirty file and a browser click | Automated | `TestOpenInEditor`, `TestRefresh`, `TestUnsavedEditor`, `TestEditDuringWrite` |
| Both clients on the same base | Automated | `TestTwoEditorsOneBase`. Two real editors on one file are not proven |
| Delayed responses | Automated | `TestDeadlineAndLateReply`, `TestRefresh` (an editor that does not answer) |
| Duplicate and reordered messages | Automated | `TestReorderedReads`, `TestDuplicateAndReorderedReplies` (replies that nobody waits for), `TestStage` and `TestStageDisk` (repeated submission) |
| Multiple windows | Partly | `TestNearestEditor` and headless VS Code tests for independent dirty state. `tests/editor/pair.js` checks single-window delivery, refresh from the clean window and a second browser open with an unsaved edit, in two real windows on Linux. Other systems need a CI run |
| Launch while offline | Partly | `TestLaunch`, `TestLaunchedEditor`, `TestPendingOpenExpires`, `TestRestartBeforeClaim`. Not proven with a packaged editor |
| One action yields at most one dispatch | Automated | `TestCommitTwice`, `TestLostAfterSave`, `TestKillAtEveryTransition`, `TestUnknownBlocksTheRecord` |
| Never discard either version | Automated | `TestTwoEditorsOneBase`, `TestReadBack`, `TestResolveReviewed`, `TestLocalChanges` |

## Security

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Second OS account denied | Partly | `TestPrivateEndpoint` and `TestPeer` check the folder mode and the comparison of user IDs. A connection from a real second account is not proven on any system |
| Unknown extension | Partly | `TestAllows`, `TestHostRefusesStrangers`. Not proven with an extension in Chrome |
| Remote pipe client | Not proven | A second Windows machine that tries to open the pipe |
| Untrusted workspace | Partly | `tests/extension.test.mjs` checks the VS Code activation guard, process starts and commands headlessly. `tests/editor/untrusted.js` checks the installed VSIX in Restricted Mode and directly exercises activation in that workspace; it passed on Linux. Other systems need a CI run |
| Expired principal | Automated | `TestChangedSinceReview` (user, signed out), `TestTwoBrowsers`. Not proven with a session that really expires |
| Wrong origin | Automated | `TestUntrustedReplies`, `TestOtherOrigin`, `TestUnavailableField` |
| Stale review | Automated | `TestStaleReview`, `TestExpiredReview`, `TestChangedSinceReview` |
| Blocked field | Automated | `TestCatalogRefusesOthers`, `TestKinds` |
| Production target | Automated | `TestCatalogPushStaysOff`, `TestChangedSinceReview/production`. Whether a real production instance is recognised is not proven |
| Redaction in diagnostics | Automated | `TestEndToEnd` (doctor and refresh), `TestRedactedStartupFailure`, `TestProviderRedaction` |
| Backup privacy | Partly | Backups contain script text. `TestStatusBackups` checks the warning and file name. `TestKillDuringBackup` checks Unix mode 0600. `TestUpgradeRetainsTwoBackups`, `TestFailedUpgradeKeepsEveryBackup` and `TestDamagedQueueKeepsEveryBackup` cover retention and failed checks. Windows ACL enforcement and access by a second account remain unproven |
| Redaction in exported traces | Automated | `TestTraceRedaction` fills nested report and job strings with private markers and checks the exported counts. `TestDoctorTrace` checks JSON output on service failure and refusal to replace a file |

## Provider

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Read denial is not blank data | Automated | `TestAccess`, `TestUnavailableField`, and "read: missing, hidden and denied differ" in the extension |
| Server normalization | Automated | `TestReadBack/normalized`: a conflict, with both texts kept |
| Lost response after the save | Automated | `TestLostAfterSave`: browser gone, caller gone, error instead of an answer, service restarted |
| Silent field omission | Automated | `TestReadBack/left_out` |
| Update set, scope or user changes between review and commit | Automated | `TestChangedSinceReview`, and "update: another update set is refused before anything is sent" in the extension |
| Concurrent edits | Automated | `TestChangedSinceReview/revision` before the update, `TestReadBack/concurrent_edit` after it. An edit between the last check and the update is found afterwards, not prevented: see [BROWSER_PROVIDER.md](BROWSER_PROVIDER.md) |
| Partial batch failure | Partly | `TestPullNamesEveryFailure`, `TestScopeListProblems` for reads. There is no batch push |
| No automatic replay | Automated | `TestLostAfterSave`, `TestKillAtEveryTransition`, and "a lost reply is not sent again" in the extension |
| Independent proof for the shipped provider | Partly | On 2026-12-26 build 97ba2d2 was checked in Brave on Linux against a personal developer instance, with one throwaway Script Include. Four pushes (two from the CLI, one each from Neovim 0.13.0 and VS Code 1.150.0) raised the record revision by one each and were captured in the update set, read back with separate REST calls. The Default set, an outdated extension and a changed record stopped the push. Not proven: a second session, an account without the admin role, another table than Script Include, and a lost reply |

### Live check: four more script fields (open)

Use throwaway records in a non-Default, in-progress set in the same scope. These are starting values, not proof of the instance's mandatory fields. Keep the existing functions. Review and push one comment at a time.

| Field | Throwaway record | Add | Read back: record and expected `sys_update_xml.name` |
|---|---|---|---|
| `sp_widget.client_script` | Unused widget: unique `name`, `data_table=sp_instance` (default), client and link functions | `/* client */` | All five fields; `sp_widget_<id>` |
| `sp_widget.link` | Same widget, refreshed after the first push | `/* link */` | All five fields; same `sp_widget_<id>` entry |
| `sys_ui_action.script` | Inactive action: unique `name`, `table=incident`, script | `/* action */` | Action script; `sys_ui_action_<id>` |
| `catalog_script_client.script` | Inactive script: unique `name`, `type=onLoad`, `applies_to=item`, `cat_item` pointing to a test item, `function onLoad() {}` | `/* catalog */` | Catalog script; `catalog_script_client_<id>` (check parent below) |

Before and after each push, read the record by `sys_id` and the set's `sys_update_xml` rows whose `name` ends in that ID. Compare `sys_class_name` and `sys_update_name` on the record with the entry's `name`. Check `update_set`, `sys_id`, `sys_mod_count`, `sys_updated_on` and `sys_updated_by` on the entry. Expect one record revision, only the reviewed field changed, and a new entry or a higher entry revision.

Capture looks for `<reviewed table>_<id>`. The docs do not settle whether a catalog script uses the child name or `sys_script_client_<id>`. Record the actual name. A parent entry alone is not proof under the current check.

## Performance

| Gate | Status | Evidence, or what is needed |
|---|---|---|
| Cold and warm p50 and p95, memory, recovery duration | Not proven | Measurements on the reference hardware against the budgets in [ARCHITECTURE.md](ARCHITECTURE.md) |
| Queue depth | Partly | `TestLongQueue`: 3000 waiting edits are listed in one message with room for as many again. `TestLimit*`: at most 64 MiB of unfinished text. `TestResume`: at most 1024 events. `TestHistoryStaysBounded`: 50 versions per field. The number of jobs has no limit of its own; a list over 8 MiB is refused as `too_large` |
| Large scope | Partly | `TestLargeScope`: 15000 fields, pages of at most 1000 records, one request at a time. `TestPullReadsFourAtATime`. The budget of 10000 files is not proven |
| Bounded work per client | Automated | `TestBusy`, `TestCallLimit`, `TestLimits` |
| 50 concurrent launches, 1000 duplicate events | Partly | `TestFiftyLaunches` checks one queue owner, 49 lock refusals and 50 handshakes over in-memory connections. `TestDuplicateEvents` repeats one stage 1000 times and checks one notification and one outbox entry per transition. `TestBinary/fifty` still needs a passing run with real local IPC |
| Upgrade tests cover one prior supported client | Partly | `TestMajorOnTheWire`, `TestNewerMinorHello`, `TestBinary/protocol-1.0`. A released older client is not proven, because none has been released |
| No unresolved data loss, wrong target, credential disclosure or false success | Not proven | A review of open issues at release time |

### Running the performance harness

Run from a short, writable checkout on an idle reference SSD machine with the Go toolchain and dependencies already cached. Use a private temporary `NOWSYNC_ROOT` for the invoking shell command. The harness creates its own private directories under the checkout, builds `cmd/nowsync` offline with `-p 2` and removes its children and directories after each run. Local IPC must be allowed.

```sh
go test -p 2 -count=1 -timeout 0 -v -run '^TestBudgets$' ./internal/perf -args -budget-rounds=1
```

Increase the round count for repeated independent samples, especially for recovery and queue listing (one each per round). Ordinary `go test -p 2 ./internal/perf` exercises the same path with six files, two launches, two retries and three queued edits. No measurement here qualifies a release.

The table and the single JSON line after `JSON` give sample counts, nearest-rank p50 and p95, maxima, OS, CPU architecture and logical count, Go version and Git HEAD (unknown without Git metadata). Record checkout changes and hardware separately. Times are in milliseconds. Keep the full output and check the test exit status.

| Sample | Boundary and checks per full round |
|---|---|
| Cold | Three fresh roots. Start a foreground daemon, probe readiness, register the simulated browser and both editors, deliver the first open and check the file. Excludes build and host installation. OS caches stay intact. |
| Projection | 10,000 distinct records including the first opens, distributed round-robin over three running daemons. Time each browser request through a delivered, newly created projection. Alternate Neovim and VS Code. All roots use only `https://acmedev.service-now.com`. This cannot exercise three origin identities sharing one daemon. |
| Warm and provider fixture | Reopen an existing record 20 times per root. Compare the interval from sending the read response through open acknowledgement with the 250 ms p95 target. The fixture row times callback handling through response write for every read. It cannot measure real provider latency or editor rendering. |
| 100 KiB stage | 20 distinct UTF-8 snapshots over the editor proxy, from request encoding to a staged job acknowledgement. Compare p95 with 100 ms. |
| Duplicate and offline stage | Restart without a browser. Time each of 1,000 distinct small edits on one projection. Retry the first operation 1,000 times, timing each retry and checking one job ID, notification and outbox transition. This models duplicate submissions as in `TestDuplicateEvents`. It does not inject duplicate server notifications into real editors. |
| Queue list and recovery | List and validate all 1,000 staged IDs. Separately time a hard kill through restart, readiness, editor registration and verification of the same waiting IDs. No in-flight remote writes. |
| Launch | Release 50 foreground daemon attempts together against a stopped root. Time each through its own passive CLI status handshake. Require one owner and 49 lock refusals. This isolates ownership and startup from the detached `status --start` path covered by `TestBinary/fifty`. |
| Resident memory | Sample daemon RSS in KiB after warm opens on each root and after filling the queue. Linux uses per-PID `VmRSS` in procfs. Other systems or unavailable counters report unsupported. The maximum covers these snapshots only. |
