-- The one connection of this Neovim: a "nowsync connect" child, its handshake
-- and what happens when it ends.
local messages = require('nowsync_client.messages')
local process = require('nowsync_client.process')
local rpc = require('nowsync_client.rpc')

local M = {
  cmd = { 'nowsync' },
  major = 1, minor = 1,
  -- Milliseconds before each new attempt. After the last one the user decides.
  delays = { 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000 },
  -- What the service may ask, by operation; see rpc.new().
  handlers = {},
  -- Called after every registration.
  connected = function() end,
  -- Called after every change of the status.
  changed = function() end,
  ---@type {state: 'stopped'|'connecting'|'connected'|'waiting'|'failed', reason: string?, root: string?, protocol: string?}
  status = { state = 'stopped' },
}

-- Requests of this client, with their time limits. The service itself waits up
-- to 20 seconds for each answer of the browser and 3 for the editors. A commit
-- needs several answers, and it can wait for another operation on the field.
local calls = {
  ['conflict.resolve'] = 40000,
  ['edit.cancel'] = 40000,
  ['edit.commit'] = 180000,
  ['edit.review'] = 60000,
  ['edit.stage'] = 40000,
  ['editor.register'] = 10000,
  ['editor.context'] = 10000,
  ['field.diff'] = 40000,
  ['field.open'] = 40000,
  ['field.refresh'] = 40000,
  ['history.list'] = 10000,
  ['history.read'] = 10000,
  ['job.list'] = 10000,
  ['job.reconcile'] = 60000,
  ['push.status'] = 10000,
  ['report.updates'] = 300000,
  -- The list, and up to a minute for the look into other update sets.
  ['review.list'] = 360000,
  ['script.origins'] = 10000,
  ['script.find'] = 40000,
  ['workspace.resolve'] = 10000,
}
-- Starting the service can take 10 seconds.
local handshake = 20000
-- A connection that lasted this long was a good one: count attempts from zero.
local stable = 60000

local current -- the child in use: {process, peer, errors, since}
local attempts = 0
local timer
local callers = {} -- waiting for a connection

local function set(state, reason, more)
  M.status = vim.tbl_extend('force', { state = state, reason = reason }, more or {})
  M.changed()
  if state == 'connected' or state == 'failed' or state == 'stopped' then
    local waiting = callers
    callers = {}
    for _, done in ipairs(waiting) do
      done(state ~= 'connected' and { outcome = 'not_connected' } or nil)
    end
  end
end

--- Ends the child. Nothing it still sends has an effect.
local function drop()
  if timer then
    timer:stop()
    timer:close()
    timer = nil
  end
  local link = current
  current = nil
  if link then
    link.process.kill()
    link.peer:close()
  end
end

local function fail(reason)
  drop()
  attempts = 0
  set('failed', reason)
  messages.warn(reason)
end

local connect

local function lost(link)
  if link.since and vim.uv.now() - link.since > stable then
    attempts = 0
  end
  local reason = vim.trim(link.errors):match('[^\r\n]*$')
  if link.reason then
    reason = link.reason
  elseif reason ~= 'daemon failed to start: check file permissions'
      and reason ~= 'daemon failed to start: check queue schema, file permissions and local endpoint'
      and reason ~= 'permission refused' then
    reason = 'the connection to the service ended'
  end
  drop()
  attempts = attempts + 1
  local delay = M.delays[attempts]
  if not delay then
    return fail(reason .. '. Run nowsync doctor, then :NowSyncLocal start')
  end
  set('waiting', reason)
  timer = assert(vim.uv.new_timer())
  timer:start(delay, 0, vim.schedule_wrap(function()
    if M.status.state == 'waiting' then
      connect()
    end
  end))
end

--- The variables a Neovim sets for its children would mislead another Neovim
--- that the service starts later.
function M.environment()
  local env = vim.fn.environ()
  for _, name in ipairs({ 'NVIM', 'VIM', 'VIMRUNTIME', 'MYVIMRC' }) do
    env[name] = nil
  end
  return env
end

local function register(link, done)
  local params = { surface = 'neovim', actions = { 'open', 'state' } }
  local folder = vim.uv.cwd()
  if folder and messages.printable(folder) then
    params.workspace = folder
  end
  link.peer:request('editor.register', params, calls['editor.register'], function(err, result)
    if current == link then
      done(err, result)
    end
  end)
