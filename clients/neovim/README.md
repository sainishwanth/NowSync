# NowSync for Neovim

Open projected ServiceNow fields, save locally and compare with the browser's
current read. Requires Neovim 0.10+ and the Go `nowsync` executable. No Lua
dependencies. On Linux, macOS or Windows, put the binary on PATH or set
`cmd` to its absolute path. Use a signed-in, connected NowSync browser tab
for open, refresh and diff. Keep other sync plugins in separate workspaces.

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
| `:NowSyncLocal stop` | Stop this editor's child and retries |
| `:NowSyncLocal start` | Connect or retry immediately |

**Writes stay local.** A modified file differs from its stored base.
Use `:w` before diff to include your latest edits. Close the comparison with
`:tabclose`. No push, staging or queue management is included.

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
