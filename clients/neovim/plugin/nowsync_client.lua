if vim.g.loaded_nowsync_client then
  return
end
vim.g.loaded_nowsync_client = true

if vim.fn.has('nvim-0.10') == 0 then
  vim.notify('nowsync_client needs Neovim 0.10 or newer', vim.log.levels.WARN)
  return
end

require('nowsync_client').enable()
