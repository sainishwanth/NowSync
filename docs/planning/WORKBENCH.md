# Developer workbench: the first stage after the beta

Status: proposed. Pull request 1 and decision 4 are built in the popup and not proven live. Nothing else here is built. It narrows the "Developer workbench" track of [ROADMAP.md](ROADMAP.md) and the first part of F24 in [FEATURES.csv](FEATURES.csv), with small pieces of F25. It starts when the beta gates are met.

**Goal:** answer the questions a developer has just before and just after editing a script, without leaving the toolbar, editor or terminal. This stage only reads. The reviewed push stays the only write in the product.

**Recommended first slice:** pull request 1, *find a script by name from the toolbar*. It needs no service, no Connect, no new permission and no contract change.

## 1. Starting point

| The repository today | Consequence |
|---|---|
| The popup reads through the active tab after a click, before Connect and without the service (`probe.ts`, `popup.ts`) | Every lookup can work there first |
| Reads are Table API and statistics GETs in the signed-in page (`page.ts`, `provider.ts`) | Lookups use the same path. The session token stays in the page |
| `report.updates` runs from the CLI and both editors through `provider.updates` | Its shape is the pattern for each new operation |
| `field.open` with `preferredEditor: "none"` writes the file and starts no editor | An editor can open a found script in its own window |
| Opening from the CLI needs a sys_id. Neither editor asks for `field.open`; opening starts in the browser | **Gap:** a developer who knows only the name has to find the form first |
| Only saved records on classic forms are recognised | **Gap:** lists give no context, and workspace pages none at all |
| The extension treats the service as too old if it lacks *any* capability the extension asks for (`introduce` in `background.ts`) | **Must change first:** otherwise one new operation cuts a new extension off from an older service, push included |

## 2. Jobs worth doing first

| Job | Question | Why now |
|---|---|---|
| A. Find a script | "Where is `Greeting`?" | It precedes every edit, closes the first gap above, and uses tables NowSync already handles |
| B. Fields of a table | "What is this field really called, and what type is it?" | Needed while writing almost any script, in the browser and beside the code |
| C. Scripts on a table | "What else runs when this record is saved?" | Needed before changing a rule. Its results open like those of A |
| D. Page context | "Which table and query is this list?" | Small, sends no request, and extends the existing record commands to lists |

A comes first because it has the fewest unknowns. B comes before C because C needs the table hierarchy that B introduces.

### Rules for every job

- **Where the work happens.** One module in the extension, `lookup.ts`, builds each query and checks each reply. The popup calls it directly; the worker calls it to answer the service. The service, CLI and editors never build a query.
- **Permissions.** The manifest does not change: `activeTab` for the popup, the existing per-instance grant for the rest. No content script, no page changes, no access to all sites. `package.test.mjs` already fails if this changes.
- **On the instance.** Nothing is installed or configured, and no role is asked for. The user sees what the account may read.
- **Without the service.** The popup works fully. Editors and CLI need the service *and* a connected, signed-in tab, because the browser is the only provider. They say which of these is missing.
- **Platforms.** Nothing here is specific to an operating system. The CLI and editor parts run in the existing Linux, Windows and macOS tests.
- **Production.** Reads are allowed and labelled, as with `pull` and `report`.
- **Search text.** Letters, digits, space, `_`, `.` and `-`, 2 to 80 characters; anything else is refused before a request. This keeps `^` (another condition) and `javascript:` (evaluated by the instance) out of queries.
- **Account.** The user is read before and after each lookup, as in `provider.ts`. A change ends it with `identity_changed`.
- **Bounds.** At most four requests at a time, a fixed page size and total, and the existing 20 second deadline. No automatic retry. When a limit cuts a result, the output says "more exist".

### Failure and denied access, the same in every client

