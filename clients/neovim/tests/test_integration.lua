local repo = vim.fs.normalize(vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h:h:h'))

test('real binary with a fake browser', function(t)
  if vim.fn.executable('go') == 0 then
    io.stdout:write('SKIP go is unavailable\n')
    return
  end
  local bin = t.dir .. '/nowsync.exe'
  local build = vim.system({ 'go', 'build', '-o', bin, './cmd/nowsync' }, {
    cwd = repo, env = { GOPROXY = 'off', GOTOOLCHAIN = 'local', CGO_ENABLED = '0' },
  }):wait(150000)
  assert(build.code == 0, 'offline Go build failed')
  if vim.fn.has('win32') == 0 then
    local probe = assert(vim.uv.new_pipe())
    local ok, _, code = probe:bind(t.dir .. '/probe')
    probe:close()
    if not ok and code == 'EPERM' then
      io.stdout:write('SKIP Unix socket creation denied (EPERM)\n')
      return
    end
  end
  local conn = require('nowsync_client.connection')
  require('nowsync_client').setup({ cmd = { bin } })
  t.defer(function()
    conn.stop()
    vim.system({ bin, 'stop' }):wait(15000)
  end)
  conn.delays = {}
  conn.start()
  t.wait('registration', function() return conn.status.state ~= 'connecting' end)
  assert(conn.status.state == 'connected', 'real service registration failed')

  local identity = {
    origin = 'https://acmedev.service-now.com', production = false,
    user = { id = string.rep('2', 32), name = 'Dev Example' },
  }
  local revision, content = '7', '字\r\ntwo'
  local handlers = {
    ['provider.identity'] = {
      params = { origin = 'string' },
      run = function(_, reply) reply(identity) end,
    },
    ['provider.read'] = {
      params = { origin = 'string', table = 'string', recordId = 'string', fields = 'table' },
      run = function(p, reply)
        reply({
          origin = p.origin, table = p.table, recordId = p.recordId, userId = identity.user.id,
          name = 'Greeting', revision = revision, scope = { id = 'global', name = 'global' },
          fields = { { field = 'script', access = 'present', text = content } },
        })
      end,
    },
  }
  -- A second line proxy exercises the browser role without installing a native host.
  local peer, exited
  local child = assert(require('nowsync_client.process').spawn({ bin, 'connect' }, conn.environment(), {
    stdout = function(chunk) peer:feed(chunk) end,
    stderr = function() end,
    exit = function() exited = true end,
  }))
  t.defer(function()
    child.kill()
    t.wait('browser exit', function() return exited end)
  end)
  peer = require('nowsync_client.rpc').new(child.write, handlers)
  local function ask(method, params)
    local err, result
    peer:request(method, params, 15000, function(e, r) err, result = e, r end)
    t.wait(method, function() return exited or err or result end)
    assert(result, method .. ' failed')
    return result
  end
  local wanted = {}
  for _, name in ipairs({ 'provider.register', 'provider.read', 'provider.identity', 'field.open' }) do
    wanted[#wanted + 1] = { name = name, version = 1 }
  end
  ask('session.hello', { major = 1, minor = 1, kind = 'browser', clientId = 'fake', wanted = wanted })
  ask('provider.register', identity)
  local file = ask('field.open', {
    origin = identity.origin, table = 'sys_script_include', recordId = string.rep('1', 32),
    field = 'script', preferredEditor = 'neovim',
  })
  t.eq('delivered', file.route)
  assert(t.read(file.path) == content and vim.fn.getline(1) == '字')
  revision, content = '8', 'next\r\ntwo'
  vim.cmd('NowSyncLocal refresh')
  t.wait('refreshed buffer', function() return vim.fn.getline(1) == 'next' end)
  vim.fn.setline(1, 'mine')
  vim.cmd('NowSyncLocal refresh')
  t.note('unsaved')
  assert(t.read(file.path) == content and vim.bo.modified)
  vim.cmd('silent write')
  t.note('local changes')
  assert(t.read(file.path) == 'mine\r\ntwo')
end)
