local buffers = require('nowsync_client.buffers')
local api = vim.api
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local scratch = require('nowsync_client.scratch')
local M = {}
local last
local usage = 'Use :NowSyncLocal pull https://acmedev.service-now.com x_acme_app'

local function progress(job)
  if not api.nvim_buf_is_valid(job.buf) then return end
  local seconds = math.floor((vim.uv.now() - job.start) / 1000)
  local action = job.cancelled and 'Cancelling' or 'Reading'
  scratch.change(job.buf, 0, -1, { action .. ' ' .. job.label .. '  ' .. seconds .. ' s so far' })
end

local function render(job, code)
  local report = vim.json.decode(table.concat(job.output), { luanil = { object = true } })
  assert(report.origin == job.origin and report.scope == job.scope)
  assert(vim.islist(report.fields) and vim.islist(report.problems) and vim.islist(report.skipped))
  local written = {}
  local groups = { failed = {}, cancelled = {}, kept = {}, opened = {}, skipped = {} }
  for _, problem in ipairs(report.problems) do
    local why = problem.access == 'hidden' and 'the instance does not show every record' or messages.explain(problem)
    table.insert(groups.failed, { text = 'failed  ' .. problem.table .. '  ' .. why })
  end
  for _, item in ipairs(report.skipped) do
    table.insert(groups.skipped, { text = ('skipped  %s  %d records'):format(item.table, item.count) })
  end
  for _, f in ipairs(report.fields) do
    assert(type(f.table) == 'string' and type(f.field) == 'string' and type(f.recordId) == 'string')
    if f.path ~= nil then assert(type(f.path) == 'string' and f.path ~= '' and messages.printable(f.path)) end
    local result, why = f.result, f.reason or f.state or ''
    if result == 'opened' and f.state == 'local_changes' then result = 'kept' end
    if not groups[result] or result == 'skipped' then result, why = 'failed', 'unknown result' end
    local line = ('%s  %s.%s  %s (%s)  %s'):format(result, f.table, f.field, f.name or '', f.recordId, why)
    local path = (result == 'opened' or result == 'kept') and f.path
    if path and (f.state == 'created' or f.state == 'updated') and result == 'opened' then
      table.insert(written, path)
    end
    table.insert(groups[result], { text = line, path = path })
  end
  local opened, total = #groups.opened, #report.fields
  local complete = not job.cancelled and code == 0 and opened == total and #report.problems == 0
  local summary = job.label .. '  Opened all ' .. total
  if complete and total == 0 then summary = job.label .. '  nothing to open' end
  if not complete then
    summary = ('%s  Opened %d of %d, not complete'):format(job.label, opened, total)
    if #report.problems > 0 then summary = summary .. ' (' .. #report.problems .. ' tables incomplete)' end
  end
  local lines = { summary }
  for _, group in ipairs({ groups.failed, groups.cancelled, groups.kept, groups.opened, groups.skipped }) do
    for _, row in ipairs(group) do
      lines[#lines + 1] = vim.fn.strtrans(row.text)
      job.paths[#lines] = row.path
    end
  end
  return lines, complete, written
end

local function finish(job, code)
  job.child = nil
  job.timer:close()
  local ok, lines, complete, written = pcall(render, job, code)
  if not ok then
    local why = 'pull ended without a result'
    local decoded, err = pcall(vim.json.decode, job.errors or '')
    if decoded and type(err) == 'table' and err.outcome then why = messages.explain(err) end
    if code == 2 then why = usage end
    if job.cancelled then why = 'cancelled without a result. Check the workspace for completed reads' end
    lines = { job.label .. '  ' .. why }
  end
  if written then
    if buffers.written(written) > 0 then
      lines[1] = job.label .. '  Check unreloaded buffers for unsaved edits'
      complete = false
    end
    require('nowsync_client.explorer').reload()
  end
  local summary = lines[1]
  job.lines, job.output, job.errors = lines, nil, nil
  if api.nvim_buf_is_valid(job.buf) then scratch.change(job.buf, 0, -1, lines) end
  if complete then messages.info(summary) else messages.warn(summary) end
end

local function view(job)
  local win = job.buf and vim.fn.win_findbuf(job.buf)[1]
  if win then return api.nvim_set_current_win(win) end
  vim.cmd('tab split')
  job.buf = scratch.page('pull', job.lines or {}, 'NowSync pull    c cancel')
  vim.keymap.set('n', '<CR>', function()
    local path = job.paths[api.nvim_win_get_cursor(0)[1]]
    if path and not buffers.open(path) then messages.warn('this file cannot be read') end
  end, { buffer = job.buf })
  vim.keymap.set('n', 'c', function()
    if job.child and not job.cancelled then
      job.cancelled = true
      job.child.kill()
      progress(job)
    end
  end, { buffer = job.buf })
  if job.child then progress(job) end
end

function M.show(origin, scope, extra)
  if last and (last.child or not origin) then
    if origin then messages.warn('a pull is already running') end
    return view(last)
  end
  if not scope or extra or not origin:match('^[%w.:/-]+$') or not scope:match('^[%a][%w_]*$') then
    return messages.warn(usage)
  end
  local argv = vim.list_extend({ require('nowsync_client.process').program(connection.cmd[1]) }, connection.cmd, 2)
  if argv[1] == '' then return messages.warn('the program ' .. connection.cmd[1] .. ' was not found') end
  vim.list_extend(argv, { 'pull', origin, scope, '--json' })
  local job = { origin = origin, scope = scope, label = scope .. ' on ' .. origin, paths = {}, output = {}, start = vim.uv.now() }
  job.child = require('nowsync_client.process').spawn(argv, connection.environment(), {
    stdout = function(chunk) table.insert(job.output, chunk) end,
    stderr = function(chunk) job.errors = ((job.errors or '') .. chunk):sub(-4096) end,
    exit = function(code) finish(job, code) end,
  })
  if not job.child then return messages.warn('cannot start ' .. argv[1]) end
  last = job
  job.timer = assert(vim.uv.new_timer())
  job.timer:start(0, 1000, vim.schedule_wrap(function()
    if not job.timer:is_closing() then progress(job) end
  end))
  view(job)
end

function M.leave()
  if last and last.child and not last.cancelled then
    last.cancelled = true
    last.child.kill()
  end
end

return M
