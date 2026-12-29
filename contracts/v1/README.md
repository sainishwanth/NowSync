# NowSync local protocol, version 1

JSON-RPC 2.0 between the local service and its clients: the browser extension, the editors and the `nowsync` command.
`schema.json` is authoritative. `types.ts` and `internal/protocol/types_gen.go` are generated from it with `go generate ./internal/contractgen`.
`fixtures/messages.json` holds valid and invalid example messages that every client can test against.

## Transport

| Client | How it connects | Framing | Largest message |
|---|---|---|---|
| Browser extension | `chrome.runtime.connectNative("com.nowsync.host")` | Chrome native messaging | browser to service 8 MiB, service to browser 1 MiB |
| Editor | child process `nowsync connect` | one JSON message per line on stdin and stdout | 8 MiB |
| Command line | the private local socket or named pipe | 4-byte big-endian length | 8 MiB |

`nowsync connect` and the native host start the service when it is not running. They exit when either side closes; a client reconnects by starting
again and must then repeat `session.hello` and its registrations. Diagnostics go to stderr only and never contain message content.

A message over the limit never closes the connection. The side that waits for it gets a `too_large` error instead.

## Sessions run both ways

- The first message must be `session.hello`. Nothing else is accepted before it.
- After that **both sides may send requests at any time**. A message with `method` is a request; a message with `result` or `error` is a reply.
- Each side numbers its own requests. The service uses `"s1"`, `"s2"`, …; a client may use the same values without a clash.
- Replies can arrive in another order than the requests. Match them by `id`.
- Keep answering while your own request is open. During `field.open` the service sends `provider.read` to the same browser, and during
  `field.refresh` it sends `editor.state` to the same editor. A client that waits without reading blocks itself until the deadline.
- The service waits a limited time for a reply (see the table). A late reply is ignored. There is no cancel message.
- The service runs at most 8 field operations per session and has at most 16 open requests to one client. Beyond that the caller gets `busy`.
- When a client disconnects, everything waiting for it ends at once with `provider_disconnected`. When the caller disconnects, its work is cancelled.

Reject unknown members in requests. Ignore unknown members in replies.

## Hello

`wanted` lists what the client uses, including the requests it can **answer**. The reply says what is enabled and why something is not.
A client may use only enabled operations. Capability versions are all `1`.

The browser extension separates what it wants into *needed* and *optional* operations; the message does not show which is which.
Without a needed one it ends the session and asks for a newer service. Without an optional one the session goes on and only that
operation is off: a request for it is answered with `method_not_found`. Each connection starts again from its own `hello`.
The other way round, an extension that does not know an operation answers `method_not_found`. The service reports
`provider_outdated` for that operation only. Of the operations of `browser` below, `provider.reviewPage` and `provider.find` are optional. All others are needed.

| Kind | Wants |
|---|---|
| `browser` | `provider.register`, `provider.read`, `provider.identity`, `provider.update`, `provider.capture`, `provider.scope`, `provider.list`, `provider.updates`, `field.open`, and as options `provider.reviewPage` and `provider.find` |
| `neovim`, `vscode` | Additionally `script.origins` and `script.find`, both optional |
| `neovim`, `vscode`, `emacs` | `editor.register`, `editor.open`, `editor.state`, `field.open`, `field.refresh`, `field.diff`, `workspace.resolve` |
| `cli` | `script.find`, `field.open`, `field.refresh`, `field.diff`, `field.compare`, `scope.list`, `workspace.resolve`, `service.inspect`, `service.stop`, `job.export`, `job.discard`, `job.abandon` |

`session.hello`, `job.inspect` and `events.resume` are available to every kind. Every kind but `browser` can also use `report.updates`, `review.list`, `push.status`, `edit.stage`,
`edit.review`, `edit.commit`, `edit.cancel`, `job.list`, `job.reconcile`, `history.list`, `history.read` and `conflict.resolve`, and the capabilities `push.not-production` and `push.record-moved`. Editors can receive `job.changed`. Editors may also ask for `editor.context` and `context.changed` (both optional). An operation that belongs to another kind is answered with
`unsupported`. In particular a browser cannot read local files: `field.diff` and `workspace.resolve` are refused.

