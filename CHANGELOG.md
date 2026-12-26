# Changelog

## Unreleased

- Nineteen more fields can be opened, refreshed, compared and pulled: widget client scripts and link functions, UI actions, UI pages, UI macros, catalog client scripts, scheduled scripts, fix scripts, script actions, scripted REST resources, Angular providers, Service Portal style sheets, and headers and footers. They cannot be pushed yet.

## 0.2.0 (unreleased)

- Release builds show the version and commit in `version`, `doctor` and the installation record.
- Unsigned packages cover Windows x64, Linux x64 and arm64, and macOS Intel and Apple silicon. The release includes checksums, a browser extension zip, the Neovim plugin, a VS Code package and the files for an Arch Linux package.
- Every system package also holds the user guide, the troubleshooting page, the privacy policy and `THIRD-PARTY-NOTICES.txt` with the licences of the code in the program. The Arch Linux package installs them too.
- On Windows, `nowsync install` no longer takes the program in the current folder for the one on PATH.
- Installation checks the target system before replacement and warns when switching to an older numbered version.
- Neovim has a file explorer and can pull a scope.
- The popup recognises records opened by a query link and has commands to copy a sys_id, link or query and to open the table list.
- A declined push no longer stays in the queue. Rejected texts can be exported, and only two queue backups are kept.
- `nowsync doctor --trace FILE` saves a report without names, texts or paths.
