# Decision: use the signed-in browser as the first provider

Status: accepted on 24 December 2026. Replaces the desktop OAuth assumption in [ARCHITECTURE.md](ARCHITECTURE.md) for the first releases.

## Why

Desktop OAuth needs an application registry record on every instance. NowSync must work without any instance configuration, including where a developer cannot create that record. The browser already has an authorized session, and the Phase 0 extension has shown that it can read a record with it.

## What changes

- The extension performs ServiceNow requests in a signed-in tab, at the request of the local service. It calls the documented Table API on the same origin.
- Cookies and user tokens never leave the page. The service cannot ask for them and has no message to carry them.
- Script text does cross the private connection between the extension and the service. ARCHITECTURE.md had ruled this out because the service was to fetch it itself.
- The user connects each instance once, with a click, which grants the extension access to that origin only.
- Reads and pushes need the browser to be open and signed in. Without it, edits stay in the local queue.

OAuth remains possible later as a second provider behind the same interface.

## Safe push without a conditional update

The Table API documentation describes no conditional update, so NowSync cannot make a push atomic. The guard is therefore called `checked`, and never described as atomic:

1. The review compares the stored text of the field with the base of the edit, byte for byte. Another text is a conflict. All fields of a record share one revision, so a newer revision with the same text only means that another field changed: the review says so and takes the new revision. An older revision, or an earlier push of the field without a known end, stays a conflict.
2. Read the record again immediately before the update. Stop if its revision, text, account, scope or update set differs from what was reviewed.
3. Send one update for the reviewed field. Never retry it automatically.
4. Read the record back. The stored text must match, and the revision must have advanced by exactly one. Anything else is reported as a possible overlap with another edit.
5. Look for the update set entry of that record, changed by this push, in the reviewed update set. Without it the result is "saved, capture not proven", not verified.

A change made by someone else between steps 2 and 3 can still be overwritten. Step 4 detects it afterwards, and the previous text stays in the local history. Pushing is off for an instance until the user turns it on after seeing this limit. Instances that look like production stay read-only.

## Consequences

- F01 (identity proof) becomes: read back the signed-in user, origin and session scope through the browser.
- F02 (capture proof) is tested on the personal developer instance with throwaway records.
- The service must treat the browser as a provider that can disappear at any moment. A lost reply after an update is `unknown` and is resolved by reading only.
