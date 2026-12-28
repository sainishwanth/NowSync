-- The records in the current update set of the instance that the file is from.
local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local receipt = require('nowsync_client.receipt')
local scratch = require('nowsync_client.scratch')
local M = {}

local function show(result)
  local count = #result.records
  local lines = {
    'Instance    ' .. result.origin,
    'User        ' .. receipt.named(result.user),
    'Update set  ' .. receipt.named(result.updateSet) .. ', ' .. result.updateSet.state,
    '',
    count .. (count == 1 and ' record' or ' records'),
  }
  for _, record in ipairs(result.records) do
    lines[#lines + 1] = '    ' .. record.table .. '  ' .. record.recordId .. '  ' .. (record.name or '')
  end
  if result.hidden > 0 then
    lines[#lines + 1] = result.hidden .. (result.hidden == 1 and ' entry is' or ' entries are') .. ' hidden from this user'
  end
  if result.unnamed > 0 then
    lines[#lines + 1] = result.unnamed .. (result.unnamed == 1 and ' entry names' or ' entries name') .. ' no single record'
  end
  vim.cmd('tab split')
  scratch.page('report', lines)
end

function M.show()
  buffers.request('workspace.resolve', function(_, record)
    messages.info('reading the update set. A large one takes a while')
    connection.request('report.updates', { origin = record.origin }, function(err, result)
      if err then return messages.warn(err.outcome == 'field_unavailable' and messages.no_sets or messages.explain(err)) end
      show(result)
    end)
  end)
end

return M
