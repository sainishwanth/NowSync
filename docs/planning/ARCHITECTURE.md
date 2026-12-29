# NowSync / ScriptSync first

**Decision brief · proposed architecture · no deployment**

Build the shortest useful loop: select a saved ServiceNow field, open it in the chosen editor, review a change, then prove what the instance stored and where it was captured. If those last two facts cannot be proved, keep the edit local. A green status must mean more than a successful HTTP request.

Start with `sys_script_include.script`, Chrome desktop and local workspaces. Give Neovim the first end-to-end test because the plugin already exists. Ship a native VS Code desktop client in the same MVP. Both use one desktop service. Neither editor hosts the other. The browser is a launcher, not a credential relay.

**Compatibility boundary.** “ScriptSync first” means supporting that workflow in our own clients. It does not mean binary compatibility with the third-party VS Code extension, a replacement npm command implementing a private protocol, or requiring SN Utils. If an unmodified third-party client is mandatory, treat its authorized public integration point as a separate feasibility decision before promising compatibility.

## 1 / One owner for each decision

| Component | Owns | Does not own |
|---|---|---|
| Chrome extension, TypeScript / MV3 | User gesture, current saved record context, browser-local tools, editor preference | Instance tokens, arbitrary file paths, remote script saves |
| Native host, Go | Validate allowed extension origin, frame messages, start or locate the service, relay bounded messages | Queue, identity persistence, editor logic |
| Per-user daemon, Go | Authenticated IPC, policy, revision history, workspace mapping, jobs, editor routing, audit and provider calls | UI, browser DOM, automatic execution of downloaded code |
| Neovim Lua and VS Code TypeScript | Dirty state, focus, diff, review, save reason and native panels | Remote locks, independent retries, provider credentials |
| CLI, Go | Diagnostics, local client transport, read and reviewed push, automation output | Separate write path or permanent elevated access |
| Provider interface | Identity, read, revision evidence, capture evidence, guarded update, reconciliation | Choosing the current editor or silently switching accounts |
| Optional services | Later: local search worker, LSP, agent adapters and self-hosted team sync | Required infrastructure for one field or access to every workspace |

**Why a Go desktop process rather than Node everywhere?** Package the service, CLI, browser host and editor proxy as modes of one OS-native executable. This avoids depending on a developer's Node installation or the VS Code runtime for native launch. Use a native Windows pipe implementation with explicit ACLs. Keep TypeScript for browser and VS Code. The cost is a second language and per-architecture releases; mitigate with schema-generated types, pinned toolchains and shared conformance fixtures. Revisit if the initial signing, vault or SQLite driver spikes fail. No Kubernetes, hosted API, message broker or account required for core use.

### Proposed boundaries

```text
platform/
  contracts/v1/          JSON Schema, capability declarations, tests, compatibility fixtures
  cmd/nowsync/           CLI | daemon | native-host | editor-proxy | doctor
  internal/domain/       target, revision, policy, job transitions; no OS imports
  internal/service/      routing, scheduling, approvals, reconciliation
  internal/providers/    fixture and independent ServiceNow adapters
  internal/platform/     unix, windows, vault, launcher, workspace and SQLite
  clients/browser/       MV3 worker + form and Studio adapters
  clients/vscode/        native views, commands, document lifecycle, VSIX
  sdk/                   typed client, extension manifest and conformance suite
  packaging/             Windows, Linux, macOS installers and removal
  tests/                 faults, protocol skew, UI, load, upgrades, OS matrix
nowsync.nvim/            separate existing repo; opt-in provider boundary and Lua UI
```

Dependency direction: UI → contract → service → domain. Provider and OS implementations satisfy domain interfaces; the domain never imports editor APIs. Feature modules request typed operations rather than arbitrary SQL, file paths, URLs or shell commands. Build a single local service first. Split indexing into a worker only when measured contention justifies it.

## 2 / Follow one edit

