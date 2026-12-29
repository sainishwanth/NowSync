local connection = require('nowsync_client.connection')

local M = { statusline = require('nowsync_client.buffers').statusline }
local autostart = true

--- Find by part of a script name, prompting if omitted.
---@param text string?
function M.find(text)
  require('nowsync_client.find').show(text)
end

--- Ignore pending results without stopping the connection.
function M.cancel_find()
  require('nowsync_client.find').cancel()
end

--- Optional. See :help nowsync-client-setup.
---@param options {cmd: string[]?, autostart: boolean?}?
function M.setup(options)
  options = options or {}
  for name, kind in pairs({ cmd = 'table', autostart = 'boolean' }) do
    if options[name] ~= nil and type(options[name]) ~= kind then
      error('nowsync_client: ' .. name .. ' must be a ' .. kind, 2)
    end
  end
  for name in pairs(options) do
    if name ~= 'cmd' and name ~= 'autostart' then
      error('nowsync_client: unknown option ' .. name, 2)
    end
  end
  connection.cmd = options.cmd or connection.cmd
  if options.autostart ~= nil then
    autostart = options.autostart
  end
end

--- Called by plugin/nowsync_client.lua.
function M.enable()
  connection.handlers = require('nowsync_client.buffers').handlers
  local group = vim.api.nvim_create_augroup('nowsync_client', {})
  require('nowsync_client.buffers').setup(group)
  local buffers = require('nowsync_client.buffers')
  local messages = require('nowsync_client.messages')
  local context = require('nowsync_client.context')
  connection.changed = context.reset
  local actions = {
    find = M.find,
    ['find-cancel'] = M.cancel_find,
    refresh = buffers.refresh,
    diff = function() buffers.request('field.diff', buffers.diff) end,
    info = buffers.info,
    context = function()
      buffers.request('workspace.resolve', function(_, record) context.read(record.origin, true) end)
    end,
    browser = function() buffers.record_action('browser') end,
    link = function() buffers.record_action('link') end,
    sys_id = function() buffers.record_action('id') end,
    conflict = require('nowsync_client.versions').conflict,
    history = require('nowsync_client.versions').history,
    report = require('nowsync_client.report').show,
    review = require('nowsync_client.review').show,
    explorer = require('nowsync_client.explorer').show,
    open = require('nowsync_client.explorer').open,
    pull = require('nowsync_client.pull').show,
    push = require('nowsync_client.push').push,
    queue = require('nowsync_client.queue').show,
    start = connection.start,
    stop = connection.stop,
    status = function()
      local s = connection.status
      messages.info(vim.trim(table.concat({ s.state, s.protocol or '', s.root or '', s.reason or '', M.statusline() }, ' ')))
    end,
  }
  local names = vim.tbl_keys(actions)
  table.sort(names)
  vim.api.nvim_create_user_command('NowSyncLocal', function(opts)
    if opts.fargs[1] == 'open' then return actions.open(table.concat(opts.fargs, ' ', 2):match('.+')) end
    if opts.fargs[1] == 'find' then return actions.find(opts.args:match('^find%s+(.+)$')) end
    if opts.fargs[1] == 'pull' then return actions.pull(unpack(opts.fargs, 2)) end
    local action = actions[opts.args]
    if action then return action() end
    messages.warn('Choose ' .. table.concat(names, ', '))
  end, { nargs = '+', complete = function(prefix, line, pos)
    local args = line:sub(1, pos):match('NowSyncLocal%s+(.*)$') or ''
    local choices = names
    if args:match('^open%s') then return require('nowsync_client.explorer').files(prefix) end
    if args:match('^pull%s+%S*$') then
      choices = require('nowsync_client.explorer').instances()
    elseif args:find('%s') then
      return {}
    end
    return vim.tbl_filter(function(name) return vim.startswith(name, prefix) end, choices)
  end })
  for _, name in ipairs(names) do
    vim.keymap.set('n', '<Plug>(NowSyncLocal-' .. name .. ')', '<Cmd>NowSyncLocal ' .. name .. '<CR>')
  end
  local function start()
    -- A plugin manager calls setup() right after loading the plugin.
    vim.schedule(function()
      if autostart then
        connection.start()
      end
    end)
  end
  -- Scripts that use Neovim without a user interface get no service.
  if #vim.api.nvim_list_uis() > 0 then
    start()
  else
    vim.api.nvim_create_autocmd('UIEnter', { group = group, once = true, callback = start })
  end
  vim.api.nvim_create_autocmd('DirChanged', { group = group, callback = connection.moved })
  vim.api.nvim_create_autocmd('VimLeavePre', { group = group, callback = function()
    require('nowsync_client.pull').leave()
    require('nowsync_client.push').leave()
    connection.stop()
  end })
end

return M