| Case | Behaviour |
|---|---|
| Signed out, no tab, instance down, timeout | Existing outcomes and advice. No partial result is shown as complete |
| HTTP 403 on one table | That table is listed under "could not be read"; the others are still shown |
| Empty answer | "None that your account can see", never "none exist". Access rules can remove rows silently (to verify, V3) |
| Requested field left out | "Not shown to you", never blank |
| Reply contains another table, scope or an invalid ID | `invalid_reply` in the service, "unexpected response" in the popup. The whole reply is dropped |
| Old extension or old service | Only the new command is off, with "update the extension" or "update nowsync" |
| Page is not recognised | "Open a classic form or list, or type a table name". Never a guess from the title |

### Privacy, the same in every client

- Lookups request names, labels, types and when a script runs. They never request script text or values of business records. The one exception is decision 4: the popup reads the open record on a click.
- Results live in the popup, editor tab or terminal output. Nothing is cached, queued or written to the workspace. Editors keep a result in memory until its tab closes. Redirecting CLI output is the user's choice.
- Search text, table names and results stay out of logs, errors, `doctor` and its trace.
- Names can be sensitive too. They leave the browser only over the existing private connection, and only for an instance the user connected.

## 3. Job A: find a script

**Flow in the popup.** Open the toolbar on any page of the instance, type part of a name, press Enter. Whether this works from pages that are not classic forms is to verify (V14). Results show name, type and scope. Enter opens the record's form in a new tab, where *Open in editor* already works.

**Flow in an editor or terminal.** `nowsync find <origin> <text>`, `:NowSyncLocal find <text>` or *NowSync: Find script…*. In an editor, choosing a result reads it into the workspace through `field.open` and opens it; a widget asks for the field first. The editor takes the instance from the active file, otherwise asks for it. The CLI prints what `nowsync open` needs.

**Clients.** Browser, CLI, Neovim, VS Code.

**Data.** For each supported table, a GET with `name` containing the text (to verify, V1) and `sys_class_name` equal to the table, fields `sys_id,name,sys_class_name,sys_scope,sys_scope.scope`. Ordered by name, limit 50 per table plus one to detect more. That `name` is the right field on tables other than Script Include is to verify (V2).

**Denied access.** Per table. If all five are denied, the command fails; the CLI exits with 9.

## 4. Job B: fields of a table

**Flow.** In the popup on a form or list, choose *Fields of this table*, then filter as you type. Elsewhere, type the table name. Also `nowsync fields <origin> <table>`, `:NowSyncLocal fields [table]` and *NowSync: Show table fields…*. Each row has internal name, label, type, referenced table and the table that defines it. Actions: copy the name (browser), insert it at the cursor (editors, an ordinary undoable edit).

**Clients.** Browser, CLI, Neovim, VS Code.

**Data.** All to verify:

- `sys_db_object` gives the parent of a table through `super_class` (V4). The chain is followed to at most 10 tables and stops on a cycle.
- `sys_dictionary` gives the fields through `name`, `element`, `column_label`, `internal_type` and `reference` (V5).
- A developer without the admin role may be denied both (V6). This is the main risk of the job.

**Denied access.** If the parent cannot be read, show the fields of the table itself and say that inherited ones are missing. If the dictionary cannot be read, say so. On a loaded form, field names from the page could be a fallback (to verify, V7), labelled "only the fields on this form" and added only if V6 turns out badly.

## 5. Job C: scripts on a table

**Flow.** *Scripts on this table* in the popup, `nowsync scripts <origin> <table>`, `:NowSyncLocal scripts [table]`, *NowSync: Show scripts on a table…*. Two groups: business rules with when, order and operations; client scripts with type and field. Inactive ones are marked, and inherited ones name their table. A result opens as in job A. An editor asks for the table, because a script file does not contain it.

**Clients.** Browser, CLI, Neovim, VS Code.

**Data.** All to verify:

- `sys_script`: `collection`, `when`, `order`, `active`, `action_insert`, `action_update`, `action_delete`, `action_query` (V8).
- `sys_script_client`: `table`, `type`, `field`, `active`, and which field says that it applies to child tables (V9).
- Business rules of a parent table also run for its child tables (V10).

