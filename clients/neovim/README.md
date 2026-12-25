# NowSync for Neovim

Open projected ServiceNow fields, save locally, compare with the browser's
current read and push after a review. Requires Neovim 0.10+ and the Go `nowsync` executable. No Lua
dependencies. On Linux, macOS or Windows, put the binary on PATH or set
`cmd` to its absolute path. Use a signed-in, connected NowSync browser tab
for open, refresh, diff, conflict, push, report and checking a job. Keep other sync plugins in separate workspaces.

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

A UI starts one `nowsync connect` child automatically. For optional settings
use the lazy.nvim `opts` table or call this during startup.

```lua
require("nowsync_client").setup({
  cmd = { "/path/to/nowsync" }, -- omit the connect argument
  autostart = false,
})
```

Run `:NowSyncLocal start` if autostart is off, then open a field from the
browser. Use Tab to complete commands.

| Command | Effect |
| --- | --- |
| `:NowSyncLocal info` | Resolve the file's record and base revision locally |
| `:NowSyncLocal status` | Show connection, workspace and current file state |
| `:NowSyncLocal refresh` | Read again, preserving local and unsaved edits |
| `:NowSyncLocal diff` | Compare base, local disk and remote in a disposable tab |
| `:NowSyncLocal push` | Review the saved text, then send it once after a yes |
| `:NowSyncLocal conflict` | Show base, local and remote, then keep local or remote |
| `:NowSyncLocal history` | Pick a saved version and view it read-only |
| `:NowSyncLocal queue` | List the jobs and check one with an unknown result |
| `:NowSyncLocal report` | List the records in the current update set |
| `:NowSyncLocal stop` | Stop this editor's child and retries |
| `:NowSyncLocal start` | Connect or retry immediately |

**Writes stay local.** `:w`, `:wa` and autosave never push. A modified file
differs from its stored base. Use `:w` before diff to include your latest
edits. Close any view with `:tabclose`.

### Push

Allow it once per instance with `nowsync push enable <origin>`, which explains
the limit of the check. Production instances stay read-only.

1. Save the file and run `:NowSyncLocal push`.
2. Read the review. It shows the instance, user, scope, update set, revision
   and both texts. A blocked push says why and cannot be sent.
3. Press Enter in the upper window and choose yes. Any other answer cancels
   the push, and so does closing one of its windows or leaving Neovim.

The text is sent once and never again by itself. The result is one of

| Result | Meaning |
| --- | --- |
| verified | The instance has the text and the update set has captured it |
| saved, capture not proven | The instance has the text. Check the update set |
| rejected | The instance did not save the text |
| held | Nothing was sent. The reason follows |
| conflict | The text on the instance is another one. Run `conflict` |
| unknown | The update may or may not have arrived. Run `queue` before you push again |

In the queue press Enter on an unknown job to check it. This only reads.
Held and conflict jobs stay until `nowsync job discard <id>`.

### Conflict

Press Enter in the upper window to choose. Keep local leaves the file as it
is and makes the text on the instance its new base, so that you can push it.
Keep remote replaces the file and saves your text in the history. Closing the
comparison changes nothing.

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