end

local function greet(link)
  local wanted, needed = {}, {}
  for name, handler in pairs(M.handlers) do
    if not handler.optional then table.insert(needed, name) end
  end
  for _, name in ipairs(vim.list_extend(vim.tbl_keys(calls), vim.tbl_keys(M.handlers))) do
    wanted[#wanted + 1] = { name = name, version = 1 }
  end
  -- Not a request: every push review here shows when the user marked an instance as not
  -- production. Without it the service refuses such a push. An older service does not know it.
  wanted[#wanted + 1] = { name = 'push.not-production', version = 1 }
  -- The same for a review that says when only the revision of the record has changed.
  -- Without it that is a conflict.
  wanted[#wanted + 1] = { name = 'push.record-moved', version = 1 }
  needed[#needed + 1] = 'editor.register'
  local params = { major = M.major, minor = M.minor, clientId = 'neovim-' .. vim.uv.os_getpid(), kind = 'neovim', wanted = wanted }
  link.peer:request('session.hello', params, handshake, function(err, hello)
    if current ~= link then
      return
    end
    if err and err.outcome == 'incompatible_major' then
      return fail(messages.explain(err))
    elseif err and err.outcome == 'internal_error' then
      -- The program reports the reason on stderr and ends. Do not wait forever.
      return vim.defer_fn(function()
        if current == link then
          lost(link)
        end
      end, 2000)
    elseif err then
      return lost(link)
    end
    local enabled = {}
    for _, capability in ipairs(hello.enabled or {}) do
      enabled[capability.name] = capability.version == 1 and hello.major == M.major
    end
    for _, name in ipairs(needed) do
      if not enabled[name] then
        return fail('this plugin and the nowsync service have different versions. Update both, then run nowsync stop and :NowSyncLocal start')
      end
    end
    link.enabled = enabled
    register(link, function(problem, result)
      if problem then
        link.reason = messages.explain(problem)
        return lost(link)
      end
      link.since = vim.uv.now()
      set('connected', nil, { root = result.workspaceRoot, protocol = hello.major .. '.' .. hello.minor })
      M.connected()
    end)
  end)
end

function connect()
  drop()
  local program = process.program(M.cmd[1])
  if program == '' then
    return fail('the program ' .. M.cmd[1] .. ' was not found. Install nowsync, or set cmd to its full path')
  end
  local link = { errors = '' }
  local argv = vim.list_extend({ program }, M.cmd, 2)
  argv[#argv + 1] = 'connect'
  local problem
  link.process, problem = process.spawn(argv, M.environment(), {
    stdout = function(chunk)
      if current == link then
        link.peer:feed(chunk)
      end
    end,
    stderr = function(chunk) link.errors = (link.errors .. chunk):sub(-512) end,
    exit = function()
      if current == link then
        lost(link)
      end
    end,
  })
  if not link.process then
    return fail('cannot start ' .. program .. ': ' .. problem)
  end
  link.peer = rpc.new(link.process.write, M.handlers)
  current = link
  set('connecting')
  greet(link)
end

--- Connects now, unless that is already done or under way.
function M.start()
  if M.status.state ~= 'connected' and M.status.state ~= 'connecting' then
    attempts = 0
    connect()
  end
end

function M.stop()
  drop()
  set('stopped')
end

--- Tells the service about another folder.
function M.moved()
  if M.status.state == 'connected' then
    register(current, function() end)
  end
end

--- Calls done(err) once there is a connection. Connects first if it was lost,
--- but not after the user has stopped it.
function M.ready(done)
  if M.status.state == 'connected' then return done() end
  if M.status.state == 'stopped' then return done({ outcome = 'not_connected' }) end
  callers[#callers + 1] = done
  M.start()
end

--- Sends one of the calls above when there is a connection. Calls
--- done(err, result) once.
function M.request(method, params, done)
  M.ready(function(err)
    if err then return done(err) end
    if not current.enabled[method] then return done({ outcome = 'unsupported' }) end
    current.peer:request(method, params, calls[method], done)
  end)
end

return M