**Wording.** The title is "Business rules and client scripts", and the output says what is not covered, such as UI policies, data policies, flows and access rules. It must never read as "everything that runs". The order is the stored `order` value, not a claim about execution order.

**Denied access.** Per group. If the parent chain cannot be read, only the table itself is covered, and the output says so.

## 6. Job D: page context

**Flow.** On a classic list the popup offers *Copy table name*, *Copy encoded query* and *Copy link to this list*. *Fields* and *Scripts* take the table from the same detection.

**Clients.** Browser only. It works without the service and sends no request.

**Data.** The page address: `/{table}_list.do` with `sysparm_query` (to verify, V11). If the user filtered the list in the page, the address may be stale (to verify, V12). Until that is known the button says "query from the address".

**Privacy and failure.** A query can contain personal data. It goes to the clipboard on a click and nowhere else. Two list frames, a foreign frame or an unknown address: no list commands, as with records today. Access rules do not matter, because nothing is requested.

## 7. ServiceNow facts

Used live, on one development instance ([PDI.md](PDI.md), root README): reading one Script Include by sys_id in the signed-in page, with name, scope, revision and update fields; and one push of a Script Include, whose code path also reads the user, preferences and update set. Fixtures in this repository are fictional and prove nothing about ServiceNow. Everything else is **to verify**:

| ID | To verify | If it is wrong |
|---|---|---|
| V1 | `nameLIKE<text>` finds a part of a name; whether case matters | Offer "starts with", or exact names |
| V2 | `name` is the useful name on business rules, client scripts, widgets and UI scripts | Choose the name field per table |
| V3 | Whether rows hidden by access rules disappear silently from lists and counts | Wording stays cautious either way |
| V4 | `sys_db_object.name`, `super_class` and the dotted field `super_class.name` | Read the parent by its sys_id |
| V5 | Dictionary field names; that the row of the table itself has an empty `element` | Adjust the query. No undocumented addresses |
| V6 | Which ordinary developer roles can read V4 and V5 | Ship B with the form fallback, or admin-only and say so |
| V7 | Whether a loaded form lists its field names through a documented client API | No fallback |
| V8 | Field names and values on `sys_script` | Drop the column that is missing |
| V9 | Field names on `sys_script_client`, including the one for child tables | Show only scripts of the table itself |
| V10 | Inheritance of business rules | Show parents as "defined on parent table" without a claim |
| V11 | List address and the `sysparm_query` parameter, also inside the navigation shell | No list commands there |
| V12 | Whether the address follows filters applied in the page | Keep the "from the address" label |
| V13 | Rate limits for a handful of parallel reads | Lower the number of parallel requests |
| V14 | Lookups succeed from pages that are not classic forms, such as workspace pages | Ask the user to open a classic page |

Check each on the authorised development instance **before** merging the pull request that needs it. Record the ServiceNow release, the role of the account and the result, without names or script text. One release proves only that release.

## 8. Shared contract changes

All are additions within major version 1. Names are proposals.

| Operation | From → to | Input → output |
|---|---|---|
| `script.find` | CLI, editors → service | Origin, text → `matches` (table, record ID, name, scope), `problems` per table, `more` |
| `table.fields` | CLI, editors → service | Origin, table → `tables` (the chain), `complete`, `fields` |
| `table.scripts` | CLI, editors → service | Origin, table → `tables`, `complete`, `rules`, `clientScripts`, `problems` |
| `provider.find`, `provider.fields`, `provider.scripts` | service → browser | The same input → the same data plus `userId` |

