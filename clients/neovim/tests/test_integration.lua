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
    user = { id = string.rep('2', 32), name = 'Dev Example' }, scope = { id = 'global', name = 'global' },
    updateSet = { id = string.rep('3', 32), name = 'Greeting work', state = 'in progress', isDefault = false },
  }
  local revision, content = '7', '字\r\ntwo'
  local updates, entries, lose = 0, {}, false
  local handlers = {
    ['provider.identity'] = {
      params = { origin = 'string' },
      run = function(_, reply) reply(identity) end,
    },
    ['provider.find'] = {
      params = { origin = 'string', text = 'string' },
      run = function(p, reply)
        assert(p.text == 'Greet' and p.origin == identity.origin)
        reply({ origin = p.origin, userId = identity.user.id, denied = {}, missing = {}, more = {},
          searched = { 'sys_script_include' }, hidden = {}, unsearched = {},
          matches = { { table = 'sys_script_include', kind = 'Script Include', name = 'Greeting', scope = 'global', recordId = string.rep('1', 32) } } })
      end,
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
    ['provider.update'] = {
      params = { operationId = 'string', origin = 'string', table = 'string', recordId = 'string', field = 'string', text = 'string',
        revision = 'string', scopeId = 'string', updateSetId = 'string', userId = 'string' },
      run = function(p, reply)
        updates = updates + 1
        revision, content = tostring(tonumber(revision) + 1), p.text
        if lose then error('the reply is lost') end
        entries = { { id = string.rep('5', 32), updateSetId = p.updateSetId, revision = tostring(updates),
          updatedOn = '2026-01-02 03:04:05', updatedBy = 'dev.example' } }
        reply({ origin = p.origin, table = p.table, recordId = p.recordId, revision = revision,
          updatedOn = '2026-01-02 03:04:05', updatedBy = 'dev.example' })
      end,
    },
    ['provider.capture'] = {
      params = { origin = 'string', table = 'string', recordId = 'string', updateSetId = 'string' },
      run = function(p, reply)
        reply({ origin = p.origin, table = p.table, recordId = p.recordId, entries = entries })
      end,
    },
    ['provider.updates'] = {
      params = { origin = 'string', updateSetId = 'string', offset = 'number', limit = 'number' },
      run = function(p, reply)
        reply({ origin = p.origin, updateSetId = p.updateSetId, userId = identity.user.id, access = 'present', offset = p.offset,
          count = 1, entries = { { id = string.rep('5', 32), name = 'Greeting', table = 'sys_script_include', recordId = string.rep('1', 32) } } })
      end,
    },
    -- One entry in this set, and one with its name in another set. The names are optional, so pairs() must not see them.
    ['provider.reviewPage'] = {
      params = setmetatable({ origin = 'string', updateSetId = 'string', offset = 'number', limit = 'number' }, { __index = { names = 'table' } }),
      run = function(p, reply)
        local row = { id = string.rep('5', 32), name = 'sys_script_include_' .. string.rep('1', 32), type = 'Script Include', targetName = 'Greeting',
          action = 'INSERT_OR_UPDATE', scope = { id = 'global', name = 'Global' }, updatedBy = 'dev.example', updatedOn = '2026-01-02 03:04:05' }
        local set = { id = p.updateSetId, name = 'Greeting work', state = 'in progress', isDefault = false, scope = { id = 'global', name = 'Global' } }
        if p.names then
          assert(vim.deep_equal({ row.name }, p.names))
          row.id, row.updateSet, set = string.rep('6', 32), vim.tbl_extend('force', set, { id = string.rep('7', 32), name = 'Other work' }), nil
        end
        reply({ origin = p.origin, updateSetId = p.updateSetId, userId = identity.user.id, access = 'present', offset = p.offset,
          count = 1, updateSet = set, entries = { row } })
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
  for _, name in ipairs({ 'provider.register', 'provider.read', 'provider.identity', 'provider.update', 'provider.capture', 'provider.updates', 'provider.reviewPage', 'provider.find', 'field.open' }) do
    wanted[#wanted + 1] = { name = name, version = 1 }
  end
  ask('session.hello', { major = 1, minor = 1, kind = 'browser', clientId = 'fake', wanted = wanted })
  ask('provider.register', identity)
  local select = vim.ui.select
  vim.ui.select = function(rows, opts, done)
    t.match('Greeting.*Script Include.*global', opts.format_item(rows[1]))
    done(rows[1])
  end
  vim.cmd('NowSyncLocal find Greet')
  t.wait('find opens the script locally', function() return vim.fn.getline(1) == '字' end)
  vim.ui.select = select
  local file = ask('field.open', {
    origin = identity.origin, table = 'sys_script_include', recordId = string.rep('1', 32),
    field = 'script', preferredEditor = 'neovim',
  })
  t.eq('delivered', file.route)
  t.wait('cached context', function()
    return require('nowsync_client').statusline():find('acmedev.*global.*Greeting work.*ago')
  end)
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

  local ui = require('ui')
  local function run(command)
    t.notes = {}
    vim.cmd('NowSyncLocal ' .. command)
  end
  local function push()
    run('push')
    ui.tabs(t, 2)
    ui.enter()
  end
  ui.choose('Yes')
  run('push')
  t.note('push is off')
  local enabled = vim.system({ bin, 'push', 'enable', identity.origin, '--yes' }):wait(15000)
  assert(enabled.code == 0, 'push was not enabled')
  push()
  t.match('Greeting work', t.note('verified'))
  t.eq(1, updates)
  assert(content == 'mine\r\ntwo', 'other text was pushed')
  t.wait('the new state', function() return require('nowsync_client').statusline():find('synced') end)

  run('report')
  ui.tabs(t, 2)
  t.match('1 record.*Greeting', ui.shown()[1])
  vim.cmd.tabclose()

  run('review')
  ui.tabs(t, 2)
  t.match('Greeting .*in Other work, application Global.*Script Include %(1%)\n  INSERT_OR_UPDATE Greeting', ui.shown()[1])
  ui.enter()
  t.wait('the file of the entry', function() return vim.fn.getline(1) == 'mine' and vim.bo.buftype == '' end)
  vim.cmd('tabclose 2')

  -- Someone else edits another field of the record.
  revision = '10'
  vim.fn.setline(1, 'ours')
  vim.cmd('silent write')
  run('push')
  ui.tabs(t, 2)
  t.match('The record changed: revision 9, now 10%. This field', ui.shown()[1])
  t.match('Press Enter here to decide', ui.shown()[1])
  vim.cmd.tabclose()

  -- Someone else edits this field.
  revision, content = '11', 'theirs\r\ntwo'
  run('push')
  ui.tabs(t, 2)
  t.match('blocked.*has changed', ui.shown()[1])
  vim.cmd.tabclose()
  ui.choose('Keep remote')
  run('conflict')
  ui.tabs(t, 2)
  ui.enter()
  t.note('took the text')
  t.eq('theirs', vim.fn.getline(1))
  ui.choose('local text')
  run('history')
  ui.tabs(t, 2)
  t.eq({ 'ours\ntwo' }, ui.shown())
  vim.cmd.tabclose()

  -- The browser updates the record, but its answer is lost.
  lose = true
  vim.fn.setline(1, 'again')
  vim.cmd('silent write')
  ui.choose('Yes')
  push()
  t.note('unknown')
  t.eq(2, updates)
  run('queue')
  ui.tabs(t, 2)
  t.match('unknown', ui.shown()[1])
  ui.enter()
  t.note('capture not proven')
  t.eq(2, updates)
end)
