local M = {}

function M.check()
  local health = vim.health
  local connection = require('nowsync_client.connection')
  health.start('NowSync local client')
  local program = vim.fn.exepath(vim.fs.normalize(connection.cmd[1]))
  if program == '' then
    return health.error(connection.cmd[1] .. ' was not found. Install nowsync or configure cmd.')
  end
  health.ok(program)
  local status = connection.status
  if status.state == 'connected' then
    health.ok('Connected with protocol ' .. status.protocol .. ' in ' .. status.root)
  elseif status.reason then
    health.warn(status.reason)
  else
    health.info('Connection ' .. status.state .. '. Use :NowSyncLocal start to connect.')
  end
end

return M
