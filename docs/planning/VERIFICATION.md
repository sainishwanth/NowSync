# Evidence and boundaries

## Supplied guide

The private reference at `~/sn-utils-snu-0.6.10/AGENTS.md` describes a study of the published package. Its scope statement explicitly says it was not executed against a live ServiceNow instance, browser extension or MCP client. Only the guide was present in that folder. It is not a conformance test, a public protocol specification or a grant of reuse rights.

The following checks compare its opening metadata with the public npm registry for the exact release. No upstream executable was run. This verifies agreement with registry declarations, not an independent hash of downloaded package bytes. No private protocol or internal code was used as a build contract. The architecture is based on our editor requirements, publicly documented platform APIs and testing gates. Product and license review should precede distribution.

| Claim | Observed | Result |
|---|---|---|
| version | `0.6.10` | Matches guide |
| license | `SEE LICENSE IN LICENSE.md` | Matches guide |
| dist.integrity | `sha512-ei7vwon0IwoMyPHchDWzlKXsnYgoWZlH80MaL7qOnrr2LgJ5yyYoHge80IFn3KIGGELQ65UzS9oC1d2mQ05lPQ==` | Matches guide |
| engines | `{"node": ">=20.0.0"}` | Matches guide |
| dist.fileCount | `229` | Matches guide |
| dependencies | `{"ws": "^8.23.2", "zod": "^4.6.7", "xml-js": "1.6.11", "@modelcontextprotocol/sdk": "^1.32.2"}` | Matches guide |

Not verified: internal tool counts, wire behavior, performance, third-party interoperability or licensing permission. Existing integration tests are not evidence for a new provider. No instance, ServiceNow MCP, remote records or user workspace edits were used for validation. Update (Dec 24, 2026): one authorized live read on the personal developer instance has since been recorded in PDI.md; the planning content above is unchanged.

## Design sources

- Local ServiceNow Australia corpus `~/snow-data/docs/australia/text/api-reference.txt`, lines 618409 and 618749: GET and PATCH a named record. These document retrieval and update, not guaranteed conditional writes or update set attribution.
- Local `platform-security.txt`, lines 108184–108193 and 108320–108321: public client authorization code with PKCE; registration and permissions still need an instance-specific check.
- Existing Neovim command reference at `~/Projects/nowsync.nvim/docs/commands.md` (local HEAD `0a40e93`). Existing user experience is the migration reference. Revalidate individual operations, not just matching command names.
- Local product scope and paid-feature backlog remain parent requirements. Trace IDs N are documented command rows, P plan rows, G supplementary details, D documentation pages. They overlap; never total them as features. These IDs describe this snapshot only. Retain assigned IDs when maintaining the inventory.
- [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) — host process lifetime, registry and manifest rules, native framing and 1 MB outbound limit.
- [VS Code Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust) — gate active operations on trusted workspaces.
- [SQLite WAL](https://www.sqlite.org/wal.html) — local filesystems only.
- [Windows pipe security](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights) — provide an explicit descriptor instead of default access.
- [SN Utils terms](https://snutils.com/legal/service-terms) — restrictions on reverse engineering and competitive use; obtain permission before any restricted integration.

## Review record

Three independent, tool-free Claude Opus 5.6 low-effort consultations covered desktop portability, write safety and estimation. They did not see the private reference or customer data. Resulting design changes: isolate native host lifetime from the service, require explicit Windows pipe protections, separate value and capture evidence, and distinguish unsigned MVP from public beta. Recommendations are not platform test results.