### push.not-production

This is not an operation. A client asks for it in `wanted` to promise that every review of a push (`edit.review`, not `review.list`) shows `notProductionSince`: "NowSync treats
this instance as production. You marked it as not production on <date>." The user makes this statement in a terminal, for one origin. No message can make it.

- `production` of an instance is what that browser concluded: the property says so, or it could not be read. In `edit.review` it is true when
  any connected browser says so now, for any account. A browser that fails to answer does not count with what it said earlier.
  One that answers for another account than it registered counts as production until it has registered the new account.
- In `edit.review`, `notProductionSince` is present only when the statement outweighs `production`.
  A client refuses a review with `production: true` and no date.
- A session without this capability gets the problem `production` at review and at commit, as before. So older clients cannot push there.
- At commit the statement, compared as the exact stored text, and the need for it must be the same as in the review. Otherwise the job is `held`
  with `production`. That is also so when the instance no longer counts as production.
- Right before `provider.update` the service reads the clock and the settings again: the review is still valid, push is enabled, the
  statement is the same. For a push without a statement, no browser that registered after the others were asked says `production`.
  If not, the job is `held`, or `rejected` with `not_sent` and the reason if it was already `dispatching`.
  Once the request is handed to the connection of the browser, nothing calls it back.
- `push.status` gives the date to every client that asks. It does not mean that push is enabled.
- A browser is never offered this capability and does not decide about it, so an older extension works with a marked instance too.
  There is no version check for it. The extension keeps sending its own `production`.

### push.record-moved

This is not an operation either. A client asks for it to promise that every review with `recordMoved` says in one line that the record changed,
with both revisions, and that this field on the instance matches the base exactly. All fields of a record share one revision, so a push of one field
or a change of another one by somebody else moves it.

- `recordMoved` is present when the instance still has exactly the base text of the edit and only the revision is newer. The text can also have been
  changed and changed back in between; that makes no difference.
  `fromRevision` is the revision that the edit was based on, `remoteRevision` the one just read. `updatedOn` (UTC) and `updatedBy` name the last
  change of the record, if that read gave them; there may have been others before it.
- It is no reason to stop. Without other `preconditions` the review can be approved. The job and the file are then based on `remoteRevision`,
  also when the user cancels, so a later review does not repeat the line. A blocked review changes neither.
- `edit.commit` accepts nothing of this kind: revision, text, user, scope and update set must be those of the review, or the job ends as
  `conflict` or `held`. The browser compares the revision once more right before its PATCH.
- Any doubt stays `stale_base`: another text, also one that equals the local text or differs only in line ends; an older revision, which can come from
  a cache or a restored instance; a read that contradicts another text which the service has seen and nobody has decided about; and an
  earlier push of this field whose text can still arrive. It does not matter which operation saw the other text (`field.refresh`, `field.diff`,
  `edit.review`, `edit.commit`, `job.reconcile` or `conflict.resolve`), and a restart does not matter either. It ends with `conflict.resolve`, or with a
  newer revision that has the base text again.
- A push whose text can still arrive also stops a review at an unchanged revision, with `unresolved_push` while a push of the record is unknown and
  `stale_base` after `job.abandon`, or after `job.reconcile` ended it as `conflict` without an answer to the update. Only `conflict.resolve` ends this, or
  a read that finds the pushed text itself. After `job.discard` that text is gone, so then only `conflict.resolve` ends it, even when the same text
  appears. A push that certainly arrived does not stop a later review when the instance has the base text again.
- A session without this capability gets `stale_base` for a moved revision, as before. After `field.refresh` or `field.diff` it can push,
  because that was the last read. An older service does not know the capability and never sends `recordMoved`.
- A browser is never offered it, and an older extension works with it.

## Operations

### Client to service

