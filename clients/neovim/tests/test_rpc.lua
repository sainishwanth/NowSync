local function peer(handlers)
  local sent = {}
  local p = require('nowsync_client.rpc').new(function(line)
    assert(line:sub(-1) == '\n' and not line:sub(1, -2):find('\n'), 'one message per line')
    sent[#sent + 1] = vim.json.decode(line)
  end, handlers or {})
  return p, sent
end

test('matches replies by id in any order', function(t)
  local p, sent = peer()
  local got = {}
  p:request('field.refresh', { path = '/a' }, 1000, function(err, result) got.a = { err, result } end)
  p:request('field.refresh', { path = '/b' }, 1000, function(err, result) got.b = { err, result } end)
  t.eq({ '2.0', 'field.refresh', { path = '/a' } }, { sent[1].jsonrpc, sent[1].method, sent[1].params })
  p:feed(('{"jsonrpc":"2.0","id":%d,"result":{"n":2,"later":true}}\n'):format(sent[2].id))
  p:feed(('{"jsonrpc":"2.0","id":%d,"error":{"code":-32000,"message":"busy","data":{"outcome":"busy"}}}\n'):format(sent[1].id))
  t.eq({ nil, { n = 2, later = true } }, got.b)
  t.eq({ { outcome = 'busy' } }, got.a)
end)

test('reads partial and multiple lines per chunk', function(t)
  local seen = {}
  local p, sent = peer({ ['editor.state'] = { params = { path = 'string' }, run = function(params, reply)
    seen[#seen + 1] = params.path
    reply({ open = false, unsaved = false })
  end } })
  local line = '{"jsonrpc":"2.0","id":"s%d","method":"editor.state","params":{"path":"/ä%d"}}\n'
  local all = line:format(1, 1) .. '\r\n' .. line:format(2, 2) .. line:format(3, 3)
  for i = 1, #all - 90 do
    p:feed(all:sub(i, i))
  end
  p:feed(all:sub(#all - 89))
  t.eq({ '/ä1', '/ä2', '/ä3' }, seen)
  t.eq({ id = 's3', jsonrpc = '2.0', result = { open = false, unsaved = false } }, sent[3])
end)

test('refuses requests it does not understand', function(t)
  local p, sent = peer({ ['editor.state'] = { params = { path = 'string' }, run = function() error('must not run') end } })
  local function outcome(line)
    p:feed(line .. '\n')
    local last = sent[#sent]
    return { last.id, last.error.code, last.error.data.outcome }
  end
  t.eq({ 1, -32601, 'method_not_found' }, outcome('{"jsonrpc":"2.0","id":1,"method":"edit.commit","params":{}}'))
  t.eq({ 2, -32602, 'invalid_params' }, outcome('{"jsonrpc":"2.0","id":2,"method":"editor.state","params":{}}'))
  t.eq({ 3, -32602, 'invalid_params' }, outcome('{"jsonrpc":"2.0","id":3,"method":"editor.state","params":{"path":"/a","x":1}}'))
  t.eq({ 4, -32602, 'invalid_params' }, outcome('{"jsonrpc":"2.0","id":4,"method":"editor.state"}'))
  t.eq({ vim.NIL, -32700, 'parse_error' }, outcome('{"jsonrpc":'))
  t.eq({ vim.NIL, -32600, 'invalid_request' }, outcome('7'))
end)

test('answers with an error when a handler fails, without its text', function(t)
  local p, sent = peer({ ['editor.state'] = { params = { path = 'string' }, run = function() error('secret script') end } })
  p:feed('{"jsonrpc":"2.0","id":1,"method":"editor.state","params":{"path":"/a"}}\n')
  t.eq({ code = -32603, message = 'internal_error', data = { outcome = 'internal_error' } }, sent[1].error)
end)

test('ends requests on timeout and on close, once', function(t)
  local p, sent = peer()
  local got = {}
  p:request('field.diff', { path = '/a' }, 1, function(err) got[#got + 1] = err.outcome end)
  t.wait('the timeout', function() return #got == 1 end)
  p:feed(('{"jsonrpc":"2.0","id":%d,"result":{}}\n'):format(sent[1].id))
  p:request('field.diff', { path = '/a' }, 60000, function(err) got[#got + 1] = err.outcome end)
  p:close()
  p:close()
  p:request('field.diff', { path = '/a' }, 60000, function(err) got[#got + 1] = err.outcome end)
  t.eq({ 'timeout', 'disconnected', 'disconnected' }, got)
end)
