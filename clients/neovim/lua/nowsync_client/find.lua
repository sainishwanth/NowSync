local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local M = {}
local active

function M.cancel() active = nil end

local function label(row)
  local name = row.name and row.name ~= '' and row.name or row.recordId
  local scope = row.scope and row.scope ~= '' and row.scope or 'scope not shown'
  return messages.line(name .. ' — ' .. row.kind .. ' · ' .. scope .. ' · ' .. row.recordId)
end

local function choose(row, open)
  if #row.fields == 1 then return open(row.fields) end
  local choices = {}
  for _, f in ipairs(row.fields) do
    choices[#choices + 1] = { label = f.field .. (f.writable and '' or ' (open only)'), fields = { f } }
  end
  if row.table == 'sp_widget' then
    choices[#choices + 1] = { label = 'All fields', fields = row.fields }
  end
  vim.ui.select(choices, { prompt = 'Open which field?', format_item = function(c) return c.label end }, function(c)
    if c then open(c.fields) end
  end)
end

local function results(page, host, picked)
  local notes = {}
  -- An account without admin rights can be refused by most tables. A long message hides the results.
  local function note(title, tables)
    local names = #tables > 3 and ('%s, %s and %d more'):format(tables[1], tables[2], #tables - 2) or table.concat(tables, ', ')
    if #tables > 0 then notes[#notes + 1] = title .. names end
  end
  note('Your account cannot read: ', page.denied)
  note('Not on this instance: ', page.missing)
  note('More matches exist, use a longer text: ', page.more)
  note('Some matching scripts are hidden from your account: ', page.hidden or {})
  note('Not searched: ', page.unsearched or {})
  if #notes > 0 then messages.warn(table.concat(notes, '. ')) end
  if #page.matches == 0 then
    if #notes == 0 then messages.info('None that your account can see.') end
    return
  end
  vim.ui.select(page.matches, { prompt = 'Find script on ' .. host, format_item = label }, picked)
end

function M.show(text)
  -- A new invocation supersedes even a picker still waiting for a choice.
  local run = {}
  active = run
  local path = vim.bo.buftype == '' and vim.api.nvim_buf_get_name(0) or ''
  local function current() return active == run and (not run.link or run.link == connection.status) end
  local function request(method, params, done, unreadable)
    if not current() then return end
    connection.request(method, params, function(err, result)
      if not current() then return end
      if err and method == 'workspace.resolve' and err.outcome == 'not_in_workspace' then return done(nil) end
      if err and unreadable and err.outcome == 'field_unavailable' then return unreadable() end
      if err and method == 'script.find' then
        local advice = {
          invalid_params = 'Use 2–80 letters, digits, spaces, dots, underscores or hyphens',
          account_ambiguous = 'two browsers are signed in with different accounts. Disconnect the instance in one of them',
          identity_changed = 'the signed-in user changed; try again',
          search_replaced = 'another search was started',
        }
        if advice[err.outcome] then return messages.warn(advice[err.outcome]) end
      end
      if err then return messages.warn(messages.explain(err)) end
      done(result)
    end)
  end

  local function prompt(origin)
    if not origin or not current() then return end
    local host = origin:gsub('^https://', '')
    local function pick(row)
      if not row or not current() then return end
      choose(row, function(fields)
        local failed = {}
        local function open(i)
          if not current() then return end
          if not fields[i] then
            if #failed > 0 then messages.warn('could not open: ' .. table.concat(failed, ', ')) end
            return
          end
          local function skip()
            failed[#failed + 1] = fields[i].field
            open(i + 1)
          end
          request('field.open', { origin = origin, table = row.table, recordId = row.recordId,
            field = fields[i].field, preferredEditor = 'none' }, function(file)
            if file.state == 'created' or file.state == 'updated' then buffers.written({ file.path }) end
            if not buffers.open(file.path) then return skip() end
            if file.state == 'local_changes' then messages.info('kept local changes; use :NowSyncLocal diff to compare') end
            open(i + 1)
          end, #fields > 1 and skip or nil)
        end
        open(1)
      end)
    end
    local function submit(value)
      if not current() or not value or vim.trim(value) == '' then return end
      messages.info('searching on ' .. host)
      request('script.find', { origin = origin, text = vim.trim(value) }, function(page) results(page, host, pick) end)
    end
    if text then return submit(text) end
    vim.ui.input({ prompt = 'Find script on ' .. host .. ': ' }, submit)
  end

  request('script.origins', vim.empty_dict(), function(reply)
    run.link = connection.status
    local origins = reply.origins
    local function connect(where) messages.warn('Open ' .. where .. ' in your browser and click Connect in the NowSync extension') end
    if #origins == 0 then return connect('the instance') end
    local function select_origin(record)
      if record then
        if not vim.tbl_contains(origins, record.origin) then return connect(record.origin) end
        return prompt(record.origin)
      end
      if #origins == 1 then return prompt(origins[1]) end
      vim.ui.select(origins, { prompt = 'Find script on which instance?' }, prompt)
    end
    if path == '' or not messages.printable(path) then return select_origin(nil) end
    request('workspace.resolve', { path = path }, select_origin)
  end)
end

return M
