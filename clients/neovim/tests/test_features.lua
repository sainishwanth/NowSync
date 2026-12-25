local function project(t, text)
  local fake = require('fake')
  local s = fake.connect()
  local path, record = fake.project('Greeting', text)
  t.eq({ opened = true }, s:call('editor.open', fake.opening(record)))
  return fake, s, path, record
end

test('exact bytes', function(t)
  vim.o.fileencodings = 'latin1'
  vim.o.fileformats = 'unix'
  local text = '字\r\né'
  local _, _, path = project(t, text)
  t.eq('dos', vim.bo.fileformat)
  vim.cmd('setlocal fixeol eol ff=unix fenc=latin1')
  vim.cmd('silent write')
  assert(t.read(path) == text, 'changed bytes')
  t.eq({ false, false, 'dos', 'utf-8' }, { vim.bo.fixeol, vim.bo.eol, vim.bo.fileformat, vim.bo.fileencoding })
end)

test('local save and rename', function(t)
  local _, s, path, record = project(t, 'one')
  local status = require('nowsync_client').statusline
  t.match('synced', status())
  vim.fn.setline(1, 'two')
  t.match('unsaved', status())
  vim.cmd('silent write ' .. vim.fn.fnameescape(t.dir .. '/copy'))
  t.match('unsaved', status())
  record.state = 'modified'
  vim.cmd('silent write')
  t.eq(path, vim.fs.normalize(s:next('workspace.resolve').path))
  t.wait('modified status', function() return status():find('modified') end)
  t.note('local changes')
  vim.cmd('silent saveas ' .. vim.fn.fnameescape(t.dir .. '/other'))
  t.eq('', status())
end)

test('refresh keeps view folds and undo', function(t)
  local fake, _, path = project(t, 'a\nb\nc\nd\ne\n')
  vim.cmd('1,2fold')
  vim.api.nvim_win_set_cursor(0, { 4, 0 })
  fake.answers['field.refresh'] = function()
    t.replace(path, 'a\nb\nc\nnew\ne\n')
    return { state = 'updated', revision = '8', path = path }
  end
  vim.cmd('NowSyncLocal refresh')
  t.wait('reload', function() return vim.fn.getline(4) == 'new' end)
  t.eq(4, vim.fn.line('.'), 'cursor')
  t.eq(1, vim.fn.foldclosed(1), 'fold')
  t.eq(false, vim.bo.modified, 'modified')
  vim.cmd('silent undo')
  assert(vim.fn.getline(4) == 'd', 'lost undo')
end)

test('commands mappings and info', function(t)
  local fake = require('fake')
  local client = require('nowsync_client')
  client.setup({ cmd = fake.cmd })
  local names = { 'conflict', 'diff', 'explorer', 'history', 'info', 'open', 'pull', 'push', 'queue', 'refresh', 'report','start', 'status', 'stop' }
  t.eq(names, vim.fn.getcompletion('NowSyncLocal ', 'cmdline'))
  for _, name in ipairs(names) do
    assert(vim.fn.maparg('<Plug>(NowSyncLocal-' .. name .. ')', 'n') ~= '')
  end
  vim.cmd('NowSyncLocal start')
  fake.session(1):next('editor.register')
  vim.cmd.edit((fake.project('Greeting', '')))
  vim.cmd('NowSyncLocal info')
  t.match('Greeting', t.note('acmedev'))
  t.match('synced', client.statusline())
  vim.cmd('NowSyncLocal status')
  t.note('connected')
  vim.cmd('NowSyncLocal stop')
  t.match('offline', client.statusline())
end)