1. The developer clicks **Open in editor** on the saved field `Greeting.script`. The browser worker checks the sender, top-level instance origin, approved frame and saved record. If the form is dirty, offer the stored version or a separate unsynced draft. Never label a draft as the remote baseline.
2. Chrome starts a short-lived native host. It passes only a target hint and routing request to the per-user daemon. The daemon independently validates the origin against a paired account. No cookie, session token or script body crosses this link. If the account differs, show both identities where known and require deliberate selection. Do not infer identity from a URL.
3. The approved provider reads the stored field, identity, scope and revision. A missing field is not an empty string. A hidden/unsupported field is not writable. Read access may succeed even when write and capture checks fail.
4. Resolve a stable field ID. Ask active clients for dirty state. If any client reports edits, fails to answer or disk differs from the known projection, preserve both versions and offer a comparison. Otherwise stage, rename and register the projection. Send one open event to the selected editor. If closed, launch the configured application with a single-use opaque handoff, wait for registration and claim once. Never accept an arbitrary command from a web page.
5. The editor sends a frozen UTF-8 snapshot, file identity, buffer revision, save intent and base revision. Persist content and job atomically before acknowledging **saved locally**. An editor crashing before acknowledgment must leave the user's working file intact. A watcher may propose an edit but never dispatch one.
6. On explicit push, show target, principal, set, scope and diff. Check grant, current lease, immutable snapshot, projected path and remote base again. Queue by canonical origin + table + record ID across workspaces and principals. The first revision to pass wins. A second stale snapshot becomes a conflict, not an automatic overwrite. Stale means another text in this field. A newer revision with the same text only shows that another field changed: the review names it and binds the approval to the new revision.
7. Record the dispatch intent durably. Submit at most once for this job. Fetch the exact field again and independently confirm update capture. Only then acknowledge **verified**. An edit typed meanwhile remains a newer job; never mark a newer buffer clean using an older receipt.

## 3 / Provider and safety boundary

For Australia, evaluate an approved desktop OAuth authorization-code flow with PKCE in the system browser. Register the allowed callback explicitly; test redirect restrictions, state validation, SSO, token renewal and revocation on the intended instance. Never ship a confidential client secret. Use the OS vault for durable grants. If PKCE or principal resolution cannot be supported safely, allow fixture mode only until an approved alternative exists.

| Requirement | Candidate implementation | Stop condition |
|---|---|---|
| Read persisted field | Authorized Table API GET `/api/now/table/{table}/{sys_id}` with allowlisted field projection, raw values, revision and scope where available | Principal, identity or field missing; deny rather than guessing |
| Effective selection | Provider verifies the intended set, its scope, state and effective writer in the actual authorization context | Browser selection, profile preference or folder name alone is insufficient |
| Guarded update | Require a demonstrated server-enforced expected-revision condition for routine pushes. Evaluate a supported conditional endpoint, otherwise an approved scoped companion. | Basic Table API PATCH is not assumed atomic conditional update. A GET followed by PATCH leaves a race. |
| Evidence | Re-read raw bytes, inspect revision and correlate the exact capture with the selected set and operation on that record | A pre-existing update row alone proves nothing; ambiguous attribution stays unverified |

**Go/no-go rule:** OAuth success does not imply the same session or update set as the browser. Start read-only. With explicit owner authorization only, use an isolated disposable record, non-Default in-progress set in scope, original text snapshot and restore procedure. Change a comment, read it back through a second observation, check capture identity and restore with evidence. Test an intervening update and a set switch. If only an unguarded PATCH is available, restrict it to separately approved sandbox experiments, not the advertised safe push. A companion app is an optional instance change requiring scope and ACL review, deployment approval and a tracked release or update set. Do not assume a read-then-update script solves concurrency. Stop at read-only when the contract cannot be proved. No production writes in beta.

### Persistent jobs

```text
staged → checking → awaiting approval → ready → dispatching → verifying → verified
              ↘ held / conflict                 ↘ unknown → reconcile
                                                  ↘   ↘ abandoned (user decision only)
                                                  ↘ rejected (definite refusal, or proof that nothing was sent)
```

Persist `dispatching` before network I/O. Anything interrupted after that boundary is uncertain, even if it might never have left the machine. Only an answer that cannot follow the PATCH, or a local limit that stopped the message, proves that nothing was sent. Such a job ends as rejected and is never dispatched again. An acknowledged revision is kept, and a read with an older one proves nothing. The user can give up an unknown job; it is recorded as abandoned, not as rejected, and the next push reads the instance first. No automatic replay. Read back first. Equal value and proven capture can close the job; equal value alone means “value present, capture unknown.” A different value needs comparison; a matching old base is still not permission to retry. Cancel after dispatch cancels waiting, not the server action. A no-op never claims a new capture. A batch is a list of jobs, not one transaction. No silent rollback.

