-- Everything the user is told. Script text never gets here.
local M = {}

local outcomes = {
  account_ambiguous = 'two browsers are signed in with different accounts. Open the field from the one you want to use',
  busy = 'too many operations are running. Wait a moment and try again',
  disconnected = 'the connection to the service ended. Try again',
  file_unavailable = 'the file cannot be read or written, or is not UTF-8. Check that it exists and is not locked',
  identity_changed = 'the browser is signed in with another account than the one this file was opened with. Open the field from the browser again',
  instance_unavailable = 'the instance did not answer the browser. Check it there',
  internal_error = 'the service failed. Run nowsync doctor',
  invalid_config = 'the settings of nowsync are not valid. Run nowsync config list',
  invalid_reply = 'an unexpected answer. Update nowsync, the browser extension and this plugin',
  not_in_workspace = 'this file does not belong to a ServiceNow record. Open the field from the browser first',
  not_signed_in = 'the browser is not signed in to this instance. Sign in and try again',
  provider_disconnected = 'the browser disconnected during the request. Try again',
  provider_unavailable = 'no browser is connected to this instance. Open the instance and connect it with the NowSync extension',
  tab_unavailable = 'the browser has no usable tab for this instance. Open the instance in a tab',
  timeout = 'no answer in time. Try again',
  too_large = 'the text is too large to transfer',
  unsupported = 'the running service does not support this. Update nowsync and run nowsync stop',
}

local fields = {
  denied = 'access to this field was denied. Check your roles on the instance',
  hidden = 'the instance does not show this field. Check your roles on the instance',
  missing = 'the record or field does not exist on the instance',
}

function M.explain(err)
  if err.outcome == 'incompatible_major' then
    if err.upgrade == 'client' then
      return 'this plugin is too old for the nowsync service. Update this plugin'
    end
    return 'the nowsync service is too old for this plugin. Update nowsync, then run nowsync stop'
  elseif err.outcome == 'not_connected' then
    local status = require('nowsync_client.connection').status
    return 'not connected' .. (status.reason and ': ' .. status.reason or '. Run :NowSyncLocal start')
  end
  return fields[err.access] or outcomes[err.outcome] or 'the service refused the request'
end

function M.info(text) vim.notify('NowSync: ' .. text, vim.log.levels.INFO) end
function M.warn(text) vim.notify('NowSync: ' .. text, vim.log.levels.WARN) end

--- The contract allows neither control characters nor invalid UTF-8 in a path.
function M.printable(path) return not path:find('%c') and vim.fn.list2str(vim.fn.str2list(path)) == path end

return M
