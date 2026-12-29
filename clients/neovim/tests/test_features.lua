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
  local names = { 'browser', 'conflict', 'context', 'diff', 'explorer', 'find', 'find-cancel', 'history', 'info', 'link', 'open', 'pull', 'push', 'queue', 'refresh', 'report', 'review', 'start', 'status', 'stop', 'sys_id' }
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

test('health does not report a program of the current folder for a bare name', function(t)
  t.planted('nowsync')
  local problem
  for _, name in ipairs({ 'start', 'ok', 'info', 'warn' }) do vim.health[name] = function() end end
  vim.health.error = function(message) problem = message end
  require('nowsync_client.health').check()
  t.match('nowsync was not found', problem)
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
      return c.name ~= 'field.diff' and c.name ~= 'editor.context' and c.name ~= 'context.changed'
    end, params.wanted) }
  end
  local _, s = project(t, 'one')
  t.match('context unavailable', require('nowsync_client').statusline())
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

local modeline = '// vim: set textwidth=13 :\n'
local plugin = vim.fs.normalize(vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h'))

--- Starts another Neovim with this file. It has the plugin, but no connection.
--- Returns the text width that it ends with.
local function started(file, env)
  local child = vim.system({ vim.v.progpath, '--clean', '--headless', '--cmd', 'set modeline modelines=5',
    '--cmd', 'let &runtimepath = $NOWSYNC_TEST_PLUGIN . "," . &runtimepath', file,
    '-c', 'lua io.stdout:write(vim.fn.exists(":NowSyncLocal"), " ", vim.bo.textwidth)', '-c', 'qa!' },
    { env = vim.tbl_extend('force', { NOWSYNC_TEST_PLUGIN = plugin }, env or {}), timeout = 20000 }):wait()
  local loaded, width = child.stdout:match('(%d) (%d+)')
  assert(loaded == '2', 'the plugin was not loaded')
  return tonumber(width)
end

--- Opens a file with a modeline here and returns the text width that it gets.
local function width(t, path)
  t.write(path, modeline)
  vim.cmd.edit(path)
  return vim.bo.textwidth
end

test('a modeline of a workspace file has no effect before there is a connection', function(t)
  vim.o.modeline, vim.o.modelines = true, 5
  local inside, outside = t.dir .. '/r/workspace/acmedev/a.js', t.dir .. '/r/workspace-2/a.js'
  t.write(inside, modeline)
  t.write(outside, modeline)
  t.eq(13, started(outside))
  t.eq(0, started(inside), 'nvim {file}')
  t.eq(0, width(t, inside), ':edit')
  vim.cmd.edit()
  vim.cmd('doautocmd BufRead')
  t.eq(0, vim.bo.textwidth, 'read again')
  t.eq(13, width(t, outside))
  t.eq({ true, true }, { vim.bo.modeline, vim.go.modeline })
end)

test('a modeline has its effect again in a copy outside the workspace', function(t)
  vim.o.modeline, vim.o.modelines = true, 5
  t.eq(0, width(t, t.dir .. '/r/workspace/a.js'))
  vim.cmd('silent saveas ' .. vim.fn.fnameescape(t.dir .. '/a.js'))
  vim.cmd.edit()
  t.eq({ 13, true }, { vim.bo.textwidth, vim.bo.modeline })
  -- A user who turned modelines off keeps them off.
  vim.cmd('set nomodeline')
  t.eq(0, width(t, t.dir .. '/r/workspace/b.js'))
  vim.cmd('silent saveas ' .. vim.fn.fnameescape(t.dir .. '/b.js'))
  vim.cmd.edit()
  t.eq({ 0, false }, { vim.bo.textwidth, vim.bo.modeline })
end)

test('a modeline has no effect in the workspace of the settings file', function(t)
  vim.o.modeline, vim.o.modelines = true, 5
  t.write(t.dir .. '/r/config.json', vim.json.encode({ workspace = t.dir .. '/mine' }))
  t.eq(0, width(t, t.dir .. '/mine/a.js'))
  t.eq(13, width(t, t.dir .. '/r/workspace/a.js'))
  -- Without a usable setting only the default can be meant.
  for i, broken in ipairs({ '{', '[]', '1', 'null', '{"workspace":1}', '{"workspace":null}' }) do
    t.write(t.dir .. '/r/config.json', broken)
    t.eq(0, width(t, t.dir .. '/r/workspace/b' .. i .. '.js'), broken)
  end
end)

test('a modeline has no effect in the workspace that the service named', function(t)
  vim.o.modeline, vim.o.modelines = true, 5
  local fake = require('fake')
  t.eq(13, width(t, fake.root .. '/a.js'))
  fake.connect()
  t.eq(0, width(t, fake.root .. '/b.js'))
  require('nowsync_client.connection').stop()
  t.eq(0, width(t, fake.root .. '/c.js'), 'after the connection')
end)

test('a modeline has no effect in a workspace opened through a link', function(t)
  vim.o.modeline, vim.o.modelines = true, 5
  t.write(t.dir .. '/r/workspace/a.js', modeline)
  if not vim.uv.fs_symlink(t.dir .. '/r/workspace', t.dir .. '/link', { dir = true }) then
    return print('SKIP no permission to create links')
  end
  vim.cmd.edit(t.dir .. '/link/a.js')
  t.eq(0, vim.bo.textwidth)
end)

test('finds the workspace of a user without NOWSYNC_ROOT', function(t)
  if vim.fn.has('linux') == 0 then return print('SKIP the folders of Linux') end
  local home = t.dir .. '/home'
  local env = { NOWSYNC_ROOT = '', HOME = home, XDG_CONFIG_HOME = '' }
  local first, second = home .. '/NowSync/a.js', home .. '/other/a.js'
  t.write(first, modeline)
  t.write(second, modeline)
  t.eq({ 0, 13 }, { started(first, env), started(second, env) })
  t.write(home .. '/.config/nowsync/config.json', vim.json.encode({ workspace = home .. '/other' }))
  t.eq({ 13, 0 }, { started(first, env), started(second, env) })
end)
test('record links use the resolved target', function(t)
  local _, _, _, record = project(t, 'one')
  local opened, copied
  vim.ui.open = function(url) opened = url return {} end
  vim.fn.setreg = function(reg, text) if reg == '+' then copied = text end return 0 end
  local url = record.origin .. '/sys_script_include.do?sys_id=' .. record.recordId
  vim.cmd('NowSyncLocal browser')
  t.wait('browser', function() return opened == url end)
  vim.cmd('NowSyncLocal link')
  t.wait('link', function() return copied == url end)
  vim.cmd('NowSyncLocal sys_id')
  t.wait('id', function() return copied == record.recordId end)
  record.origin = 'http://acmedev.service-now.com'
  vim.cmd('NowSyncLocal browser')
  t.note('Invalid record')
  t.eq(url, opened)
end)
