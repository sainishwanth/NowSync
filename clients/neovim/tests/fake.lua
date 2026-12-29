-- The service as the tests play it. relay.lua calls the functions at the end.
local t = require('support')
local M = { sessions = {}, answers = {}, version = '{"version":"dev","protocol":"1.1"}' }
local here = vim.fs.dirname(vim.fs.normalize(vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p')))
local Session = {}
Session.__index = Session

M.cmd = { vim.v.progpath, '--clean', '-l', here .. '/relay.lua' }
M.root = t.dir .. '/w'

-- The relay runs in a separate process, sometimes under a second editor.
-- Rename complete messages into place so the reader never sees partial JSON.
local bus = t.dir .. '/bus'
vim.env.NOWSYNC_TEST_BUS = bus
local timer = assert(vim.uv.new_timer())
local index = 1
timer:start(0, 5, vim.schedule_wrap(function()
  while vim.uv.fs_stat(bus .. index) do
    local event = vim.json.decode(t.read(bus .. index))
    index = index + 1
    M[event.name](event.pid, unpack(event.args))
  end
end))
t.defer(function()
  timer:close()
  require('nowsync_client.connection').stop()
  for _, session in ipairs(M.sessions) do
    t.wait('relay exit', function() return not M.alive(session.pid) end)
  end
end)

local wanted = { 'editor.register', 'editor.open', 'editor.state', 'field.refresh', 'field.diff', 'workspace.resolve',
  'push.status', 'edit.stage', 'edit.review', 'edit.commit', 'edit.cancel', 'job.list', 'job.reconcile',
  'conflict.resolve', 'history.list', 'history.read', 'report.updates', 'review.list', 'field.open', 'script.origins', 'script.find',
  'push.not-production', 'push.record-moved', 'editor.context', 'context.changed' }

M.answers['session.hello'] = function(params)
  return { major = 1, minor = 1, enabled = params.wanted, disabled = vim.empty_dict() }
end
M.answers['editor.context'] = function(q) return { origin = q.origin, connected = false } end
M.answers['editor.register'] = function() return { sessionId = 'e1', workspaceRoot = M.root, cursor = 0 } end
M.answers['workspace.resolve'] = function() return nil, 'not_in_workspace' end

function Session:post(data)
  self.sent = (self.sent or 0) + 1
  t.replace(bus .. self.pid .. '-' .. self.sent, vim.json.encode(data))
end
function Session:raw(text) self:post({ text = text }) end
function Session:send(message)
  message.jsonrpc = '2.0'
  self:raw(vim.json.encode(message) .. '\n')
end
function Session:exit(code, reason) self:post({ code = code, reason = reason }) end

--- Sends a request to the editor and returns its result, or nil and the error.
function Session:call(method, params)
  self.serial = self.serial + 1
  local id = 's' .. self.serial
  self:send({ id = id, method = method, params = params })
  t.wait('the answer to ' .. method, function() return self.replies[id] end)
  local reply = self.replies[id]
  assert((reply.result == nil) ~= (reply.error == nil), 'a result or an error')
  return reply.result, reply.error
end

--- Waits for the next request of this kind and returns its parameters.
function Session:next(method)
  local found
  t.wait(method, function()
    for i, request in ipairs(self.requests) do
      if request.method == method then
        found = table.remove(self.requests, i)
        return true
      end
    end
  end)
  return found.params
end

function M.session(n)
  t.wait('connection ' .. n, function() return M.sessions[n] end)
  return M.sessions[n]
end

function M.alive(pid) return vim.uv.kill(pid, 0) == 0 end

--- Starts the client and waits until it is registered.
function M.connect()
  local n = #M.sessions + 1
  require('nowsync_client').setup({ cmd = M.cmd })
  require('nowsync_client.connection').start()
  local s = M.session(n)
  t.wait('the connection', function() return require('nowsync_client.connection').status.state == 'connected' end)
  s:next('session.hello')
  s:next('editor.register')
  return s
end

--- Creates a file of the workspace and answers questions about it.
function M.project(name, text, revision)
  local path = M.root .. '/acmedev/global/sys_script_include/' .. name .. '.script.js'
  t.write(path, text)
  path = vim.fs.normalize(assert(vim.uv.fs_realpath(path)))
  local record = { handle = '1', path = path, origin = 'https://acmedev.service-now.com', table = 'sys_script_include',
    recordId = '11111111111111111111111111111111', field = 'script', name = name, revision = revision or '7', state = 'synced' }
  M.known = M.known or {}
  M.known[path] = record
  M.answers['workspace.resolve'] = function(params)
    local real = vim.uv.fs_realpath(params.path)
    local found = real and M.known[vim.fs.normalize(real)]
    if found then
      return found
    end
    return nil, 'not_in_workspace'
  end
  return path, record
end

function M.opening(record, changes)
  local params = { openId = 'o1', localChanges = false, production = false }
  for _, name in ipairs({ 'handle', 'path', 'origin', 'table', 'recordId', 'field', 'name', 'revision' }) do
    params[name] = record[name]
  end
  return vim.tbl_extend('force', params, changes or {})
end

function M.joined(channel, pid, env)
  local s = setmetatable({ channel = channel, pid = pid, env = env, text = '', requests = {}, last = {}, replies = {}, serial = 0 }, Session)
  M.sessions[#M.sessions + 1] = s
  M.sessions['c' .. channel] = s
end

function M.received(channel, data)
  local s = M.sessions['c' .. channel]
  s.text = s.text .. data
  for line in s.text:gmatch('([^\n]*)\n') do
    local message = vim.json.decode(line, { luanil = { object = true } })
    if message.method then
      s.requests[#s.requests + 1] = message
      s.last[message.method] = message.id
      local answer = M.answers[message.method]
      if answer then
        local result, outcome, data_ = answer(message.params, s)
        if result then
          s:send({ id = message.id, result = result })
        elseif outcome then
          s:send({ id = message.id, error = { code = -32000, message = outcome, data = vim.tbl_extend('force', { outcome = outcome }, data_ or {}) } })
        end
      end
    else
      s.replies[message.id] = message
    end
  end
  s.text = s.text:match('[^\n]*$')
end

function M.command(name) return name == 'version' and M.version or '' end

M.wanted = wanted
return M
