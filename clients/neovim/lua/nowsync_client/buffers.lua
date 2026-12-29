local api = vim.api
local messages = require('nowsync_client.messages')
local scratch = require('nowsync_client.scratch')
local context = require('nowsync_client.context')
local M = {}

local function key(path)
  local real = vim.fs.normalize(vim.uv.fs_realpath(path) or path)
  return vim.fn.has('win32') == 1 and vim.fn.tolower(real) or real
end

local function find(path)
  local wanted = key(path)
  local found
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_loaded(buf) and vim.bo[buf].buftype == '' then
      local name = api.nvim_buf_get_name(buf)
      if name ~= '' and key(name) == wanted then
        if vim.bo[buf].modified then return buf end
        found = buf
      end
    end
  end
  return found
end

local formats, records = {}, {}
local connection = require('nowsync_client.connection')

function M.statusline()
  local buf = api.nvim_get_current_buf()
  local record = records[buf]
  if not record then return '' end
  local state = vim.bo[buf].modified and 'unsaved' or record.state
  local text = 'NowSync ' .. state
  if connection.status.state ~= 'connected' then
    return text .. ' (offline)' .. (record.origin and context.last(record.origin) or '')
  end
  return record.origin and text .. ' · ' .. context.status(record.origin) or text
end

local function track(buf, record)
  records[buf] = record
  context.track(record.origin)
  vim.cmd.redrawstatus()
  if record.state == 'modified' then
    messages.warn(record.name .. ' has local changes. Run :NowSyncLocal diff')
  end
end

-- A modeline in a script is text from the instance. It must not set options here.
local modelines = {} -- by buffer: the option of the user, while it is turned off
local named -- the workspace that the service last named

local function ignore_modelines(buf)
  if modelines[buf] == nil then modelines[buf] = vim.bo[buf].modeline end
  vim.bo[buf].modeline = false
end

--- Runs before Neovim looks for modelines, also while there is no connection.
local function guard(buf)
  local name = api.nvim_buf_get_name(buf)
  if name == '' then return end
  local path = key(name)
  for _, root in ipairs({ named or false, require('nowsync_client.workspace').folder() or false }) do
    if root and vim.startswith(path, key(root) .. '/') then return ignore_modelines(buf) end
  end
  if modelines[buf] ~= nil then
    vim.bo[buf].modeline, modelines[buf] = modelines[buf], nil
  end
end

local function remember(buf)
  local bo = vim.bo[buf]
  bo.fixeol = false
  ignore_modelines(buf)
  formats[buf] = { fileformat = bo.fileformat, endofline = bo.endofline,
    bomb = bo.bomb, fileencoding = 'utf-8', fixeol = false }
end

local reading = false

local function resolve(buf)
  local root = connection.status.root
  if not root or not api.nvim_buf_is_loaded(buf) or vim.bo[buf].buftype ~= '' then return end
  local name = api.nvim_buf_get_name(buf)
  if name == '' then return end
  local path = vim.uv.fs_realpath(name)
  if not path or not messages.printable(path) or not vim.startswith(key(path), key(root) .. '/') then return end
  local previous = records[buf]
  connection.request('workspace.resolve', { path = path }, function(err, record)
    if err or not api.nvim_buf_is_loaded(buf) or api.nvim_buf_get_name(buf) ~= name
        or records[buf] ~= previous then return end
    remember(buf)
    track(buf, record)
  end)
end

--- Looks up again how the file differs from its base.
function M.check(buf)
  local record = records[buf]
  if not record then return end
  local pending = { state = 'saved locally', path = record.path, origin = record.origin }
  records[buf] = pending
  connection.request('workspace.resolve', { path = record.path }, function(err, result)
    if records[buf] ~= pending then return end
    if err then return messages.warn(messages.explain(err)) end
    track(buf, result)
  end)
end

function M.setup(group)
  connection.connected = function()
    named = connection.status.root
    for _, buf in ipairs(api.nvim_list_bufs()) do resolve(buf) end
  end
  api.nvim_create_autocmd('BufReadPre', { group = group, callback = function(ev) guard(ev.buf) end })
  api.nvim_create_autocmd('BufReadPost', { group = group, callback = function(ev)
    guard(ev.buf) -- again, because a filetype plugin may have set the option
    if not reading then resolve(ev.buf) end
  end })
  api.nvim_create_autocmd('BufWritePost', { group = group, callback = function(ev)
    local record = records[ev.buf]
    if record and key(ev.file) == key(record.path) then M.check(ev.buf) end
  end })
  api.nvim_create_autocmd('BufWritePre', { group = group, callback = function(ev)
    if not formats[ev.buf] then return end
    if vim.v.cmdarg ~= '' then
      error('NowSync: write without ++ options to preserve the projected file format', 0)
    end
    for name, value in pairs(formats[ev.buf]) do
      vim.bo[ev.buf][name] = value
    end
  end })
  api.nvim_create_autocmd({ 'BufFilePost', 'BufWipeout' }, { group = group, callback = function(ev)
    formats[ev.buf], records[ev.buf] = nil, nil
    if ev.event == 'BufWipeout' then modelines[ev.buf] = nil end
  end })
