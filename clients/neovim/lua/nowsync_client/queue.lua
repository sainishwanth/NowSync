-- The jobs of the service, newest first. An unknown one can be checked, which
-- only reads from the instance.
local api = vim.api
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local receipt = require('nowsync_client.receipt')
local scratch = require('nowsync_client.scratch')
local M = {}

--- Returns the lines and the position in the list of the job on each line.
local function render(jobs)
  local lines, at = { 'Press Enter on an unknown job to check it on the instance. This only reads.', '' }, {}
  for index = #jobs, 1, -1 do
    local job = jobs[index]
    for _, line in ipairs({
      'Job ' .. job.jobId .. ': ' .. receipt.describe(job),
      '    ' .. job.origin .. '  ' .. (job.name or job.recordId) .. '  ' .. job.table .. '.' .. job.field,
      '    User ' .. receipt.named(job.user) .. ', scope ' .. receipt.named(job.scope)
        .. ', update set ' .. receipt.named(job.updateSet),
      '    Changed ' .. job.updatedAt .. ', from revision ' .. job.baseRevision,
      '',
    }) do
      lines[#lines + 1] = line
      at[#lines] = index
    end
  end
  return lines, at
end

local function show(jobs)
  vim.cmd('tab split')
  local lines, at = render(jobs)
  local buf = scratch.page('queue', lines)
  local checking = {}
  vim.keymap.set('n', '<CR>', function()
    local index = at[api.nvim_win_get_cursor(0)[1]]
    local job = index and jobs[index]
    if not job or job.state ~= 'unknown' then
      return messages.info('only a job with an unknown result can be checked')
    end
    if checking[index] then return end
    checking[index] = true
    connection.request('job.reconcile', { jobId = job.jobId }, function(err, result)
      checking[index] = nil
      if err then return messages.warn(messages.explain(err)) end
      jobs[index] = result
      receipt.tell(result)
      if not api.nvim_buf_is_valid(buf) then return end
      lines, at = render(jobs)
      scratch.fill(buf, table.concat(lines, '\n'))
    end)
  end, { buffer = buf })
end

function M.show()
  connection.request('job.list', vim.empty_dict(), function(err, result)
    if err then return messages.warn(messages.explain(err)) end
    if #result.jobs == 0 then return messages.info('the queue is empty') end
    show(result.jobs)
    -- The first job, not the hint above it.
    api.nvim_win_set_cursor(0, { 3, 0 })
  end)
end

return M
