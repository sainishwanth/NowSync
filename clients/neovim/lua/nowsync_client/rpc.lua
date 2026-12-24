-- JSON-RPC 2.0 in both directions, one message per line. This file knows neither
-- processes nor operations. New operations need no change here: call request(),
-- or add a handler to the table given to new().
local M = {}
local Peer = {}
Peer.__index = Peer

---@param write fun(line: string)
---@param handlers table<string, {params: table<string, string>, run: fun(params: table, reply: fun(result: table))}>
---  What the other side may ask for, with the type of each parameter. All are required.
function M.new(write, handlers)
  return setmetatable({ write = write, handlers = handlers, parts = {}, waiting = {}, serial = 0 }, Peer)
end

function Peer:send(message)
  message.jsonrpc = '2.0'
  self.write(vim.json.encode(message) .. '\n')
end

--- Calls done(err, result) exactly once. err.outcome is one of the contract's
--- outcomes, or "disconnected".
function Peer:request(method, params, timeout, done)
  if self.closed then
    return done({ outcome = 'disconnected' })
  end
  self.serial = self.serial + 1
  local id = self.serial
  local timer = assert(vim.uv.new_timer())
  self.waiting[id] = function(err, result)
    self.waiting[id] = nil
    timer:stop()
    timer:close()
    done(err, result)
  end
  timer:start(timeout, 0, vim.schedule_wrap(function()
    if self.waiting[id] then
      self.waiting[id]({ outcome = 'timeout' })
    end
  end))
  self:send({ id = id, method = method, params = params })
end

function Peer:close()
  self.closed = true
  for _, id in ipairs(vim.tbl_keys(self.waiting)) do
    -- A callback may already have ended another request.
    if self.waiting[id] then
      self.waiting[id]({ outcome = 'disconnected' })
    end
  end
end

--- Takes output in whatever pieces it arrives.
function Peer:feed(chunk)
  local from = 1
  while true do
    local at = chunk:find('\n', from, true)
    if not at then
      break
    end
    self.parts[#self.parts + 1] = chunk:sub(from, at - 1)
    local line = table.concat(self.parts)
    self.parts = {}
    from = at + 1
    if line:find('%S') then
      self:receive(line)
    end
  end
  if from <= #chunk then
    self.parts[#self.parts + 1] = chunk:sub(from)
  end
end

local function refuse(self, id, code, outcome)
  self:send({ id = id == nil and vim.NIL or id, error = { code = code, message = outcome, data = { outcome = outcome } } })
end

local function acceptable(spec, params)
  if type(params) ~= 'table' then
    return false
  end
  for name, kind in pairs(spec) do
    if type(params[name]) ~= kind then
      return false
    end
  end
  for name in pairs(params) do
    if not spec[name] then
      return false
    end
  end
  return true
end

function Peer:receive(line)
  local ok, message = pcall(vim.json.decode, line, { luanil = { object = true, array = true } })
  if not ok then
    return refuse(self, nil, -32700, 'parse_error')
  end
  if type(message) ~= 'table' then
    return refuse(self, nil, -32600, 'invalid_request')
  end
  if message.method then
    return self:serve(message)
  end
  local waiting = message.id and self.waiting[message.id]
  if not waiting then
    return -- too late
  end
  if type(message.error) == 'table' then
    local data = type(message.error.data) == 'table' and message.error.data or {}
    data.outcome = data.outcome or 'invalid_reply'
    waiting(data)
  elseif type(message.result) == 'table' then
    waiting(nil, message.result)
  else
    waiting({ outcome = 'invalid_reply' })
  end
end

function Peer:serve(message)
  local id = message.id
  if id == nil then
    return -- Nothing in the contract is sent as a notification to an editor.
  end
  if message.jsonrpc ~= '2.0' or type(message.method) ~= 'string'
      or (type(id) ~= 'string' and type(id) ~= 'number') then
    return refuse(self, nil, -32600, 'invalid_request')
  end
  for name in pairs(message) do
    if name ~= 'id' and name ~= 'method' and name ~= 'params' and name ~= 'jsonrpc' then
      return refuse(self, id, -32600, 'invalid_request')
    end
  end
  local handler = self.handlers[message.method]
  if not handler then
    return refuse(self, id, -32601, 'method_not_found')
  end
  if not acceptable(handler.params, message.params) then
    return refuse(self, id, -32602, 'invalid_params')
  end
  local answered = false
  local function reply(result)
    if not answered and not self.closed then
      answered = true
      self:send({ id = id, result = result })
    end
  end
  if not pcall(handler.run, message.params, reply) and not answered then
    answered = true
    refuse(self, id, -32603, 'internal_error')
  end
end

return M
