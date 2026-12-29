-- Says what is known about a job. Only full proof is called verified, and
-- whatever this version does not know is unknown.
local messages = require('nowsync_client.messages')
local M = {}

local pending = { staged = true, checking = true, awaiting_approval = true, ready = true }

--- A user, scope or update set.
function M.named(thing) return thing and thing.name .. ' (' .. thing.id .. ')' or 'unknown' end

local function summary(job)
  local set = job.updateSet and 'the update set ' .. job.updateSet.name or 'the update set'
  local state = job.state
  if state == 'verified' and job.value == 'matched' and job.capture == 'proven' then
    return 'verified: the instance has the text' .. (job.revision and ' as revision ' .. job.revision or '')
      .. ', and ' .. set .. ' has captured it'
  elseif state == 'saved' then
    return 'saved on the instance, capture not proven: it may be missing in ' .. set
  elseif state == 'rejected' and (vim.tbl_contains(job.problems, 'not_sent') or vim.tbl_contains(job.problems, 'update_rejected')) then
    return 'rejected: the update was not sent'
  elseif state == 'abandoned' then
    return 'abandoned: you gave up this push, and its text may be on the instance'
  elseif state == 'rejected' then
    return 'rejected: ' .. (job.value == 'not_saved' and 'the instance still has the old text' or 'the text was not saved')
  elseif state == 'conflict' and job.value then
    return 'conflict: the update was sent, but the instance has other text now'
  elseif state == 'conflict' or state == 'held' then
    return state .. ': the update was not sent'
  elseif pending[state] then
    return state:gsub('_', ' ') .. ': the update was not sent yet'
  elseif state == 'discarded' then
    return 'discarded'
  elseif state == 'dispatching' or state == 'verifying' then
    return 'unknown yet: the service is still sending or checking the update'
  elseif state == 'unknown' and job.value == 'matched' then
    return 'unknown: the instance has the text, but its capture could not be checked'
  end
  return 'unknown: the update may or may not have reached the instance'
end

function M.describe(job)
  local parts = { summary(job) }
  for _, problem in ipairs(job.problems) do
    parts[#parts + 1] = messages.explain({ outcome = problem })
  end
  return table.concat(parts, '. ')
end

--- Tells the user the result of a push or of a later check.
function M.tell(job)
  local text = M.describe(job)
  if vim.startswith(text, 'verified') then return messages.info(text) end
  if vim.startswith(text, 'unknown') then
    text = text .. '. Do not push it again before :NowSyncLocal queue shows a result'
  end
  messages.warn(text)
end

return M
