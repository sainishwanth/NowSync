# Opening tables · offline spike

Open prototype.html in Brave. Ctrl+P or Open palette brings it back after Enter or Escape.
The five scenario buttons reset the query, recent history and one-time load.
Every record is fictional. Opening shows a path. Script search and the fields panel are offline.
The original palette, parser, path builder and light tokens come from a52c05c.
The worker is replaced with an in-page dispatcher. No instance or extension is needed.

## Verdict

Local lookup felt fast enough for 6,800 tables. The initial read still needs work.
Headless Brave, 1220 × 810, 64 trusted keydowns on a warm index, median 30.5 ms, worst 32.2 ms.
I timed keydown to the second requestAnimationFrame, allowing a paint between frames.
This is a conservative proxy for drawn rows. It includes frame scheduling and excludes worker and network time.
Four rounds of a letter and Backspace each after sn_, inc, open h, sys_, sn_hr_cor, open hr plus a space, sys_scr and fin.
UTF-8 JSON was 603,463 bytes. After garbage collection the JS heap grew by about 814,776 bytes
for the raw list or 2,408,028 bytes for the indexed list, measured separately against the same baseline.
These sizes depend on the generated names, shared strings and Brave's JS engine.

## What felt wrong

- With no history, sn_ leads with a short generated name. With history, sn_ and sn_hr_core
  both lead with HR Case. A broad prefix gives little evidence of what someone meant.
- Typing ope already starts a read. Completing open switches to recents without waiting.
  During a slow read the list disappears. Keep usable commands visible while loading in the real build.
- A refused read leaves a manual exact-name action. It cannot tell a typo from a real table.

## Merging and checks

The empty palette keeps all 27 original incident commands, including the 16 list shortcuts.
For table searches the 16 feed the same results by technical name. Legacy title matches rank last.
Bare open highlights the most recently opened table and keeps all eight in time order.
The incident appears once at its recent position. If absent, its record command follows recents.
Open plus words reserves open as a verb. A generic typed list folds into its match.
Within each match rank, recent tables win in order, then same-scope tables, then shorter names.
Try sn_ and switch between HR onboarding and Finance approvals without clearing the search.
Default gives no scope preference. With no history, Finance leads immediately in Finance approvals.
Verified both switches, restoring Default, exact names outside scope and incident promotion after Enter.
Number and sys_id lookups retain the original path builder. The count line is outside the options.
Checked open, open hr, inci, sn_, sn_hr_core, a legacy title, number, sys_id, arrows, Enter,
Ctrl+Enter, Escape, Backspace to empty, reopening and history, refusal, failure and no history.
Fast typing during the 1.5 s read showed the latest query. Early Enter opened the intended list.

## Before shipping

- Read names, labels and scope IDs in stable pages. Detect partial, denied and failed reads separately.
- Compare actual scope IDs, never name prefixes. Skip missing or Default sets and refresh on set changes.
- Bind reads and history to instance and account. Discard late pages on identity change or Disconnect.
  Clear both caches on Disconnect. Recheck identity before showing cached labels or opening a path.
- Decide retention and explain metadata, recent names, storage and clearing in the privacy text.
- Coalesce concurrent reads. Recover from a worker restart without mixing generations or accounts.
- Measure the complete extension with worker messages, form checks and real paging before committing to latency.
