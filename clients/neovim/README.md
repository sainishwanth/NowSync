# NowSync for Neovim

Open projected ServiceNow fields, save locally, compare with the browser's
current read and push after a review. Requires Neovim 0.10+ and the Go `nowsync` executable. No Lua
dependencies. On Linux, macOS or Windows, put the binary on PATH or set
`cmd` to its absolute path. A bare name is looked up in the absolute folders of
PATH only, never in the current folder. Use a signed-in, connected NowSync browser tab
for pull, remote open, refresh, diff, conflict, push, report, review and checking a job. Keep other sync plugins in separate workspaces.

## Install from a release

Unpack `nowsync-<version>-neovim.zip` into a folder that can stay, then use the
**Manual** method below with that folder.

## Install from the monorepo

Choose one method. Only `clients/neovim` belongs on the runtime path.
Replace example paths with your checkout. Use forward slashes on Windows.

**lazy.nvim** — add to your plugin list

```lua
{
  dir = "/path/to/NowSync/clients/neovim",
  name = "nowsync-client",
  main = "nowsync_client",
  lazy = false,
  opts = { cmd = { "nowsync" } },
}
```

**vim.pack** — on Neovim 0.12+, use a local Git URL for the monorepo
containing the plugin. This installs the committed version. For a working
tree with uncommitted edits use the manual method.

```lua
vim.pack.add({
  { src = "file:///path/to/NowSync", name = "nowsync-client" },
}, {
  load = function(plugin)
    vim.opt.runtimepath:prepend(plugin.path .. "/clients/neovim")
    vim.cmd.runtime("plugin/nowsync_client.lua")
  end,
})
```

**Manual** — add to init.lua before plugin loading

```lua
vim.opt.runtimepath:prepend("/path/to/NowSync/clients/neovim")
```

For help tags run `:helptags /path/to/NowSync/clients/neovim/doc` using the
installed directory. See `:help nowsync-client` and `:checkhealth nowsync_client`.

## Use

On a projected file, use `:NowSyncLocal browser` to open the record, `:NowSyncLocal link` to copy its link or `:NowSyncLocal sys_id` to copy its ID. The copy commands use the `+` clipboard. The system default browser opens. It may use another profile.

A UI starts one `nowsync connect` child automatically. For optional settings
use the lazy.nvim `opts` table or call this during startup.

```lua
require("nowsync_client").setup({
  cmd = { "/path/to/nowsync" }, -- omit the connect argument
  autostart = false,
})
```

Run `:NowSyncLocal start` if autostart is off, then open a field from the
browser. Tab completes commands, known instance URLs for `pull` and relative
workspace paths for `open`. Run `:checkhealth nowsync_client` to see the
program, connection and negotiated protocol version (client version offline).

| Command | Effect |
| --- | --- |
| `:NowSyncLocal find [text]` | Find a script by name on a connected instance |
| `:NowSyncLocal find-cancel` | Ignore a pending search result locally |
| `:NowSyncLocal explorer` | Browse local files by instance, scope and table |
| `:NowSyncLocal open <path>` | Open a workspace file, completing one directory at a time |
| `:NowSyncLocal pull <origin> <scope>` | Read the scope into the workspace |
| `:NowSyncLocal info` | Resolve the file's record and base revision locally |
| `:NowSyncLocal status` | Show connection, workspace and current file state |
| `:NowSyncLocal refresh` | Read again, preserving local and unsaved edits |
| `:NowSyncLocal diff` | Compare base, local disk and remote in a disposable tab |
| `:NowSyncLocal push` | Review the saved text, then send it once after a yes |
| `:NowSyncLocal conflict` | Show base, local and remote, then keep local or remote |
| `:NowSyncLocal history` | Pick a saved version and view it read-only |
| `:NowSyncLocal queue` | List the jobs and check one with an unknown result |
| `:NowSyncLocal report` | List the records in the current update set |
| `:NowSyncLocal review` | List every entry of that set, with what to look at. Enter opens one |
| `:NowSyncLocal stop` | Stop this editor's child and retries |
| `:NowSyncLocal start` | Connect or retry immediately |

**Writes stay local.** `:w`, `:wa` and autosave never push. A modified file
differs from its stored base. Use `:w` before diff to include your latest
edits. Close the explorer with `:close` and comparison tabs with `:tabclose`.

**Modelines are ignored in the workspace,** because they are text from the
instance. This also holds before the plugin has connected, but the plugin must
be loaded before the file is read: do not load it lazily. Files elsewhere keep
your `modeline` setting.

### Find a script

Click **Connect** in the browser extension. Run `:NowSyncLocal find`, check the
host, type part of a name and press Enter. Or run `:NowSyncLocal find Greeting`.
Find uses the active NowSync file's instance, otherwise the only connected
instance or one you choose. Pick a result by name, type and scope. Choose a
field if asked, or **All fields** for a widget. Files open in this Neovim and
keep local edits. All fields skips unreadable fields and names them. Check
warnings for hidden matches and denied, missing, incomplete or unsearched
tables. The progress message names the host.

