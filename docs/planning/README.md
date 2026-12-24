# Planning documents

These are proposals and planning notes for NowSync, not a description of shipped behaviour. The shipped Phase 0 extension is documented in the root [README](../../README.md).

| File | What it contains |
|---|---|
| [PRODUCT_SCOPE.md](PRODUCT_SCOPE.md) | Overall product scope: browser, editors, CLI, extensibility principles and the documentation coverage index. |
| [PAID_FEATURES.md](PAID_FEATURES.md) | Backlog of reference paid-tier workflows to cover independently, with tracking IDs. Tier labels describe the reference product, not NowSync pricing. |
| [ARCHITECTURE.md](ARCHITECTURE.md) | ScriptSync-first architecture: shared desktop service, browser extension, Neovim and VS Code clients, provider and safety boundaries, cross-platform notes. |
| [ROADMAP.md](ROADMAP.md) | Staged plan S0 to S7 with effort ranges and exit criteria. The ranges are planning estimates, not deadlines. |
| [FEATURES.csv](FEATURES.csv) | Planned workstreams with acceptance and failure tests. |
| [TRACEABILITY.csv](TRACEABILITY.csv) | Reference and requirement inventory. IDs overlap, so do not add them up as a feature count. |
| [VERIFICATION.md](VERIFICATION.md) | Evidence behind the plan and its limits. |
| [PDI.md](PDI.md) | Notes on the personal developer instance used for live checks. It contains no credentials. |
| [index.html](index.html) | Single-page visual overview of the architecture, roadmap and features. Open it locally in a browser. |

Update these files when a decision changes. Record shipped behaviour in the code, the tests and the root README.
