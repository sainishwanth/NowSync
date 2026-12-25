local M = {}

function M.check()
  local health = vim.health
  local connection = require('nowsync_client.connection')
  health.start('NowSync local client')
  local program = require('nowsync_client.process').program(connection.cmd[1])
  if program == '' then
    health.error(connection.cmd[1] .. ' was not found. Install nowsync or configure cmd.')
  else
    health.ok(program)
  end
  local status = connection.status
  if status.state == 'connected' then
    health.ok('Connected with protocol ' .. status.protocol .. ' in ' .. status.root)
  else
    local version = connection.major .. '.' .. connection.minor
    local detail = 'Connection ' .. status.state .. '. Client protocol ' .. version .. '. '
    if status.reason then
      health.warn(detail .. status.reason)
    else
      health.info(detail .. 'Use :NowSyncLocal start to connect.')
    end
  end
end

return M
