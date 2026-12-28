-- Explicit push: stage the saved text, review it, and commit after a yes.
-- Nothing here runs from an autocommand, so a write can never push.
local api = vim.api
local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local receipt = require('nowsync_client.receipt')
local scratch = require('nowsync_client.scratch')
local M = {}

-- The push under way, from staging to its result:
-- {buf, job, approval, waiting, origin, bufs, sent}
local active

--- Ends a push that was not sent. The text stays in the file.
local function cancel(review)
  if active ~= review or review.sent then return end
  active = nil
  -- This can run while one of the windows closes or the connection ends.
  vim.schedule(function()
    scratch.close(review.bufs)
    -- Without an answer the approval still expires, and nothing can use it.
    if review.waiting then connection.request('edit.cancel', { jobId = review.job }, function() end) end
  end)
end

-- The service answers with these before it sends anything to the instance.
local unsent = { approval_expired = true, busy = true, invalid_params = true, job_not_found = true, unsupported = true, wrong_state = true }

local function commit(review)
  -- connection.request() would keep the commit and send it after a reconnect.
  if connection.status.state ~= 'connected' then
    cancel(review)
    return messages.warn(messages.explain({ outcome = 'not_connected' }) .. '. Nothing was pushed')
  end
  review.sent = true
  scratch.close(review.bufs)
  connection.request('edit.commit', { jobId = review.job, reviewId = review.approval }, function(err, job)
    active = nil
    if not err then
      receipt.tell(job)
      if job.state == 'verified' then buffers.check(review.buf) end
    elseif unsent[err.outcome] then
      messages.warn(messages.explain(err) .. '. Nothing was pushed')
      connection.request('edit.cancel', { jobId = review.job }, function() end)
    else
      -- The answer is lost, not the update. Sending it again could overwrite another edit.
      receipt.tell({ state = 'unknown', problems = {} })
    end
  end)
end

local function decide(review)
  local yes = 'Yes, push once'
  vim.ui.select({ 'No, keep it local', yes }, {
    prompt = 'Push this text to ' .. review.origin .. '?',
  }, function(answer)
    if active ~= review or review.sent then return end
    if answer == yes then return commit(review) end
    cancel(review)
    messages.info('push cancelled. The text stays in the file')
  end)
end

--- Somebody changed another field of the record. The instance names only the last change.
local function moved_text(moved, now)
  local last = (moved.updatedBy and ' by ' .. moved.updatedBy or '') .. (moved.updatedOn and ' on ' .. moved.updatedOn .. ' UTC' or '')
  return ('The record changed since you last read it, this field did not: revision %s, now %s.'):format(moved.fromRevision, now)
    .. (last ~= '' and ' Last change' .. last .. '.' or '')
end

local function show(review, result)
  local job, named = result.job, receipt.named
  review.waiting = job.state == 'awaiting_approval'
  local reasons = vim.list_slice(result.preconditions)
  -- Anything but a date is no statement of the user.
  local since = result.notProductionSince
  local marked = result.production and type(since) == 'string' and since:match('^%d%d%d%d%-%d%d%-%d%d$')
  if result.production and not marked and not vim.list_contains(reasons, 'production') then reasons[#reasons + 1] = 'production' end
  local allowed = review.waiting and result.reviewId and #reasons == 0
  review.approval, review.origin = result.reviewId, job.origin
  local lines = {
    'Push ' .. (job.name or job.recordId) .. ' to ' .. job.origin,
    '',
    'Field       ' .. job.table .. '/' .. job.recordId .. '.' .. job.field,
    'User        ' .. named(result.user),
    'Scope       ' .. named(result.scope),
    'Update set  ' .. named(result.updateSet) .. (result.updateSet and ', ' .. result.updateSet.state or ''),
    'Instance    revision ' .. result.remoteRevision,
    '',
  }
  if result.recordMoved then
    vim.list_extend(lines, { moved_text(result.recordMoved, result.remoteRevision), '' })
  end
  if marked then
    vim.list_extend(lines, { 'NowSync treats this instance as production. You marked it as not production on ' .. marked .. '.', '' })
  end
  if allowed then
    lines[#lines + 1] = 'Press Enter here to decide. Closing this review cancels it.'
  else
    lines[#lines + 1] = 'This push is blocked. Nothing was sent.'
    for _, reason in ipairs(reasons) do
      lines[#lines + 1] = '- ' .. messages.explain({ outcome = reason })
    end
  end
  review.bufs = scratch.review('push', lines, { { 'instance', result.remote }, { 'saved', result['local'] } })
  if allowed then
    vim.keymap.set('n', '<CR>', function() decide(review) end, { buffer = review.bufs[1] })
  end
  for _, buf in ipairs(review.bufs) do
    api.nvim_create_autocmd('BufWipeout', { buffer = buf, callback = function() cancel(review) end })
  end
end

--- Calls done(result), or failed() after telling the user why there is none.
local function ask(method, params, done, failed)
  connection.request(method, params, function(err, result)
    if not err then return done(result) end
    messages.warn(messages.explain(err) .. '. Nothing was pushed')
    if failed then failed() end
  end)
end

local function stage(buf, record)
  if active then return messages.warn('another push is not finished. Close its review first') end
  local review = { buf = buf, bufs = {} }
  active = review
  ask('edit.stage', {
    path = record.path,
    intent = 'explicit',
    -- Never the same again, also after the process number is reused.
    operationId = vim.fn.sha256(assert(vim.uv.random(32))),
  }, function(job)
    -- A review that fails or gets lost can still be waiting in the service.
    review.job, review.waiting = job.jobId, true
    ask('edit.review', { jobId = job.jobId }, function(result)
      if pcall(show, review, result) then return end
      cancel(review)
      messages.warn('cannot show the review. Nothing was pushed')
    end, function() cancel(review) end)
  end, function() active = nil end)
end

--- Neovim ends: cancel an open review while there is still a connection.
function M.leave()
  local review, answered = active, false
  if not review or review.sent or not review.waiting or connection.status.state ~= 'connected' then return end
  active = nil
  connection.request('edit.cancel', { jobId = review.job }, function() answered = true end)
  vim.wait(1000, function() return answered end, 5)
end

function M.push()
  if vim.bo.modified then return messages.warn('save the file first. Only saved text is pushed') end
  buffers.request('workspace.resolve', function(buf, record)
    if record.state == 'synced' then
      return messages.info('nothing to push: the file is the same as its base')
    end
    ask('push.status', { origin = record.origin }, function(status)
      if not status.enabled then
        return messages.warn('push is off for this instance. To allow it run nowsync push enable ' .. record.origin)
      end
      stage(buf, record)
    end)
  end)
end

return M
