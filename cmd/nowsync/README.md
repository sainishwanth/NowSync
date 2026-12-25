# nowsync

One program: the command line, the local service, the browser's native host and the editors' connection.
`nowsync help` lists every command. The messages are described in [contracts/v1](../../contracts/v1/README.md).

## First steps

```text
nowsync host install --browser all --extension-id <ID from the browser's extensions page>
nowsync config set default-editor neovim
nowsync config set editor.neovim <terminal> -e nvim {file}
nowsync doctor
```

`--browser all` installs for the browsers it finds. Name one browser to install for it anyway.
A later install without `--extension-id` keeps the extension and points the browser to this copy of nowsync.
Registrations that belong to another program are reported as `foreign` and never changed.

## Settings

`nowsync config set <key>` without a value returns a setting to its default.

| Key | Values | Default |
| --- | --- | --- |
| `default-editor` | `neovim`, `vscode`, `ask`, `none` | `ask` |
| `editor.neovim`, `editor.vscode` | A program and its arguments | Not started by nowsync |
| `workspace` | Absolute path of a folder | `NowSync` in your home folder |

The file is `nowsync/config.json` in `~/.config` (or `XDG_CONFIG_HOME`) on Linux,
`NowSync/config.json` in `~/Library/Application Support` on macOS and in `%AppData%` on Windows:

```json
{
  "defaultEditor": "vscode",
  "editors": {
    "vscode": ["/usr/bin/code", "{file}"]
  },
  "workspace": "/home/dev/NowSync"
}
```

An editor that is already connected is always used first. Otherwise nowsync starts the program:

- `{file}` in an argument becomes the path of the opened file.
- Every argument is passed literally. There is no shell, so quotes, `$` and `~` have no special meaning.
- `config set` looks the program up once and stores its absolute path. Windows batch files are refused, because
  Windows would interpret their arguments; use `Code.exe` instead of `code.cmd`.
- The command comes from this file only. A browser can name an editor, never a command.

## Files

Scripts are at `<workspace>/<instance>/<scope>/<table>/<name>.<field>.js`. The template of a widget ends in
`.template.html` and its CSS in `.css.css`. When two records would share a name, the
later one gets part of its sys_id. The database, not the name, decides which record a file belongs to, so a renamed or
copied file is not connected to a record.

Local edits are never overwritten. `refresh` keeps them, reports it and exits with 1; `diff` shows both versions.

At startup the service deletes finished jobs older than 30 days and all but the three newest database backups.
Held and conflict jobs stay until `nowsync job discard <id>`. Add `--export FILE` to save the text to a new file first.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Request failed; also: the versions differ (`diff`), local edits were kept (`refresh`), problems found (`doctor`) |
| 2 | Wrong usage |
| 3 | The service is already running (`daemon`) |
| 4 | Permission refused |
| 5 | Incompatible protocol |
| 6 | Startup failure or timeout |
| 7 | Database failure |
| 8 | Job not found |
| 9 | Operation refused; the message says what to do next. `diff` uses it for every failed request |

With `--json`, results go to stdout and errors to stderr, both as JSON.

## NOWSYNC_ROOT

A private absolute path that replaces every folder above, for tests and trials: database, socket, `config.json`,
`workspace/` and `browsers/` (native host manifests, which real browsers then do not see). Keep it short on Linux and
macOS, where socket paths are limited to about 104 bytes.