test('scratch diff', function(t)
  local fake, _, path = project(t, 'one')
  fake.answers['field.diff'] = function()
    return { base = 'base\n', ['local'] = 'one', remote = '字\r\ntwo' }
  end
  vim.fn.setline(1, 'unsaved')
  vim.cmd('NowSyncLocal diff')
  t.wait('three windows', function() return #vim.api.nvim_tabpage_list_wins(0) == 3 end)
  local names = {}
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local buf = vim.api.nvim_win_get_buf(win)
    t.eq({ true, 'nofile', false }, { vim.wo[win].diff, vim.bo[buf].buftype, vim.bo[buf].modifiable })
    names[#names + 1] = vim.fs.basename(vim.api.nvim_buf_get_name(buf))
  end
  t.eq({ 'base', 'local', 'remote' }, names)
  vim.cmd.tabclose()
  assert(t.read(path) == 'one' and vim.fn.getline(1) == 'unsaved' and vim.bo.modified)
end)

test('health reports missing binary', function(t)
  require('nowsync_client').setup({ cmd = { 'nowsync-does-not-exist' } })
  local problem
  vim.health.start = function() end
  vim.health.error = function(message) problem = message end
  require('nowsync_client.health').check()
  t.match('nowsync%-does%-not%-exist', problem)
end)

test('direct workspace edit', function(t)
  local fake = require('fake')
  fake.connect()
  local path = fake.project('Greeting', 'hé\r\n字')
  vim.cmd.edit(path)
  local status = require('nowsync_client').statusline
  t.wait('workspace identity', function() return status():find('synced') end)
  vim.cmd('silent write')
  assert(t.read(path) == 'hé\r\n字')
  vim.cmd('silent write ' .. vim.fn.fnameescape(t.dir .. '/copy'))
  vim.cmd.edit(t.dir .. '/copy')
  t.eq('', status())
end)

test('disabled operations stay local', function(t)
  local fake = require('fake')
  fake.answers['session.hello'] = function(params)
    return { major = 1, minor = 1, enabled = vim.tbl_filter(function(c)
      return c.name ~= 'field.diff'
    end, params.wanted) }
  end
  local _, s = project(t, 'one')
  vim.cmd('NowSyncLocal diff')
  t.note('does not support')
  t.eq({}, s.requests)
end)

test('redacts arbitrary child diagnostics', function(t)
  local fake = require('fake')
  local conn = require('nowsync_client.connection')
  conn.delays = {}
  fake.connect():exit(1, 'private diagnostic')
  assert(not t.note('NowSyncLocal start'):find('private diagnostic'), 'untrusted stderr displayed')
end)

test('unknown request members', function(t)
  local fake = require('fake')
  local s = fake.connect()
  s:send({ id = 'bad', method = 'editor.state', extra = true, params = { path = t.dir } })
  t.wait('refusal', function() return s.replies.bad end)
  assert(s.replies.bad.error, 'accepted an unknown member')
end)

test('forced write conversion', function(t)
  local _, _, path = project(t, 'one\r\ntwo')
  pcall(vim.cmd, 'silent write ++ff=unix')
  assert(t.read(path) == 'one\r\ntwo', 'write converted line endings')
end)

test('adjacent manual folds', function(t)
  local fake, _, path = project(t, 'a\nb\nc\nd\ne\n')
  vim.cmd('1,2fold')
  vim.cmd('3,4fold')
  vim.cmd('5')
  fake.answers['field.refresh'] = function()
    t.replace(path, 'a\nb\nc\nd\nsix\n')
    return { state = 'updated', revision = '8', path = path }
  end
  vim.cmd('NowSyncLocal refresh')
  t.wait('reload', function() return vim.fn.getline(5) == 'six' end)
  t.eq(3, vim.fn.foldclosed(3))
end)

test('cleanup continues on failure', function(t)
  local finished = false
  t.defer(function() finished = true end)
  t.defer(function() error('cleanup failed') end)
  local ok = pcall(t.finish)
  assert(not ok and finished, 'missed cleanup')
end)

test('reopening preserves manual folds', function(t)
  local fake, s, _, record = project(t, 'a\nb\nc\n')
  vim.cmd('1,2fold')
  vim.cmd('3')
  t.eq({ opened = true }, s:call('editor.open', fake.opening(record)))
  t.eq(1, vim.fn.foldclosed(1))
end)

test('health reports the executable, connection and protocol even offline', function(t)
  local notes = {}
  for _, name in ipairs({ 'ok', 'info', 'warn', 'error', 'start' }) do
    vim.health[name] = function(line) table.insert(notes, line) end
  end
  local health = require('nowsync_client.health')
  require('nowsync_client').setup({ cmd = { 'nowsync-does-not-exist' } })
  health.check()
  t.match('was not found.*stopped.*protocol 1%.1', table.concat(notes, ' '))
  notes = {}
  require('fake').connect()
  health.check()
  t.match(vim.pesc(vim.fn.exepath(vim.v.progpath)) .. '.*Connected.*protocol 1%.1', table.concat(notes, ' '))
end)
