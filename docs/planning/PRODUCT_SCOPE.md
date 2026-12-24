# NowSync product scope | proposed, not implemented

Goal: support the full range of user workflows in the SN Utils public documentation, not only ScriptSync. Leave room for independently authored features, other editors and organization-specific modules. Preserve existing nowsync.nvim behavior during migration.

## Full feature scope

Include independent equivalents of **all documented paid capabilities**, not just Free or ScriptSync. Track the [Pro, Enterprise and preview backlog](PAID_FEATURES.md) alongside the reference index. Source tier labels do not determine our pricing. Include applicable workflows in both VS Code and Neovim through the shared registry.

## Architecture decisions to validate

- Browser first: local navigation, form helpers, list tools, shortcuts and snippets should work without a daemon, account or editor. Use distinct adapters for classic forms, workspaces and Studio. Report unsupported surfaces explicitly.
- One versioned capability registry: each operation has a namespaced ID, typed input/output, required permissions, supported surfaces, side-effect class, cancellation semantics and minimum API version. Each client discovers supported commands; unavailable tools explain why. A client cannot grant its own permissions.
- Optional local service: workspace publication, editor routing, search index, metadata, verified saves, review jobs and audit records. Scope caches by origin and principal and invalidate on access changes. No silent fallback between identities. Keep the existing editor provider selectable during migration.
- Optional team service: self-hostable sync, sharing, membership, policy and revisions. Keep code and record data local unless deliberately shared. Billing and seat management are business decisions, not prerequisites for local functionality.
- Extension SDK: start with declarative commands, snippets and rules. For executable extensions use isolated processes, explicit permission grants and a broker, not unrestricted code in a privileged browser context. No credentials, raw session cookies or unrestricted network access for extensions. Apply the same checks to CLI, editor and AI calls.

## VS Code desktop extension | first-class release target