### Minimal protocol and data model

Use versioned JSON-RPC 2.0 over authenticated local IPC, length-bounded frames and a stdio proxy for both editors. The proxy owns platform IPC details. Native Messaging has its own framing; keep it separate. Negotiate major/minor version, capability versions, workspace, audience and client ID. Reject incompatible majors before side effects. Ignore unknown optional reply fields, reject unknown write fields and never silently downgrade safeguards. Test current and previous supported client with the new service. Disable unsupported commands with a reason.

| Operation | Input → output |
|---|---|
| `session.describe` | Paired client → principal, instance, provider capabilities and policy reasons; no secrets |
| `editor.register` | Workspace, surface, supported actions → expiring session and event cursor |
| `field.open` | Approved origin, table, ID, field and preference → field handle, base revision, open claim |
| `edit.stage` | Handle, lease epoch, base, snapshot, intent and client operation ID → durable job ID |
| `edit.review` | Job → frozen diff, effective identity, update set, preconditions and expiring review ID |
| `edit.commit` | Job + approval for that exact revision → receipt or typed hold; no replacement body |
| `job.inspect` / `job.reconcile` | Job → observed state and evidence. Reconcile performs reads only. |
| `events.resume` | Last cursor → permitted changes or a full-state refresh when history expired |

Illustrative request after pairing, not a live API response:

```json
{"jsonrpc":"2.0","id":"q7","method":"field.open","params":{"connection":"dev-team","table":"sys_script_include","recordId":"11111111111111111111111111111111","field":"script","preferredEditor":"neovim"}}
```

Operation IDs deduplicate local submissions. Reusing an ID with other content is an error. Bind reviews to principal, connection generation, target, scope, set, base and candidate. Do not assume a local identifier gives exactly-once delivery on a remote server. Return structured outcomes such as `stale_base`, `wrong_scope`, `unsupported_guard`, `identity_changed`, `approval_expired`, `capture_unknown` and `delivery_unknown`.

SQLite on **local disk**, one daemon writer, WAL and durable commits. Use transactions for job metadata, content blobs and the event outbox. Encrypt retained sensitive snapshots with OS-protected keys via established libraries. Ordinary working files remain readable by the owner; disclose that. Do not sync secrets or cache raw records in team storage. Keep pending bytes until resolved or explicitly exported and discarded. Rejected and abandoned texts have no expiry either, and a history entry, which has one, is not a safe copy. Purge resolved backups on configurable retention. Never log script text, auth headers or query bodies.

| Entity | Keys / invariant |
|---|---|
| Connection | Approved origin + principal + domain + generation; invalidation removes grants and quarantines old jobs |
| Projection | Workspace + connection + table + record + field → unique normalized relative path, base revision, exact byte fingerprint. The last text sent is stored apart from the base until the base moves, so going back to the base text is an edit |
| Snapshot | Immutable bytes, encoding, line ending, trailing newline, base and creation time |
| Lease | Field handle, editor session, monotonic epoch and expiry. A stale owner may stage a draft but cannot publish. |
| Job and receipt | Unique client operation, snapshot, review, policy version, attempt state, expected and observed capture |
| Outbox | Ordered sequence per workspace, source client, event ID, bounded retention; duplicate deliveries harmless |

## 4 / Three operating systems, one test contract

| Concern | Windows 11 x64 | Linux x64 | macOS arm64 and Intel where supported |
|---|---|---|---|
| Distribution | Authenticode-signed per-user installer, HKCU Chrome native host registration | Signed native package or verified user installer; per-user Chrome manifest; test Ubuntu LTS and Arch family | Developer ID signed and notarized package, per-user Chrome manifest, Gatekeeper test |
| IPC | Named pipe, explicit user SID DACL, local-only, first-instance protection | Short socket under private XDG runtime directory, owner checks | Short private runtime socket; check byte limit, not just characters |
| Secrets / state | Credential Manager or DPAPI; LocalAppData | Secret Service; XDG state. If unavailable, no durable secrets and no unsafe fallback | Keychain and Application Support; validate locked-vault behavior |
| Editor launch | Validated absolute executable and literal arguments, no shell | Desktop entry or configured command argv; Wayland/X11; no synthetic typing | Bundle identity or absolute executable; do not rely on GUI PATH |
| Regression | Reserved names, NTFS case, locks, CRLF, spaces, antivirus delays | Case sensitivity, permission modes, signal, sleep, missing systemd | Unicode normalization, APFS case, quarantine, sleep/wake |

