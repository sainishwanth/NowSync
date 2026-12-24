# Roadmap and release gates

**Planning range, not a deadline.** One experienced engineer with 30 focused hours per week, access to an authorized development environment, test hardware and a reviewer. Elapsed time starts when those inputs exist. Estimates include test work, no assumed AI speedup. External reviews, waiting for approvals and development of a nontrivial instance companion are not included. Re-estimate after S0 and S4. Each gate depends on the previous one; start signing, VM access and privacy review during S0.

| Gate | Deliverable | Effort, weeks | Cumulative week | Evidence to exit | If blocked |
|---|---|---|---|---|---|
| S0 | Prove the integration | 1–2 | 1–2 | Approved identity; a field read; evidence plan for capture and conditional writes; native host starts on each OS. | If access is delayed, run only fixtures; withhold live dates. |
| S1 | Shared service and contracts | 2–3 | 3–5 | Generated clients, fake provider, IPC handshake, queue, migration and cold-launch tests on all targets. | No writes until durable restart passes. |
| S2 | First usable read-only slice | 2–3 | 5–8 | Chrome click → selected workspace → Neovim on Linux. CLI works with Chrome closed. Verify a read on an authorized dev target. | Release as read-only if capture remains unknown. |
| S3 | Safe single-field push | 3–5 | 8–13 | Snapshot, stale-base hold, approved single write, read-back, capture receipt and recovery. Demonstrate a controlled canary with separate permission. | If strict guards are absent, do not enable routine push. |
| S4 | Two-editor MVP | 3–4 | 11–17 | VSIX with Explorer, Studio link prototype, Neovim adapter, queue UI and dual-editor tests. All OSes build; Linux is the reference installation. | No public claim of platform parity yet. |
| S5 | Three-platform distribution | 5–7 | 16–24 | Package, sign, notarize, install, update, repair and remove on supported targets; prove native launch and credential storage. | External signing and store reviews can delay publication. |
| S6 | Expand the ScriptSync workflows | 4–6 | 20–30 | Business rules, client scripts, widget field set, history, cross-instance read-only compare, scope tree, reviewed queue and module demonstration. | Per-class capture and ACL tests required. No silent partial batches. |
| S7 | Public beta qualification | 4–6 | 24–36 | Fault injection, compatibility, privacy, load, clean machine tests, pilot feedback, accessibility, docs and rollback rehearsal. | Release only proven OS/browser/editor combinations. |

The beta is **720–1080 focused hours**. At 15 hours/week, budget **48–72 weeks** before external delays. A second engineer can take installers and editor UI after the contract freezes, but cannot remove access, concurrency or signing gates. Do not divide elapsed time by the number of agents.

## First sprint decisions

| Owner | First work | Evidence required |
|---|---|---|
| Product | Confirm workflow compatibility versus requiring the unmodified third-party extension | Written target; stop if binary compatibility required without a supported contract |
| Instance owner | Identify a disposable, authorized dev target; assess PKCE, ACLs, scope and capture visibility | Read-only capability matrix. Any canary or companion deployment requires separate explicit authorization. |
| Desktop engineer | Validate native host registration, OS vault, authenticated IPC and editor cold start on all targets | Clean-profile trace and removal test; select SQLite driver and signing process |
| Plugin maintainer | Identify legacy watcher and queue ownership; document opt-in switch and rollback | A native workspace cannot invoke legacy writes; both editors can edit a mock field |
| QA | Define fixtures and negative tests first | No secrets, no customer records, no network needed for simulated provider |

## Public beta gates

- Clean-machine matrix: Windows 11 x64, Ubuntu LTS x64, Arch-family x64, macOS arm64 and Intel if supported. Exercise Chrome stable with packaged VS Code and Neovim on every target. Record exact OS, browser, editor and build versions. Test clean install, upgrade with queued work, crash recovery, lock screen, suspend, uninstall, rollback and reinstallation. Store publication is a separate milestone.
- Data fidelity: empty vs missing, CRLF, LF, no final newline, Unicode and case collisions, same display name, long paths, locked files and Save As. Kill before and after each state transition, including migration. Check SQLite integrity and recover every acknowledged snapshot.
- Multi-editor: dirty file + browser click, both clients on same base, delayed responses, duplicate and reordered notifications, multiple windows, launch while offline. One explicit action yields at most one dispatch. Never discard either version.
- Security: second OS account denied; unknown extension, remote pipe client, untrusted workspace, expired principal, wrong origin, stale review, blocked field and production target all denied. Verify redaction in diagnostics, backups and exported traces.
- Provider: distinguish read denial from blank data. Inject server normalization, lost response after commit, silent field omission, set changes, concurrent edits and partial batch failure. No automatic replay. Require independent proof for the shipped provider, not just the fixture.
- Performance: record cold/warm p50 and p95, memory, queue depths and recovery duration using the architecture budgets. Upgrade tests cover one prior supported client. No unresolved data loss, wrong-target, credential disclosure or false success issues.

## After beta: separate investments

These are intentionally **not** in the beta timeframe. Stage by demonstrated user demand and re-estimate after the provider is proven. Each range is provisional single-engineer effort in focused weeks; integrations may overlap.

| Track | Range | Needs | Deliverable |
|---|---|---|---|
| Developer workbench | 6–12 | Field catalog and stable permissions | Navigation, form/list inspection, commands, snippets and relationship views |
| Advanced engineering | 8–16 | Approved data access, index isolation | Search, metadata, LSP, dependency and update set analysis, CI reports |
| Rich integrations | 8–16 | Separate permissions and audit policy | SDK, record operations, browser debugging, AI proposals and expanded editors |
| Team and extension platform | 12–24 | Governance, tenancy and privacy review | Self-hosted backup, sharing, policies, extension catalog and administration |

These ranges are for initial releases of those tracks, not a guarantee of exhaustive reference parity. Unavailable APIs, commercial support, full enterprise deployment, accessibility certification, new browsers and ongoing release maintenance require their own estimates.
