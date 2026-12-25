-- Other versions of a file: the one on the instance after someone else changed
-- it, and the ones the service has saved.
local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local scratch = require('nowsync_client.scratch')
local M = {}

local function resolve(buf, comparison, keep)
  connection.request('conflict.resolve', {
    path = comparison.path, keep = keep, remoteRevision = comparison.remoteRevision,
  }, function(err, result)
    if err then return messages.warn(messages.explain(err)) end
    if keep == 'remote' then
      if not buffers.reload(buf) then
        return messages.warn('the file has the text of the instance now, but this buffer was kept. Check it before you save')
      end
      messages.info('took the text of the instance. The local text is in :NowSyncLocal history')
    elseif result.state == 'modified' then
      messages.info('kept the local text, now based on revision ' .. result.revision .. '. Run :NowSyncLocal push to send it')
    else
      messages.info('the local text is the same as on the instance')
    end
    if result.state == 'synced' then buffers.check(buf) end
  end)
end

local function decide(buf, comparison, bufs)
  local choices = {
    { label = 'Decide later' },
    { keep = 'local', label = 'Keep local: leave the file as it is, to push it later' },
    { keep = 'remote', label = 'Keep remote: replace the file, and save the local text in the history' },
  }
  vim.ui.select(choices, {
    prompt = 'Which text should the file have?',
    format_item = function(choice) return choice.label end,
  }, function(choice)
    if not choice or not choice.keep or not vim.api.nvim_buf_is_valid(bufs[1]) then return end
    if not vim.api.nvim_buf_is_loaded(buf) or vim.bo[buf].modified then
      return messages.warn('the file was closed or has unsaved edits. Save it, then run :NowSyncLocal conflict again')
    end
    scratch.close(bufs)
    resolve(buf, comparison, choice.keep)
  end)
end

function M.conflict()
  if vim.bo.modified then return messages.warn('save the file first. Only saved text is compared') end
  buffers.request('field.diff', function(buf, comparison)
    if comparison.revision == comparison.remoteRevision and comparison.base == comparison.remote then
      return messages.info(messages.explain({ outcome = 'no_conflict' }))
    end
    local bufs = scratch.review('conflict', {
      'The file is based on revision ' .. comparison.revision .. '. The instance has revision ' .. comparison.remoteRevision .. '.',
      'Press Enter here to decide. Closing this comparison changes nothing.',
    }, { { 'base', comparison.base }, { 'local', comparison['local'] }, { 'remote', comparison.remote } })
    vim.keymap.set('n', '<CR>', function() decide(buf, comparison, bufs) end, { buffer = bufs[1] })
  end)
end

local sources = { replaced = 'replaced by a push', server = 'found on the instance', ['local'] = 'local text' }

local function describe(entry)
  return entry.savedAt .. ', revision ' .. entry.revision .. ', ' .. (sources[entry.source] or entry.source)
end

function M.history()
  local file = vim.api.nvim_buf_get_name(0)
  local path = vim.uv.fs_realpath(file) or file
  buffers.request('history.list', function(_, result)
    if #result.entries == 0 then return messages.info('this file has no saved versions') end
    vim.ui.select(result.entries, { prompt = 'Show which version?', format_item = describe }, function(entry)
      if not entry then return end
      connection.request('history.read', { path = path, id = entry.id }, function(err, version)
        if err then return messages.warn(messages.explain(err)) end
        vim.cmd('tab split')
        scratch.show('history', version.text, describe(entry))
      end)
    end)
  end)
end

return M