No picker plugin is needed. To bind a key:

```lua
vim.keymap.set('n', '<leader>nf', require('nowsync_client').find)
```

Cancel the picker or start another search to ignore the previous result.
While waiting, use `:NowSyncLocal find-cancel` or `:lua require('nowsync_client').cancel_find()`.
This sends no cancel message to the browser. Another editor or CLI search on
the same instance through that browser stops the old one before its next request.

### Browse and pull

Run `:NowSyncLocal explorer`. Enter expands or closes a folder and opens a
file. Press `d` to compare, `r` to refresh one field or `R` to rescan the open
folders. Only visible files need state lookups. Synced and modified compare
disk with the saved base. Unsaved refers to this editor. A file with no
record can still be opened locally.

To populate the workspace, connect the instance in the browser and run

```vim
:NowSyncLocal pull https://acmedev.service-now.com x_acme_app
```

Use the technical scope name or `global`. One separate `nowsync pull` process
reads up to four fields at once. The tab shows elapsed time until the CLI
returns its JSON report. Press `c` to cancel. Closing the tab leaves the pull
running. Use `:NowSyncLocal pull` alone to return to it or the last report.

The report lists each field and any incomplete or unsupported tables.
Enter opens an opened or kept file. Kept means local edits remain. Failures,
kept fields, cancelled reads and incomplete tables prevent full success.
Cancellation can leave completed files on disk. If the process exits without
a report, rescan with `R` and check open buffers. Neither action pushes.

### Push

Allow it once per instance with `nowsync push enable <origin>`, which explains
the limit of the check. An instance that NowSync treats as production stays
read-only, unless you marked it with `nowsync push not-production <origin>` in a
terminal. The review then says so.

1. Save the file and run `:NowSyncLocal push`.
2. Read the review. It shows the instance, user, scope, update set, revision
   and both texts. If the record changed but this field on the instance matches
   your base exactly, it says so in one line and you can push. A blocked push
   says why and cannot be sent.
3. Press Enter in the upper window and choose yes. Any other answer cancels
   the push, and so does closing one of its windows or leaving Neovim.

The text is sent once and never again by itself. The result is one of

| Result | Meaning |
| --- | --- |
| verified | The instance has the text and the update set has captured it |
| saved, capture not proven | The instance has the text. Check the update set |
| rejected | The instance did not save the text, or the update never left the browser. The reason follows |
| held | Nothing was sent. The reason follows |
| conflict | The text on the instance is another one. Run `conflict` |
| unknown | The update may or may not have arrived. Run `queue` before you push again |

In the queue press Enter on an unknown job to check it. This only reads.
While the instance does not have the pushed text, the job stays unknown for two
minutes after the push, because the instance may still be saving. Check it
again after that.
If it can never be settled, `nowsync job abandon <id>` gives it up; the queue
then shows it as abandoned. Its text can still arrive, so the file can only be
pushed after `nowsync conflict <file> --keep local` or `--keep remote`.
Held, conflict, rejected and abandoned jobs stay until
`nowsync job discard <id>`. `nowsync job export <id> <FILE>` saves their text.

### Review

`:NowSyncLocal review` only reads. It opens a read-only tab for the current update
set of the instance that this file is from. First come the things to look at, such
as deletions, a Default set or hidden entries. These checks read the list, not the
scripts, so they never show that a set is safe. Then come possible overlaps:
entries with the same name in another update set in progress. Press Enter on an
entry to open it as a file, if NowSync supports its table. Reading update sets
usually needs an administrator role on the instance.

### Conflict

Press Enter in the upper window to choose. Keep local leaves the file as it
is and makes the text on the instance its new base, so that you can push it.
Keep remote replaces the file and saves your text in the history. Closing the
comparison changes nothing.

The status line keeps the file state and adds the last browser report, for example `NowSync synced · acmedev · Global · Greeting work · 2m ago`. It warns about Default, a closed set or production. `?` means unknown. `Default?` means the browser did not say whether the set is Default. `production (last known)` stays when the browser or the service is no longer connected. If browsers differ, check the accounts and sets. If the browser is not connected, connect it for this instance. `context unavailable` means that the service is older or did not answer.

`:NowSyncLocal context` shows the user, set state, push setting and any not-production mark. This does not read the instance. Push checks again. An older service still shows file status.

No default shortcuts. Each command has a normal-mode
`<Plug>(NowSyncLocal-<command>)` mapping. For example

```lua
vim.keymap.set("n", "<leader>nd", "<Plug>(NowSyncLocal-diff)")
vim.opt.statusline:append(" %{v:lua.require'nowsync_client'.statusline()}")
```

## Tests

Run `nvim -l clients/neovim/tests/run.lua` from the repository root or
`nvim -l tests/run.lua` here. An optional argument filters test names.
Each case gets a separate private root. The integration case uses a local
Go toolchain and cached modules to build the CLI offline and a Lua browser
double. It skips when Go is absent or Unix socket creation is forbidden.
Windows symlink coverage needs permission to create links.