Deliver an independently authored extension installable from the Visual Studio Marketplace, with a downloadable VSIX for offline or managed installation. No Neovim installation or SN Utils dependency. The [reference listing](https://marketplace.visualstudio.com/items?itemName=arnoudkooicom.sn-scriptsync) illustrates the desired developer experience, especially linking a Studio application and jumping to a scriptable field. Use original branding, code and UI.

- Setup: guide the user through workspace selection, trusted connection and editor preference. If the local service is absent, explain how to install/start it. Disable active operations in untrusted workspaces.
- Browser handoff: allow VS Code, Neovim or Ask. Route each click to one registered editor for that workspace. Focus an existing document rather than opening duplicates. Never replace a dirty buffer. If the preferred editor is unavailable, offer a choice instead of silently routing elsewhere.
- Studio: link the current app to a native VS Code Explorer tree (instance → application → artifact → scriptable field). Fetch text on demand. Support entering through the Command Palette without a Studio tab. Include a separate widget workflow for template, script and style fields.
- Editing: status bar shows target, scope, update set and pending saves. Offer native diff, pull, push, history, comparison, logs, snippets, diagnostics and completion. Show failed and uncertain saves in a review view. Distinguish explicit saves from Auto Save and Save All; do not upload automatically by default for the latter two.
- Shared service: both editors use the same record identity, permissions, conflict checks, write verification and review policy. One owner per pending write; ignore service-originated disk events in both clients. Optional AI tools inherit the same authorization and review rules.
- Extensibility: expose registered capabilities in a searchable VS Code command picker. Allow modules to contribute views or actions via a documented adapter without duplicating provider logic.

Release checks: install the packaged VSIX into a clean desktop profile; use a simulated provider to open a field from a click and from the tree, edit and save once. Assert exactly one verified write with both editors running. Test competing edits, Auto Save, dropped replies, offline recovery, unknown workspace and denied access. Verify the Marketplace listing and installation separately before claiming public availability. Track remote extension hosts (SSH, containers, WSL) and VS Code for Web separately from desktop support.

## Acceptance test for extensibility

Install a sample package `example.update-set-review` without editing the core. It registers a read-only report, reads only authorized update metadata, flags missing dependencies with evidence and appears in the browser palette, CLI, Neovim and VS Code. A policy denial must prevent reads on every surface. Uninstall removes its commands and subscriptions. A second package adds a custom table without changing the first package. Test both against a deliberately older client.

## Delivery gates

1. Inventory the user outcomes below. Break each page into individual behaviors, UI surfaces, roles, negative cases and acceptance checks. Add the existing Neovim command inventory separately. Track proposed, implemented, offline tested, live validated and unsupported independently.
2. Deliver two working slices: a browser-only record inspector and a browser-to-editor field round trip using a simulated provider. Prove a second extension can use the same registry. No live writes without authorization.
3. Add authorized instance reads and scoped, reviewed field writes. Verify identities, update capture, conflict handling, disconnects and uncertain outcomes. Then expand browser authoring, commands, debugging, SDK and comparisons.
4. Add optional team services and AI with separate consent, retention controls and export. Do not gate core local workflows on these services.
5. Go beyond the reference with an LSP, dependency graph, impact analysis, organization-specific lint packs and CI checks. Keep the extension API versioned and test upgrades and removal.

## Reference coverage index

Source: [documentation](https://snutils.com/docs) and [public sitemap](https://snutils.com/sitemap.xml). This is a page-level discovery checklist, not a count of features, a full audit or a claim of parity. Billing, onboarding and support pages are included for classification, not a decision to duplicate a commercial model. Use original designs and authorized ServiceNow APIs. Check applicable terms before development; no proprietary implementation, private protocols or branding.

### Billing

- [ ] [Billing](https://snutils.com/docs/billing/billing)
- [ ] [Multi seat quotes](https://snutils.com/docs/billing/multi-seat-quotes)
- [ ] [Pro subscription](https://snutils.com/docs/billing/pro-subscription)

### Features

- [ ] [Ai assistant](https://snutils.com/docs/features/ai-assistant)
- [ ] [Ai builder](https://snutils.com/docs/features/ai-builder)
- [ ] [Ai data handling](https://snutils.com/docs/features/ai-data-handling)
- [ ] [Backup sync](https://snutils.com/docs/features/backup-sync)
- [ ] [Bulk invite](https://snutils.com/docs/features/bulk-invite)
- [ ] [Extension connection](https://snutils.com/docs/features/extension-connection)
- [ ] [Features](https://snutils.com/docs/features/features)
- [ ] [Instance sync](https://snutils.com/docs/features/instance-sync)
- [ ] [License keys](https://snutils.com/docs/features/license-keys)
- [ ] [Sharing](https://snutils.com/docs/features/sharing)
- [ ] [Slash commands](https://snutils.com/docs/features/slash-commands)
- [ ] [Team management](https://snutils.com/docs/features/team-management)
- [ ] [Usage data](https://snutils.com/docs/features/usage-data)

### Getting Started

- [ ] [Community vs pro](https://snutils.com/docs/getting-started/community-vs-pro)
- [ ] [Getting started](https://snutils.com/docs/getting-started/getting-started)
- [ ] [Gift keys](https://snutils.com/docs/getting-started/gift-keys)
- [ ] [Onboarding](https://snutils.com/docs/getting-started/onboarding)
- [ ] [Organization approval](https://snutils.com/docs/getting-started/organization-approval)
- [ ] [Preview features](https://snutils.com/docs/getting-started/preview-features)
- [ ] [Pro trial](https://snutils.com/docs/getting-started/pro-trial)
- [ ] [Quick start](https://snutils.com/docs/getting-started/quick-start)
- [ ] [Whats new](https://snutils.com/docs/getting-started/whats-new)

### Guide / Csdm

- [ ] [Csdm lens](https://snutils.com/docs/guide/csdm/csdm-lens)

### Guide / Getting Started

- [ ] [Basic settings](https://snutils.com/docs/guide/getting-started/basic-settings)
- [ ] [Context menu](https://snutils.com/docs/guide/getting-started/context-menu)
- [ ] [Getting started](https://snutils.com/docs/guide/getting-started/getting-started)
- [ ] [Installing](https://snutils.com/docs/guide/getting-started/installing)
- [ ] [Popup window](https://snutils.com/docs/guide/getting-started/popup-window)
- [ ] [Settings reference](https://snutils.com/docs/guide/getting-started/settings-reference)
- [ ] [Sn utils does not run](https://snutils.com/docs/guide/getting-started/sn-utils-does-not-run)

### Guide

- [ ] [Guide](https://snutils.com/docs/guide/guide)
- [ ] [Keyboard shortcuts](https://snutils.com/docs/guide/keyboard-shortcuts)

### Guide / Lists Forms Ui

- [ ] [Attachment preview](https://snutils.com/docs/guide/lists-forms-ui/attachment-preview)
- [ ] [Copy list data](https://snutils.com/docs/guide/lists-forms-ui/copy-list-data)
- [ ] [Favicon instancetag](https://snutils.com/docs/guide/lists-forms-ui/favicon-instancetag)
- [ ] [Forms](https://snutils.com/docs/guide/lists-forms-ui/forms)
- [ ] [List columns](https://snutils.com/docs/guide/lists-forms-ui/list-columns)
- [ ] [List filters](https://snutils.com/docs/guide/lists-forms-ui/list-filters)
- [ ] [Lists](https://snutils.com/docs/guide/lists-forms-ui/lists)
- [ ] [Lists forms ui](https://snutils.com/docs/guide/lists-forms-ui/lists-forms-ui)
- [ ] [Lux](https://snutils.com/docs/guide/lists-forms-ui/lux)
- [ ] [Other uis](https://snutils.com/docs/guide/lists-forms-ui/other-uis)
- [ ] [Paste screenshots files](https://snutils.com/docs/guide/lists-forms-ui/paste-screenshots-files)
- [ ] [Quick ring middle click](https://snutils.com/docs/guide/lists-forms-ui/quick-ring-middle-click)
- [ ] [Record atlas](https://snutils.com/docs/guide/lists-forms-ui/record-atlas)
- [ ] [Record inspection](https://snutils.com/docs/guide/lists-forms-ui/record-inspection)
- [ ] [Rlquery helper](https://snutils.com/docs/guide/lists-forms-ui/rlquery-helper)
- [ ] [Script editing](https://snutils.com/docs/guide/lists-forms-ui/script-editing)
- [ ] [Sn utils header](https://snutils.com/docs/guide/lists-forms-ui/sn-utils-header)
- [ ] [Tab markers](https://snutils.com/docs/guide/lists-forms-ui/tab-markers)
- [ ] [Technical names](https://snutils.com/docs/guide/lists-forms-ui/technical-names)
- [ ] [Themes](https://snutils.com/docs/guide/lists-forms-ui/themes)
- [ ] [Update set manager](https://snutils.com/docs/guide/lists-forms-ui/update-set-manager)
- [ ] [Version tools](https://snutils.com/docs/guide/lists-forms-ui/version-tools)

### Guide / Scriptsync

- [ ] [Ai agent support](https://snutils.com/docs/guide/scriptsync/ai-agent-support)
- [ ] [Browser debugger](https://snutils.com/docs/guide/scriptsync/browser-debugger)
- [ ] [Now sdk deploy](https://snutils.com/docs/guide/scriptsync/now-sdk-deploy)
- [ ] [Now sdk instance changes](https://snutils.com/docs/guide/scriptsync/now-sdk-instance-changes)
- [ ] [Scriptsync](https://snutils.com/docs/guide/scriptsync/scriptsync)
- [ ] [Vscode sync](https://snutils.com/docs/guide/scriptsync/vscode-sync)
- [ ] [Widgets](https://snutils.com/docs/guide/scriptsync/widgets)

### Guide / Sidekick

- [ ] [Client state](https://snutils.com/docs/guide/sidekick/client-state)
- [ ] [Form analyzer](https://snutils.com/docs/guide/sidekick/form-analyzer)
- [ ] [Log viewer](https://snutils.com/docs/guide/sidekick/log-viewer)
- [ ] [Related lists](https://snutils.com/docs/guide/sidekick/related-lists)
- [ ] [Session inspector](https://snutils.com/docs/guide/sidekick/session-inspector)
- [ ] [Sidekick](https://snutils.com/docs/guide/sidekick/sidekick)
- [ ] [Sidekick ai](https://snutils.com/docs/guide/sidekick/sidekick-ai)
- [ ] [Url doctor](https://snutils.com/docs/guide/sidekick/url-doctor)

### Guide / Slash Commands

- [ ] [Cheatsheet](https://snutils.com/docs/guide/slash-commands/cheatsheet)
- [ ] [Code search](https://snutils.com/docs/guide/slash-commands/code-search)
- [ ] [Code search configuration](https://snutils.com/docs/guide/slash-commands/code-search-configuration)
- [ ] [Command automations](https://snutils.com/docs/guide/slash-commands/command-automations)
- [ ] [Custom commands](https://snutils.com/docs/guide/slash-commands/custom-commands)
- [ ] [Getting started](https://snutils.com/docs/guide/slash-commands/getting-started)
- [ ] [Json editing](https://snutils.com/docs/guide/slash-commands/json-editing)
- [ ] [Query builder](https://snutils.com/docs/guide/slash-commands/query-builder)
- [ ] [Script runner](https://snutils.com/docs/guide/slash-commands/script-runner)
- [ ] [Search commands](https://snutils.com/docs/guide/slash-commands/search-commands)
- [ ] [Shared commands](https://snutils.com/docs/guide/slash-commands/shared-commands)
- [ ] [Shortcuts](https://snutils.com/docs/guide/slash-commands/shortcuts)
- [ ] [Slash commands](https://snutils.com/docs/guide/slash-commands/slash-commands)
- [ ] [Switches](https://snutils.com/docs/guide/slash-commands/switches)
- [ ] [Utility commands](https://snutils.com/docs/guide/slash-commands/utility-commands)
- [ ] [Variables helper methods](https://snutils.com/docs/guide/slash-commands/variables-helper-methods)

### Guide / Snippets

- [ ] [Creating snippets](https://snutils.com/docs/guide/snippets/creating-snippets)
- [ ] [Snippet variables](https://snutils.com/docs/guide/snippets/snippet-variables)
- [ ] [Snippets](https://snutils.com/docs/guide/snippets/snippets)
- [ ] [Using snippets](https://snutils.com/docs/guide/snippets/using-snippets)

### Troubleshooting

- [ ] [Basic auth login prompt](https://snutils.com/docs/troubleshooting/basic-auth-login-prompt)
- [ ] [Before reporting a bug](https://snutils.com/docs/troubleshooting/before-reporting-a-bug)
- [ ] [Troubleshooting](https://snutils.com/docs/troubleshooting/troubleshooting)