| Operation | From | Input → output |
|---|---|---|
| `provider.register` | browser | Origin, user, session scope, update set, production flag → `connection`. Send it once per connected instance, and again whenever user, scope or update set changes: the newest registration replaces the previous one for that origin. If only scope or update set changed, the connection stays the same, but an approved push needs a new review. Leave `scope` or `updateSet` out when unknown; never guess. `updateSet.isDefault` is `is_default` of that set. Leave it out when it cannot be read: the push is then held with `default_set_unknown`. `scope` is the application of that set. When there is a set but its application cannot be read, leave `scope` out, also if a preference names one: the push is then held with `set_scope_unknown`. |
| `script.origins` | Neovim, VS Code | Empty object → distinct connected `origins` from registrations. No browser requests. |
| `script.find` | Neovim, VS Code, CLI | `origin`, `text` → origin, `matches`, `searched`, `unsearched`, `denied`, `missing`, `hidden`, `more`. Unknown tables are dropped and omitted known tables become `unsearched`. Each match has table, recordId, kind, optional name and scope, and `fields` with `field` and `writable` from the service. Writable means supported, not permission. |
| `field.open` | any | Origin, table, record, field, `preferredEditor` → file and route. Reads the record, writes the file, opens the editor. |
| `field.refresh` | editor, cli | Path → file state. Reads the record again and updates the file if nothing local would be lost. With local changes and an unchanged server text, the file is based on the new revision; its text and `local_changes` stay. A read that would forget a newer change found before is refused with `stale_base`. |
| `field.diff` | editor, cli | Path → `base`, `local` and `remote` text. Reads the record; writes no file. If the file is `modified` and the server still has its base text, the file is based on the new revision. If another operation on this field is running (`busy`), or the read is older than what the service knows (`stale_base`), it reads once more and then refuses. |
| `field.compare` | cli | Path and exactly one of `historyId` and `origin` → `local` and `other` text with the origin and revision of both. `historyId` reads a saved version without a browser and returns its `history` entry. `origin` reads the same table, record and field there; it never looks for another record. Writes nothing, and does not count as the review for `conflict.resolve`. |
| `scope.list` | cli | Origin and scope name → `fields` that can be opened, `skipped` tables that are not supported, and `problems`: supported tables whose records could not all be listed. Reads names only; writes nothing. It can take several reads, so allow minutes for a large scope. |
| `report.updates` | editor, cli | Origin → `user`, `updateSet` and `records` of the current update set, read again now. `hidden` counts the entries that the instance does not show to this user; `unnamed` counts entries that name no single record by sys_id, such as dictionary entries. `set_unknown` when no current update set can be seen. `list_changed` when entries came or went during two readings, by the same rule as in a [review](#review). Reads only; a page that fails fails the whole report. Allow minutes for a large set. |
| `review.list` | editor, cli | Origin and optional `updateSetId` (default: the current set, read again now) → `user`, `updateSet`, `entries`, `hidden`, `attention` and `overlaps`. See [Review](#review). `set_unknown` when there is no current set, or the instance does not show the one with this ID. `field_unavailable` with `access: "denied"` when the user may not read update sets, also when that is why no current set is known. `too_large` above 10,000 entries, or when the entries do not fit into one message. `list_changed` when entries came or went during two readings. Reads only, and never the payload; a page of the list that fails fails the whole review. Allow minutes for a large set. |
| `workspace.resolve` | editor, cli | Path → origin, table, record, field and whether the file differs from its base. After a push whose text did not become the base, a file with the old text is `modified` too, because the instance may have the pushed one. No network. |
| `editor.context` | editor | Origin → last known browser context and local settings. No network. See below. |
| `editor.register` | editor | Surface, actions, optional folder open in this editor → `sessionId`, `workspaceRoot`. Lasts as long as the connection. |
| `service.inspect` | cli | → version, browsers with their instances, editors. |
| `service.stop` | cli | → `stopping`. The service answers, then exits. |
| `job.inspect`, `events.resume` | any | Job state and changes since a cursor. |
| `job.export` | cli | Job → its text, in every state that still holds it. `no_text` after the text was discarded or cleaned up. |
| `job.abandon` | cli | Unknown job → `abandoned`. Only on the user's explicit decision, because the text may be on the instance or still arrive there. `value` stays what was last known, never `not_saved`. The job keeps its text. The record accepts pushes again, but the same file only after `conflict.resolve`. |
| `job.discard` | cli | Job → `discarded`. Held, conflict, rejected and abandoned jobs only. The text is removed from the job and overwritten in the database; older database backups may still hold it. |

When a user has several browsers on one instance, reads use the one that registered last. If it answers `not_signed_in`,
`tab_unavailable` or `method_not_found`, or disconnects, the service reads through another one of the same user. `edit.review` and
`edit.commit` never change the browser.

### Service to client

| Operation | To | Deadline | Input → output |
|---|---|---|---|
| `provider.read` | browser | 20 s | Origin, table, record, fields → raw values and evidence |
| `provider.identity` | browser | 5 s | Origin → the same shape as `provider.register`, read again now |
| `provider.scope` | browser | 20 s | Origin, scope name → `access`, and when present the scope and the number of records per table, unsupported tables included |
| `provider.list` | browser | 20 s | Origin, table, scope ID, offset, limit (at most 1000) → `access` and one page of record IDs and names, ordered by ID |
| `provider.updates` | browser | 20 s | Origin, update set ID, offset, limit (at most 1000) → `access`, the `count` of all entries in the set, and one page of entries, ordered by ID |
| `provider.find` | browser | 20 s | Origin and 2–80 characters of a name → origin, `userId`, matches without fields and table lists. Every supported table is `searched`, `denied`, `missing` or `unsearched` (not finished). Only searched tables can have matches, `more` (cut page or unexpected name) or `hidden` (an uncut page returned fewer rows than its checked total). A missing total does not establish whether any rows were hidden. A newer request on the same origin stops the previous one with `search_replaced`; dismissing results sends no browser cancellation. |
| `provider.reviewPage` | browser | 20 s | Origin, update set ID, offset, limit (at most 1000) → `access`, `count`, one page of entries ordered by ID, and with offset 0 the set. With `names` (1 to 50) → the entries with exactly these names in other update sets in progress, each with its `updateSet`, and `otherCase` |
| `editor.open` | editor | 5 s | File and record → `opened` |
| `context.changed` | editor | No wait | Origin → `{}`. Read `editor.context` again for this origin. |
| `editor.state` | editor | 3 s | Path → `open`, `unsaved` |

### Defined for the next release, not used yet

Negotiate version 1 of provider.identity, provider.read, provider.update and provider.capture for checked push.
For provider.capture return all sys_update_xml entries for exactly the requested record and set. Each revision is
the entry’s own sys_mod_count. Return [] only for known absence. Report inaccessible evidence as capture_unknown.
For provider.update check the supplied account, scope, set and record revision, and again that the set is in progress, belongs
to the supplied scope and is not a default one (`is_default`, or the name "Default"), then PATCH the single allowlisted field
once. Read the signed-in user first and again with the last of these checks, and refuse if it changed. Store whatever has to be
stored before these checks, so that nothing waits between them and the PATCH, and count the time for that towards the deadline. Never retry.
Return the updated record metadata. Use update_rejected only when these last checks stop the update before the PATCH.
A record whose class is hidden or is not the requested table gets unsupported_field.

Once the PATCH was handed to the instance, answer every failure with `instance_unavailable`. The service relies on it:
`not_signed_in`, `tab_unavailable`, `provider_unavailable`, `unsupported_field`, `too_large`, `method_not_found`,
`field_read_only`, `invalid_params` and `invalid_request` prove that nothing was sent. The job is then `rejected` with the problems `not_sent` and the
reason, and the record is free. Any other outcome, a timeout and a missing reply mean delivery_unknown.
A request that would exceed the 1 MiB to the browser is already held at the review with `too_large`.
Both operations have a 20 second deadline.

The revision in the reply to provider.update is kept. A later read with an older revision comes from a cache or replica: it
leaves the job unknown. When no reply came, `job.reconcile` answers `unknown` until two minutes after the dispatch, unless it finds the
pushed text: another revision or another text can be somebody else's change. Later an unchanged record gives `rejected` with the value
`not_saved`, and every other one `conflict`. A rejected job then keeps the problem `delivery_unknown`, because the
instance may have refused the update. Until then the record accepts no other push.
See fixtures/messages.json for complete request and reply examples. session.describe remains unsupported.

## Rules for the browser

- Answer `provider.read` only for an origin that the user connected and that this session registered, and keep your own list of permitted tables and fields.
- Repeat `origin`, `table` and `recordId` exactly as requested, and return exactly the requested fields, each once. `userId` is the signed-in user
  who performed this read. The service refuses the reply if any of this differs.
- `text` is the raw stored value, unchanged. Send it only with `access: "present"`; an empty script is present with `""`.
- `missing`: the record or field does not exist. `hidden`: the API left the field out. `denied`: the API refused access.
  With several requested fields each has its own value. A `present` field needs `revision`, the raw `sys_mod_count`.
- `updatedOn` is the raw UTC value of `sys_updated_on`. `scope` is the scope of the record, not of the session; its `name` is the technical name such as `x_acme_app`.
- In `provider.scope`, `access: "missing"` means that no scope has exactly this name. `tables` and `records` are empty unless `access` is `present`.
- A page of `provider.list` may be short before the end, when the user may not see some records. The service compares the total with the count.
- In `provider.updates`, `count` includes entries that the user may not read; `entries` leaves them out. Give `table` and `recordId` together, and only
  when the entry is named `{table}_{sys_id}`; otherwise send the `id` alone. A refused or missing page is handled as in `provider.reviewPage` below.
- `provider.reviewPage` counts like `provider.updates`. `name`, `type`, `targetName`, `action`, `updatedBy` and the names of sets and scopes are the text of the
  instance, unchanged, so it can hold control characters. Leave out each member that the instance does not show; an empty text is not the same. Never request
  the payload. Leave out `updateSet` when the set cannot be read. Leave out an entry whose set is not shown; the count still holds it.
- The count can be readable although the entries are not. When the entries of a page are refused, `provider.updates` and `provider.reviewPage` answer
  `access: "denied"`, whatever the count says. When the page or the count is missing, answer `instance_unavailable`. A page that was read and has no rows is
  `present`: its entries are hidden.
- Without a current set, the service asks `provider.reviewPage` for a set with an ID of zeros, to learn whether the user may read update sets. So when the set
  is refused and there is no entry either, answer `access: "denied"`. When there are entries, or their count, only leave out `updateSet`.
- An instance ignores a condition that it does not know, without an error, and answers with all rows. So `provider.reviewPage` requests every field that its
  condition uses and compares each row with the question: set, name and state. If one differs, answer `instance_unavailable`. An entry whose name differs only
  in upper and lower case is no match. Leave it out, keep it in `count` and count it in `otherCase`, because it uses up a place of the page. An entry that does
  not show its name or the state of its set stays in `count` only.
- `updateSet` and `scope` of an instance come from the preferences of the signed-in user. Check that each row belongs to this user and has a name that was asked for.
  Otherwise use none of them: the set of somebody else must never look like the current one. The preference of the set may then be read once more alone, with
  the same check. Leave out what stays unknown.
- `production` is a hint from the instance. Send `true` when in doubt.
- When a read cannot be done, answer with an error whose `data.outcome` is one of `not_signed_in`, `tab_unavailable`, `instance_unavailable`,
  `identity_changed`, `timeout` or `too_large`. Any other outcome is treated as `instance_unavailable`. Never put response text, tokens or cookies into an error.

## Rules for editors

### Last known context

`editor.context` takes only `origin`. It never asks the browser or the instance for a fresh answer.
`connected` means a browser is registered for that origin, not that its session still works.
When connected, `ageSeconds` counts from the oldest contributing registration or successful identity reply.
Keep counting in the editor. Show the age, or say the browser is not connected.

- If the browsers agree, show `user` and, when known, `scope` and `updateSet` (including `state` and optional `isDefault`). Missing does not mean false.
- When accounts or answers differ, `ambiguous` is true. No user, scope or set is chosen. Those fields and the age are absent when disconnected.
- `production` is true if any registered browser says so. No browser means unknown, not clearance: keep showing an earlier production warning as last known. `pushEnabled` and optional `notProductionSince` come from local settings. A mark does not change the reported production flag.
- The first query for an origin also subscribes that connection if it negotiated `context.changed`. The service checks its cache and local settings once a second. Changes may be combined. The event has an ID but the service does not wait for the reply. Query again on reconnect. Old clients get no event. With an older service, keep file status and omit context.

This is a display only. Push still checks the instance and settings itself.

### Opening files

- `actions` must contain `open` and `state`; unknown actions are ignored. `surface` must equal the kind from `hello`.
- `workspace` is the absolute folder open in this window. With several windows of one editor, the service prefers the one whose folder contains the file.
- `editor.open` can arrive right after `editor.register`: this is the open that started the editor. It is delivered once. If the file is already open
  (for example from the launch command), focus it and answer `opened: true`.
- `localChanges: true` means the file on disk holds edits that are not on the instance. Offer `field.diff`.
- `editor.state` asks about one file. Answer quickly and truthfully: with `unsaved: true` the service does not touch the file. No answer counts as unsaved.
- After `field.refresh` returns `updated` or `created`, reload the buffer from disk.

## Results

`state` of a file:

| Value | Meaning |
|---|---|
| `created` | The file did not exist and was written |
| `updated` | The file now holds the current server text |
| `unchanged` | The file already held it |
| `local_changes` | Nothing was written. The local version stays; the server version is kept for comparison. `cause`: `disk` (file edited), `unsaved` (an editor has unsaved edits), `no_answer` (an editor did not say) |

`revision` is the base of the local file, `remoteRevision` the one just read. Both are the same after `local_changes` if only another field of the record changed. `remoteChanged` says whether the
server text had changed since the base that the file had before this operation.

`route` of an open:

| Value | Meaning |
|---|---|
| `delivered` | The editor in `editor` confirmed the open |
| `launched` | It was started and receives the open when it registers, within 60 seconds |
| `choose` | `ask` was requested or configured: offer `choices` and call `field.open` again with the answer |
| `none` | Only the file was written |
| `not_configured`, `not_found` | No launch command, or its program is missing. The file is written; `choices` lists the editors that can be used |
| `no_answer` | The editor is running but did not confirm |

## Review

`review.list` returns every entry that the instance shows. Two entries of one record stay two, unlike in `report.updates`. The order is type, target name, name.

- `table` and `recordId` are there when the name is `{table}_{sys_id}`. `fields` names what `field.open` accepts for this entry. It is empty for an
  unsupported table and for the action `DELETE`.
- A member that is not there was not shown by the instance. Do not show it as empty.
- The service names one set for the whole review. If another browser of the user has to read it, that browser is asked for the same set.
- The list is read in pages. When the count changes, an entry comes twice or out of order, or there are more entries than counted, the service reads the list once
  more. If that happens again, it answers `list_changed`. It cannot notice every change: one entry less and one more can leave the count and the order alone.
- `hidden` counts the entries that the instance does not show to this user. With no entries and `hidden` above 0, do not say that the set is empty.
- `attention` holds the things to look at, each with one sentence in `text`. The service computes them from the list alone. No text of the instance is in them.
  An empty list does not mean that the set is safe. Kinds: `default_set` (the flag says so), `default_name` (only the name says so), `set_not_in_progress`, `set_unclear` (the default flag, state or application of the
  set is not shown), `deletes`, `other_scope`, `hidden`, `no_single_record`, `fields_not_shown`.
- `overlaps.found` holds entries with the same `name` in other update sets in progress. The same name is only a candidate: call it a possible overlap, never a
  conflict. The service asks for at most 50 names and 4000 characters per request, 1000 names per review and 200 matches per request, and stops after 60 seconds.
  It only asks for names of the form `QueryName`. When a request returns more matches than were counted, the service asks once more. If that happens again, the
  check stops with the outcome `list_changed`.
- `overlaps.complete` is true only when every name was checked and every match was shown. Otherwise `notes` says in sentences what is missing, `notChecked` counts
  the names, with one for each hidden entry, and `outcome` is the reason when the check stopped early. This never fails the review.
- When entries and matches together do not fit into one message, the service leaves out matches, never entries. A note then says how many.

Texts of the instance can hold control characters and line breaks. Show them by their code, each within its line.

## Errors

Every error has `error.data.outcome`. `message` repeats it and is not meant for display.

| Code | Outcome | What to do |
|---|---|---|
| -32700 | `parse_error` | Fix the client |
| -32600 | `invalid_request` | Fix the client. Before `hello` it also ends the session |
| -32601 | `method_not_found` | Fix the client |
| -32602 | `invalid_params` | Fix the client |
| -32603 | `internal_error` | Run `nowsync doctor` |
| -32001 | `unsupported` | Not available to this client or in this version |
| -32002 | `job_not_found` | Refresh the job list |
| -32000 | `incompatible_major` | Upgrade the side named in `upgrade` |
| -32000 | `provider_unavailable` | No browser is connected to this instance: open it in the browser and connect it |
| -32000 | `provider_disconnected` | The browser went away during the request: try again |
| -32000 | `account_ambiguous` | Two browsers use different accounts: open the field from the intended one |
| -32000 | `identity_changed` | The signed-in user is not the one this file was opened with, or changed: open the field from the browser again |
| -32000 | `not_signed_in`, `tab_unavailable`, `instance_unavailable` | Reported by the browser: sign in, open a tab, or check the instance |
| -32000 | `timeout` | No answer in time: try again |
| -32000 | `too_large` | The text does not fit into one message |
| -32000 | `invalid_reply` | The browser returned something else than was asked: report a bug |
| -32000 | `busy` | Wait for running operations |
| -32000 | `unsupported_field` | NowSync does not handle this table and field, or the record's class is hidden or does not match the table |
| -32000 | `field_unavailable` | `access` says why: `missing`, `hidden` or `denied` |
| -32000 | `not_in_workspace` | The file does not belong to a record |
| -32000 | `file_unavailable` | The file or folder cannot be read or written, or is in use |
| -32000 | `invalid_config` | Run `nowsync config list` |
| -32000 | `history_not_found` | The file has no saved version with this ID: list them again |
| -32000 | `scope_not_found` | The instance has no scope with this name, or does not show it: check the name |
| -32000 | `provider_outdated` | The browser extension does not know this operation: update it |
| -32000 | `search_replaced` | Another search of the same instance was started: ignore it if it was yours, else try again |
| -32000 | `list_changed` | Entries were added or removed while the update set was read: try again when nobody changes it |
| -32000 | `set_unknown` | No current update set can be seen for this user, or it could not be read just now: try again, or choose one in ServiceNow |
| -32000 | `job_active` | Only held, conflict, rejected and abandoned jobs can be discarded: cancel a job that was not sent, check an unknown one |
| -32000 | `no_text` | The job no longer holds its text |
| -32000 | `queue_full` | Unfinished, rejected and abandoned jobs fill the queue: export and discard some |

Reasons in `preconditions` and `problems` that need an explanation:

| Outcome | Meaning |
|---|---|
| `default_set` | The current update set is a default one, whatever its name. No setting allows this |
| `default_set_unknown` | The browser did not say whether it is, as with an older extension or an unreadable set |
| `stale_base` | The text on the instance is not the base of the edit, or the record changed after the review, or an earlier push of the field can still arrive. At a review, only a newer revision with the same text is none: see `push.record-moved` |
| `set_scope_unknown` | The browser named the set but no scope, because it could not read the application of the set. The last check before the PATCH needs it. A service from before this reason holds the push with `scope_unknown`. A client from before it refuses the reply or shows the bare reason, and gets no `reviewId` |
| `not_sent` | The update never left the browser. The next problem is the reason |

## Worked example: open

The user clicks *Open in editor*. `B` is the browser, `E` the editor, `S` the service.

```text
B→S {"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":1,"clientId":"chrome-1","kind":"browser","wanted":[
      {"name":"provider.register","version":1},{"name":"provider.read","version":1},{"name":"provider.identity","version":1},{"name":"field.open","version":1}]}}
S→B {"jsonrpc":"2.0","id":1,"result":{"major":1,"minor":1,"enabled":[…],"disabled":[]}}
B→S {"jsonrpc":"2.0","id":2,"method":"provider.register","params":{"origin":"https://acmedev.service-now.com",
      "user":{"id":"22222222222222222222222222222222","name":"Dev Example"},"scope":{"id":"global","name":"Global"},
      "updateSet":{"id":"33333333333333333333333333333333","name":"Greeting work","state":"in progress"},"production":false}}
S→B {"jsonrpc":"2.0","id":2,"result":{"connection":"c1"}}

B→S {"jsonrpc":"2.0","id":3,"method":"field.open","params":{"origin":"https://acmedev.service-now.com","table":"sys_script_include",
      "recordId":"11111111111111111111111111111111","field":"script","preferredEditor":"neovim"}}
S→B {"jsonrpc":"2.0","id":"s1","method":"provider.read","params":{"origin":"https://acmedev.service-now.com","table":"sys_script_include",
      "recordId":"11111111111111111111111111111111","fields":["script"]}}
B→S {"jsonrpc":"2.0","id":"s1","result":{"origin":"https://acmedev.service-now.com","table":"sys_script_include",
      "recordId":"11111111111111111111111111111111","userId":"22222222222222222222222222222222","name":"Greeting","revision":"7",
      "updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example","scope":{"id":"global","name":"global"},
      "fields":[{"field":"script","access":"present","text":"var Greeting = …"}]}}
```

The service writes `acmedev/global/sys_script_include/Greeting.script.js` below the workspace root and asks the editor:

```text
S→E {"jsonrpc":"2.0","id":"s1","method":"editor.open","params":{"openId":"1","handle":"1","path":"/home/dev/NowSync/acmedev/global/sys_script_include/Greeting.script.js",
      "origin":"https://acmedev.service-now.com","table":"sys_script_include","recordId":"11111111111111111111111111111111","field":"script",
      "name":"Greeting","revision":"7","localChanges":false,"production":false}}
E→S {"jsonrpc":"2.0","id":"s1","result":{"opened":true}}
S→B {"jsonrpc":"2.0","id":3,"result":{"handle":"1","path":"…/Greeting.script.js","revision":"7","remoteRevision":"7","state":"created",
      "remoteChanged":false,"route":"delivered","editor":"neovim","choices":[],"production":false}}
```

If no Neovim was connected, the reply would say `"route":"launched"`, and `editor.open` would follow the new editor's `editor.register`.

## Worked example: refresh

```text
E→S {"jsonrpc":"2.0","id":9,"method":"field.refresh","params":{"path":"/home/dev/NowSync/acmedev/global/sys_script_include/Greeting.script.js"}}
S→B {"jsonrpc":"2.0","id":"s2","method":"provider.read","params":{…}}
B→S {"jsonrpc":"2.0","id":"s2","result":{…,"revision":"8",…}}
S→E {"jsonrpc":"2.0","id":"s2","method":"editor.state","params":{"path":"…/Greeting.script.js"}}
E→S {"jsonrpc":"2.0","id":"s2","result":{"open":true,"unsaved":true}}
S→E {"jsonrpc":"2.0","id":9,"result":{"handle":"1","path":"…/Greeting.script.js","revision":"7","remoteRevision":"8",
      "state":"local_changes","cause":"unsaved","remoteChanged":true}}
```

Nothing was written. With `"unsaved":false` and an unedited file the result would be `"state":"updated"` with `"revision":"8"`, and the editor would reload.