Start the daemon on demand. The host must be disposable: a browser restart cannot own the queue. Acquire an OS lock before cleaning stale endpoints. Verify both peers through OS identity and an authenticated pairing mechanism. Restrict extension IDs explicitly. Browser host uses stdout only for frames and stderr for redacted errors. Keep browser messages under 64 KiB by design; transfer file data over the local editor channel. Do not expose a TCP listener. Define same-account malware as outside the security guarantee; workspace content and web pages remain untrusted.

Use a private root per connection. The logical address is authoritative; display names are not keys. Allocate a portable sanitized slug and disambiguate with stable IDs. Reject absolute paths, traversal, symlink or reparse escapes and case-fold collisions before writes. Compare on disk immediately before replacement, preserve divergent copies and use same-directory staging and recovery journals. A disk rename and DB commit are not one atomic operation. Test interruption between both steps. No shared database on cloud drives, NFS or SMB. WSL, SSH, containers, web editors, sandboxed browsers, Firefox, Edge and Safari require separate qualification, not implied by desktop support.

## 5 / Migration, reuse and scaling

1. Keep the working plugin and its configured service intact. Introduce an opt-in provider at the **operation** boundary, not just an executable override. Route native workspaces before installing legacy watch, queue or upload hooks. Reuse menus, diffs, diagnostics, local snippets and navigation where ownership permits. Do not reuse private protocol fixtures. Native events use subscriptions, not log scraping.
2. Start with a separate root. Stop new writes in the source workspace, inventory pending items, export drafts, preview mappings and independently fetch remote baselines. Never import a session or replay existing jobs. Run read-only side by side in different roots. Roll back by pausing native jobs, exporting unsent changes, closing native clients and reselecting the old workspace. No dual writers.
3. VS Code uses Workspace Trust, TreeView, QuickPick, native diff and status bar. Do not activate writes in untrusted folders. Neither editor should equate a disk change with user consent. VS Code Save All may resemble individual manual saves; Neovim autosave may look like `:w`. If ambiguous, hold. Start with explicit **Push**; opt-in send-on-save only for a demonstrably deliberate action.
4. Add new record classes through descriptors: supported fields, language and size hints, required evidence, scope resolver and permission tests. Widgets share a record lock across HTML, script and style. A new class defaults read-only. No generic record creation, background execution or deletion in the first field channel.
5. A feature manifest declares ID, schema, operations, minimum version, permissions and effects. Prove reuse with a read-only update-set report in browser, CLI and both editors. Begin with declarative packages; isolated executable workers later. No direct file, token or network grants to third-party modules. Team sync is optional and cannot dispatch local writes. Keep LSP/search indexes scoped by identity; clear on revocation. SDK jobs are a separate adapter and require explicit Git-aware approval.

**Initial budgets to measure, not benchmark results:** test 10,000 projections across three instances, two editors, 50 concurrent launches, 1,000 duplicate event deliveries and a 1,000-item offline queue. Aim for p95 below 250 ms for a warm local open after data is available and below 100 ms to acknowledge a 100 KiB local stage on reference SSD hardware. Measure provider time separately. Start with four reads per origin, one dispatch per record and a single mutating lane per identity while session selection is shared. Respect Retry-After on safe reads; pause background indexing under pressure. Bound queue bytes, stop accepting new work before disk exhaustion and expose backlog, oldest job age, latency, holds and reconciliation counts. A full disk must never produce a successful staging receipt.

The [local measurement procedure](QUALIFICATION.md#running-the-performance-harness) uses the built executable and simulated clients. It separates the warm interval after the fixture sends its read reply from the time spent preparing and sending that reply. Three independent daemons share the projection workload at one fictional origin. Contention between three different origins inside a single daemon remains unmeasured.