- **Typed, not general.** There is no "run this query" message. A client cannot choose a field list or a condition.
- **Optional capabilities.** The extension splits what it asks for into *needed* (today's nine) and *optional* (all new ones). A missing optional one never ends the session. An older extension yields the existing `provider_outdated`.
- **`complete: false`** means that the parent chain or a page could not be read. Clients must show it.
- **Outcomes.** Reuse the existing ones. Bad search text is `invalid_params`. No new outcome is planned.
- **Descriptors.** `internal/domain/descriptor.go` still decides what can be opened. Being found or listed never makes a field openable.
- **Reuse.** `schema.json` first, then `go generate`, fixtures for each message and the operation table in the README. Formatting belongs to each client. A later client needs only the three operations. A public extension kit is not part of this stage.

## 9. What stays out

| Out | Reason |
|---|---|
| Any new write: record edits, form filling, switching update set or scope, running scripts | Each needs its own review and proof |
| Search inside script text, find references, language server, dependency graph | Advanced engineering track. Needs an index and rules for separating accounts |
| Values of records other than the open one, or outside the popup | Business data. The values of the open record are in this stage, popup only. See decision 4 |
| Snippets | Both editors already have them. Sharing needs storage and sync rules |
| Field names drawn into forms, custom styles | Needs changes to every page and breaks when pages change |
| Workspace pages, Studio, dashboards, CSDM views | No proven way to recognise the page. Typed table names work meanwhile |
| UI policies, access rules, flows in job C | Add one at a time after C is proven useful |
| Results without a browser, or an offline cache | Needs another provider, or stored data that outlives a sign-out |
| Firefox, Safari, remote editors, AI features | Separate qualification or track |

## 10. Risks

| Risk | Response |
|---|---|
| Ordinary developers cannot read the dictionary (V6) | Check before building B. A and D do not depend on it. C works for the table itself without the chain |
| An incomplete list is read as complete | `complete`, `problems`, `more` and fixed wording, each with a test in every client |
| Search text changes the query | Allowed characters are checked in the extension, and again by the contract pattern |
| The popup grows crowded, or closes and loses results | One *Find* box and one group of table commands. Repeating a search is accepted; results are not stored for this |
| Extension, service and editors are updated at different times | Pull request 2 comes before any new operation, and is tested in both directions |
| Load on the instance (V13) | User-started only, bounded, no polling, no search while typing |
| Classic addresses change or fewer people use them | Commands disappear instead of guessing. Editors and CLI do not read the page address |

## 11. Pull requests in order

Tests need no instance: they use the fictional `https://acmedev.service-now.com`, fakes and private temporary folders. CI runs them on Linux, Windows and macOS, except the extension in a real Chrome, which it runs on Linux only. A person does the live check, read-only, on the authorised development instance. Without it, the pull request is marked "not proven live". Each one also updates the README of its client, the request list in `clients/browser/README.md` and the changelog.

**1. Find a script from the toolbar** (browser; needs V1, V2, V14) — *first slice*
- Tests: the fake instance learns the "contains" condition. A match in each of the five tables. `^`, `javascript:` and one character send nothing. One denied table leaves the others visible. An empty answer has the cautious wording. 51 matches show 50 and "more exist". A changed user shows nothing. No request before Enter, none for script text. Works without service and Connect. Keyboard only, with accessible names. Manifest unchanged.
- Live: find one known Script Include and one known business rule by part of the name, and open the form.

**2. Optional capabilities in the handshake** (browser, contract README)
- Tests: with a service that lacks one optional operation the extension still registers, opens and pushes. A missing needed one still says "update the service". A new service with an old extension answers `provider_outdated` for that operation only.
- Live: connect the new extension to the released beta service and open one script.

**3. `script.find` and `nowsync find`** (contract, service, browser worker, CLI; after 1 and 2)
- Tests: valid and invalid fixtures. Worker and popup send the same requests for the same text. A reply for another origin or user is refused. A browser client may not call it. Denied, partial, signed out, disconnected and outdated each have their text and exit code. `--json` output is checked. Search text is absent from errors, logs and the trace.
- Live: `nowsync find` lists the same records as the popup for one text.

**4. Find and open in Neovim** (after 3; adds `field.open` to the client)
- Tests: result list, choice of widget field, open with `none`, unsaved buffer kept, partial result shown, command off with a reason on an older service, missing instance.
- Live: find one script and open it from Neovim.

**5. Find and open in VS Code** (after 3, independent of 4; adds `field.open` to the client)
- Tests: the same cases; cancelling the picker changes nothing; off in an untrusted folder; the status bar knows the opened file; one run in a real VS Code with the fake browser.
- Live: find one script and open it from VS Code.

**6. List context in the popup** (browser; needs V11, V12; independent of 1 to 5)
- Tests: list directly and in the frame of the navigation shell, with and without a query, encoded characters, two frames, foreign frame, record form unchanged, page changed before the click. No request at all.
- Live: copy the query of one filtered list and compare it with the list, before and after changing the filter in the page.

**7. Fields of a table in the popup** (browser; needs V4, V5, V6; after 1 and 6)
- Tests: three-level chain, cycle, chain over 10, a field redefined by a child table, hidden label, parent denied, dictionary denied, unknown table, more than one page. No record of the table itself is ever requested.
- Live: compare one extended table with its dictionary list, once as admin and once with an ordinary developer role.

**8. `table.fields` and `nowsync fields`** (contract, service, browser worker, CLI; after 2 and 7)
- Tests: as in 3, plus `complete: false` visible in the text and JSON output.
- Live: the CLI shows the same field count as the popup for one table.

**9. Fields in Neovim and VS Code** (after 8; two pull requests if the review gets long)
- Tests: incomplete result shown, older service, untrusted folder. Inserting a name is one undo step and never saves or pushes.
- Live: insert one field name in each editor.

**10. Scripts on a table in the popup** (browser; needs V8, V9, V10; after 7)
- Tests: both groups, inactive, inherited, order as a number, one group denied, chain denied, empty result, the "not covered" text. No script text or condition text is requested.
- Live: compare one table that has a parent with its business rule and client script lists.

**11. `table.scripts` and `nowsync scripts`** (contract, service, browser worker, CLI; after 2 and 10)
- Tests: as in 3 and 8.
- Live: the CLI lists the same scripts as the popup for one table.

**12. Scripts on a table in Neovim and VS Code** (after 4, 5 and 11)
- Tests: opening a result uses the code from 4 and 5. A result that cannot be opened has no open action. One group denied is visible.
- Live: open one business rule from the list in each editor.

**Why number 1 is useful alone.** If the stage ended there, every user could still go from part of a name to the script, and then to the editor with the button that exists. It also tests a shared assumption, querying by condition across the five tables, before the contract depends on it. **Stop points.** After 5, job A is complete everywhere. After 6, D is. If V6 fails, stop before 7 and decide about B.

## 12. Decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| 1 | Start with job A, and in the browser? | Yes. The terminal and editor versions build on it |
| 2 | May the workbench read production instances? | Yes, labelled, as `pull` and `report` do |
| 3 | Is job B acceptable if only admins can use it? | Decide after V6. Prefer the form fallback over asking for a role |
| 4 | Show stored values of a record in the popup? | Decided: yes, in this stage, popup only. One record, on a click, never sent to the service |
| 5 | Leave snippets out, although ROADMAP.md lists them for this track? | Yes. Update ROADMAP.md if agreed |
| 6 | Are classic pages enough for page context? | Yes for now. Ask pilot users how often they work in workspace pages |
| 7 | Which accounts and roles may be used for the live checks, and who runs them? | One admin and one ordinary developer account on the development instance |
| 8 | How far apart may extension and service versions be? | One released version, in line with the beta gate for upgrades |
| 9 | Command names `find`, `fields`, `scripts`, and a limit of 50 results per table? | Yes. Adjust the limit after pilot feedback |

## 10. Documentation check

[WORKBENCH-FACTS.md](WORKBENCH-FACTS.md) checks V1 to V14 against the Australia documentation. Three change this plan: an ordinary developer is not expected to be able to read `sys_dictionary` (V6), parent business rules are not documented as running for child tables (V10), and a form page has no documented way to list its field names (V8). Each still needs one live check.