end

local function read(buf, path)
  local ff, enc, ml = vim.o.fileformats, vim.o.fileencodings, vim.o.modelines
  vim.o.fileformats, vim.o.fileencodings, vim.o.modelines = 'unix,dos', 'ucs-bom,utf-8', 0
  reading = true
  local ok = pcall(function()
    if buf then
      vim.cmd('silent keepjumps edit!')
    else
      api.nvim_set_current_buf(vim.fn.bufadd(path))
    end
  end)
  reading = false
  vim.o.fileformats, vim.o.fileencodings, vim.o.modelines = ff, enc, ml
  return ok
end

-- :edit! resets manual folds. Save their ranges as well as the window view.
local function snapshot()
  local view = vim.fn.winsaveview()
  local folds, stack = {}, {}
  if vim.wo.foldmethod == 'manual' then
    for line = 1, vim.fn.line('$') + 1 do
      local level = math.max(0, vim.fn.foldlevel(line))
      local closed = level > 0 and vim.fn.foldclosed(line) == line
      if closed and #stack == level then
        local first = table.remove(stack)
        folds[#folds + 1] = { first, line - 1, vim.fn.foldclosed(first) == first }
      end
      while #stack > level do
        local first = table.remove(stack)
        folds[#folds + 1] = { first, line - 1, vim.fn.foldclosed(first) == first }
      end
      while #stack < level do stack[#stack + 1] = line end
    end
  end
  return { view = view, folds = folds }
end

local function restore(saved)
  local last = vim.fn.line('$')
  if #saved.folds > 0 and vim.wo.foldmethod == 'manual' then
    local enabled = vim.wo.foldenable
    vim.cmd('normal! zE')
    for _, fold in ipairs(saved.folds) do
      if fold[1] <= last then
        vim.cmd(('%d,%dfold'):format(fold[1], math.min(last, fold[2])))
        if not fold[3] then vim.cmd(fold[1] .. 'foldopen') end
      end
    end
    vim.wo.foldenable = enabled
  end
  vim.fn.winrestview(saved.view)
end

--- Shows the text on disk, unless the buffer has edits. Reports whether it did.
function M.reload(buf)
  if not api.nvim_buf_is_loaded(buf) or vim.bo[buf].modified then return false end
  local views = {}
  for _, win in ipairs(vim.fn.win_findbuf(buf)) do
    views[win] = api.nvim_win_call(win, snapshot)
  end
  local limit = vim.o.undoreload
  vim.o.undoreload = -1
  local ok = api.nvim_buf_call(buf, function() return read(buf) end)
  vim.o.undoreload = limit
  for win, view in pairs(views) do
    if api.nvim_win_is_valid(win) then
      api.nvim_win_call(win, function() restore(view) end)
    end
  end
  if ok then remember(buf) end
  return ok
end

--- Shows the new texts of files that the service has written, where they are open.
function M.written(paths)
  local changed, preserved = {}, 0
  for _, path in ipairs(paths) do changed[key(path)] = true end
  for _, buf in ipairs(api.nvim_list_bufs()) do
    local name = api.nvim_buf_get_name(buf)
    if api.nvim_buf_is_loaded(buf) and vim.bo[buf].buftype == '' and name ~= '' and changed[key(name)] then
      if M.reload(buf) then
        resolve(buf)
      else
        preserved = preserved + 1
        local reason = vim.bo[buf].modified and 'unsaved changes were kept' or 'buffer could not be reloaded'
        messages.warn(vim.fs.basename(name) .. ': ' .. reason .. '. Run :NowSyncLocal diff there')
      end
    end
  end
  return preserved
end

function M.request(method, done)
  local buf = api.nvim_get_current_buf()
  local name = api.nvim_buf_get_name(buf)
  if name == '' or vim.bo[buf].buftype ~= '' then
    return messages.warn('Open a projected file first')
  end
  local path = vim.uv.fs_realpath(name) or name
  connection.request(method, { path = path }, function(err, result)
    if not api.nvim_buf_is_loaded(buf) or api.nvim_buf_get_name(buf) ~= name then return end
    if err then return messages.warn(messages.explain(err)) end
    done(buf, result)
  end)
end

function M.diff(_, result)
  vim.cmd('tab split')
  scratch.compare({ { 'base', result.base }, { 'local', result['local'] }, { 'remote', result.remote } })
end

function M.record_action(action)
  M.request('workspace.resolve', function(_, record)
    local host = record.origin:match('^https://([a-z0-9][a-z0-9%-]*)%.service%-now%.com$')
    local id, name = record.recordId, record.table
    if not host or #host > 63 or not name:match('^[a-z][a-z0-9_]*$') or #name > 80
        or #id ~= 32 or not id:match('^[a-f0-9]+$') then
      return messages.warn('Invalid record address')
    end
    local url = record.origin .. '/' .. vim.uri_encode(name, 'rfc3986') .. '.do?sys_id=' .. vim.uri_encode(id, 'rfc3986')
    if action == 'browser' then
      if not vim.ui.open(url) then messages.warn('Could not open the browser') end
    else
      local text = action == 'link' and url or id
      if vim.fn.setreg('+', text, 'v') ~= 0 then messages.warn('Could not copy to the clipboard') end
    end
  end)
end

function M.info()
  M.request('workspace.resolve', function(buf, record)
    if not formats[buf] then remember(buf) end
    track(buf, record)
    messages.info(('%s %s  %s.%s  %s  revision %s  %s'):format(
      record.origin, record.name, record.table, record.field, record.recordId, record.revision, record.state))
  end)
end

function M.refresh()
  M.request('field.refresh', function(buf, result)
    if vim.bo[buf].modified then
      return messages.warn('unsaved changes were kept. Run :NowSyncLocal diff')
    end
    if result.state == 'updated' or result.state == 'created' then
      if not M.reload(buf) then return messages.warn('Disk changed. Buffer preserved. Check local edits.') end
    end
    local record = records[buf]
    if record then
      record.state = result.state == 'local_changes' and 'modified' or 'synced'
      record.revision = result.revision
      vim.cmd.redrawstatus()
    end
    messages.info(result.state .. (result.cause and ' (' .. result.cause .. '). Run :NowSyncLocal diff' or ''))
  end)
end

--- Shows the file in a window for files. Reports whether it could be read.
local function show(path)
  if vim.fn.filereadable(path) == 0 then return false end
  local buf = find(path)
  local win = buf and vim.fn.win_findbuf(buf)[1]
  if win then
    api.nvim_set_current_win(win)
  else
    local function usable(w)
      return api.nvim_win_get_config(w).relative == '' and vim.bo[api.nvim_win_get_buf(w)].buftype == ''
    end
    if not usable(0) then
      for _, w in ipairs(api.nvim_tabpage_list_wins(0)) do
        if usable(w) then
          api.nvim_set_current_win(w)
          break
        end
      end
    end
    local hide = vim.bo.bufhidden
    if not usable(0) or (vim.bo.modified and hide ~= 'hide' and (hide ~= '' or not vim.o.hidden)) then
      vim.cmd.split()
    end
    if buf then api.nvim_set_current_buf(buf) end
  end
  local saved
  if buf and win then saved = api.nvim_win_call(win, snapshot) end
  if (not buf or not vim.bo.modified) and not read(buf, path) then return false end
  if saved and api.nvim_win_is_valid(win) then api.nvim_win_call(win, function() restore(saved) end) end
  remember(api.nvim_get_current_buf())
  return true
end

function M.unsaved(path)
  local buf = find(path)
  return buf ~= nil and vim.bo[buf].modified
end

--- Shows a file of the workspace that the user has picked here.
function M.open(path)
  if not show(path) then return false end
  resolve(api.nvim_get_current_buf())
  return true
end

local function open(p, reply)
  if not show(p.path) then return reply({ opened = false }) end
  p.state = p.localChanges and 'modified' or 'synced'
  context.reported(p.origin, p.production)
  track(api.nvim_get_current_buf(), p)
  reply({ opened = true })
end

M.handlers = {
  ['context.changed'] = context.changed,
  ['editor.state'] = {
    params = { path = 'string' },
    run = function(p, reply)
      local buf = find(p.path)
      reply({ open = buf ~= nil, unsaved = buf ~= nil and vim.bo[buf].modified })
    end,
  },
  ['editor.open'] = {
    params = {
      openId = 'string', handle = 'string', path = 'string', origin = 'string',
      table = 'string', recordId = 'string', field = 'string', name = 'string',
      revision = 'string', localChanges = 'boolean', production = 'boolean',
    },
    run = function(p, reply)
      if api.nvim_get_mode().mode ~= 'c' then return open(p, reply) end
      api.nvim_create_autocmd('CmdlineLeave', {
        once = true,
        callback = vim.schedule_wrap(function()
          if not pcall(open, p, reply) then reply({ opened = false }) end
        end),
      })
    end,
  },
}

return M
