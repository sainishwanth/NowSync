# NowSync for VS Code

Opens a script that the local `nowsync` service has projected into a file. Saving writes that file only. It does not push to the instance.

## Install

Build this folder (`npm ci && npm run package`) and install the `.vsix`, or run the extension from this checkout. The program it talks to is the `nowsync` command from the repository root.

Set **NowSync: Binary** (`nowsync.binary`) to that program. The setting is for this computer. A workspace cannot change it. The extension does not run in an untrusted workspace.

## Commands

Refresh, Compare with instance, Show record, Reconnect, and Open workspace folder. They appear when the service is connected, except Reconnect, which is always available.

The status bar shows the connection, the instance, when the file differs from what was opened, and a production warning.

## Limits

- One `nowsync connect` process per window.
- A dirty document is not reloaded.
- Save As drops the record identity, because the new path is not the projected file.
- Line-ending settings are left as you set them. If a save changes the bytes because of those settings, the status bar still says the file differs.
