# Preparing an unsigned NowSync release

## Prepare the source

1. Choose a three-part numeric version in `packaging/VERSION`. Use the same number in `clients/browser/public/manifest.json` and `clients/vscode/package.json`. Refresh the VS Code lockfile's package version. Record user-visible changes in `CHANGELOG.md`.
2. Work from a clean checkout at the repository root. Use the Go toolchain from `go.mod`, Node 26 and the checked-in npm lockfiles. Use a private test root, for example `export NOWSYNC_ROOT="$(mktemp -d /tmp/ns.XXXXXXXX)"` on Linux. Keep this variable set for all tests and smoke checks. Stop any test service before removing its temporary folder.
3. Run `go vet ./...` and `go test -race ./...`. The packaging tests compare the built program with both client versions. In each of `clients/browser` and `clients/vscode`, run `npm ci` and `npm test`. In `clients/vscode` also run `npm run package`. Check that `git status --porcelain` is empty.
4. From the repository root run `go run ./packaging release`. It checks both built clients, replaces previous NowSync outputs in `dist/` and writes five native zips, a standalone browser zip, the Neovim plugin, a VSIX, the Arch package files and SHA256SUMS. Save any earlier builds elsewhere first. In `dist/` run `sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS` on macOS. In PowerShell compare `Get-FileHash` results with the list.
5. Rebuild with identical source, commit, toolchain and client inputs and compare the checksum lists. On each supported machine, extract its zip and check the inner sums. Run the extracted program's `version --json`, `install --browser chrome` and `doctor --json` in a private root. Check the version and commit against the tag and the program entry in `program/install.json`. An isolated root without a running service or editor may report diagnostic problems. Exercise update, repair, rollback and removal with disposable data. Never use a real instance for these checks.

## Local builds

Run `go run ./packaging` for this machine or pass one or more targets, for example `go run ./packaging windows/amd64 linux/amd64 linux/arm64 darwin/arm64 darwin/amd64`. The zips appear at the repository root and include the browser build when present. The x64 packages use Go's name `amd64`. Check the filename before launching. The OS can reject a foreign binary before the installer runs.

Use `go run ./packaging all` for the seven zips and their checksums in `dist/` without the VSIX and the Arch package. It requires a built browser extension. Only `release` prepares the full set. Packaging sets the version and Git revision at link time and marks a modified checkout with `-dirty`. A plain `go build ./cmd/nowsync` reports `dev`.

## Arch Linux package

`packaging/aur` holds a `PKGBUILD` with marks for the version and checksums. `release` fills them in and writes `nowsync-<version>-aur.zip`. Test it by unpacking it beside the other release files and running `makepkg` there; it uses files that are already in the folder.

Do not publish it to the AUR yet. The AUR needs a download that works without signing in, and this repository is private. The project also needs a licence that permits redistribution, and the `license` line has to name it. Then publish the release, generate `.SRCINFO` with `makepkg --printsrcinfo`, and push both files and the install script from the maintainer's own AUR account.

## Review a draft

Run **Unsigned release** manually in Actions for an artifact-only rehearsal. After reviewing it, a maintainer can push a tag matching `v` plus the version. Only that push can create a draft. Download the workflow artifact, verify its sums and compare the draft assets, tag commit and release notes. A maintainer decides separately whether to publish. If verification fails, leave the draft unpublished and prepare a corrected version.

## Roll back

Close the editors and disconnect the browser extension. Preserve local drafts and queued work. Run the installed `nowsync install --rollback` to swap the executable with the last intact copy. If unavailable, verify the previous archive and run its extracted installer. Restore the matching unpacked browser extension and VSIX separately. Run `nowsync version` and `nowsync doctor` before reconnecting. Rollback leaves the database, settings, history and scripts in place. If the older program cannot read the database, reinstall the newer build and keep the data. A binary rollback cannot undo a remote update.

## Distribution work still required

These builds are unsigned. Checksums detect changes only when compared with a trusted list. Windows still needs an Authenticode certificate, protected signing and timestamping, and verification on a clean Windows machine. macOS needs Apple Developer ID signing, hardened runtime configuration, notarization, stapling to a supported distribution format and Gatekeeper testing. Neither store is configured. The browser store needs a publisher account, permission and privacy disclosures, review and confirmation of the extension ID against native host registration. VS Code Marketplace needs a verified publisher identity, listing, licensing review and separate submission. No signing or store credentials belong in this workflow.
