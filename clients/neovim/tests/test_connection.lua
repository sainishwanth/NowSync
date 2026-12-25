local function client() return require('nowsync_client.connection') end

local function start(fake)
  require('nowsync_client').setup({ cmd = fake.cmd })
  client().start()
end

local function state(t, want)
  t.wait('state ' .. want, function() return client().status.state == want end)
end

test('introduces itself and registers with its folder', function(t)
  local fake = require('fake')
  vim.cmd.cd(t.dir)
  start(fake)
  local s = fake.session(1)
  local hello = s:next('session.hello')
  t.eq({ 1, 1, 'neovim' }, { hello.major, hello.minor, hello.kind })
  t.match('^[%w_.:-]+$', hello.clientId)
  local names = {}
  for _, want in ipairs(hello.wanted) do
    t.eq(1, want.version)
    names[#names + 1] = want.name
  end
  table.sort(names)
  table.sort(fake.wanted)
  t.eq(fake.wanted, names)
  t.eq({ surface = 'neovim', actions = { 'open', 'state' }, workspace = vim.uv.cwd() }, s:next('editor.register'))
  state(t, 'connected')
  t.eq(fake.root, client().status.root)
  t.eq({}, t.notes)
end)

test('registers again when the folder changes', function(t)
  local fake = require('fake')
  local s = fake.connect()
  vim.cmd.cd(t.dir)
  t.eq(vim.uv.cwd(), s:next('editor.register').workspace)
end)

test('reports a missing program once and does not retry', function(t)
  client().delays = { 1, 1, 1 }
  require('nowsync_client').setup({ cmd = { 'nowsync-that-does-not-exist' } })
  client().start()
  t.match('nowsync%-that%-does%-not%-exist', t.note('was not found'))
  t.eq({ 'failed', 1 }, { client().status.state, #t.notes })
end)

test('never runs a program of the current folder for a bare name', function(t)
  local ran = t.planted('nowsync')
  client().delays = { 1 }
  client().start()
  t.eq('failed', client().status.state)
  t.match('was not found', t.note('nowsync'))
  t.eq(nil, vim.uv.fs_stat(ran))
  -- The same folder given in full is a place to look.
  vim.env.PATH = t.dir .. '/here'
  t.match('/here/nowsync', require('nowsync_client.process').program('nowsync'))
end)

--- Looks for a program on a computer that has only the file named in there.
local function search(name, system, there)
  local probed = {}
  system.executable = function(path)
    probed[#probed + 1] = path
    return path == there
  end
  return require('nowsync_client.process').program(name, system), probed
end

test('looks a bare name up in absolute PATH folders only', function(t)
  local unix = { windows = false, path = ':.:..:bin:./bin:/usr/bin::/opt/bin/' }
  t.eq({ '/opt/bin/nowsync', { '/usr/bin/nowsync', '/opt/bin/nowsync' } }, { search('nowsync', unix, '/opt/bin/nowsync') })
  t.eq({ '', {} }, { search('nowsync', { windows = false, path = ':.:bin' }, 'bin/nowsync') })
end)

test('looks a bare name up in absolute PATH folders only on Windows', function(t)
  local function windows(path, pathext) return { windows = true, path = path, pathext = pathext } end
  -- No current folder, and nothing that depends on the current folder or drive.
  local relative = ';.;..;bin;.\\bin;C:;C:bin;\\bin;/bin;"."'
  t.eq({ '', {} }, { search('nowsync', windows(relative, '.EXE'), './nowsync.exe') })
  local path = relative .. ';C:\\Tools;"D:\\Program Files\\NowSync\\";\\\\server\\share'
  t.eq({ '//server/share/nowsync.cmd', {
    'C:/Tools/nowsync.exe', 'C:/Tools/nowsync.cmd',
    'D:/Program Files/NowSync/nowsync.exe', 'D:/Program Files/NowSync/nowsync.cmd',
    '//server/share/nowsync.exe', '//server/share/nowsync.cmd',
  } }, { search('nowsync', windows(path, '.EXE;.CMD'), '//server/share/nowsync.cmd') })
  -- A name with an extension of PATHEXT is complete, and PATHEXT may be unset.
  t.eq({ 'C:/nowsync.EXE', { 'C:/nowsync.EXE' } }, { search('nowsync.EXE', windows('C:\\', '.exe'), 'C:/nowsync.EXE') })
  t.eq({ 'C:/nowsync.cmd', { 'C:/nowsync.com', 'C:/nowsync.exe', 'C:/nowsync.bat', 'C:/nowsync.cmd' } },
    { search('nowsync', windows('C:/'), 'C:/nowsync.cmd') })
end)

for side, advice in pairs({ client = 'Update this plugin', server = 'nowsync stop' }) do
  test('explains that the ' .. side .. ' is too old', function(t)
    local fake = require('fake')
    client().delays = { 1, 1, 1 }
    fake.answers['session.hello'] = function() return nil, 'incompatible_major', { upgrade = side } end
    start(fake)
    t.note(advice)
    state(t, 'failed')
    t.wait('the end of the process', function() return not fake.alive(fake.session(1).pid) end)
    t.eq(1, #fake.sessions)
  end)
end

test('refuses a service without the editor operations', function(t)
  local fake = require('fake')
  fake.answers['session.hello'] = function()
    return { major = 1, minor = 0, enabled = { { name = 'field.diff', version = 1 } }, disabled = { { name = 'editor.open', reason = 'unavailable' } } }
  end
  start(fake)
  t.note('versions')
  state(t, 'failed')
end)

test('reconnects after a loss and repeats its registration', function(t)
  local fake = require('fake')
  client().delays = { 1, 1 }
  fake.connect():exit(0)
  local s = fake.session(2)
  s:next('session.hello')
  s:next('editor.register')
  state(t, 'connected')
  t.eq({}, t.notes)
end)

test('gives up after its attempts, says why, and starts on demand', function(t)
  local fake = require('fake')
  client().delays = { 1, 1 }
  local hello, dead = fake.answers['session.hello'], true
  fake.answers['session.hello'] = function(params, s)
    if dead then
      return s:exit(6, 'daemon failed to start: check file permissions\n')
    end
    return hello(params)
  end
  start(fake)
  t.match('daemon failed to start: check file permissions', t.note('NowSyncLocal start'))
  state(t, 'failed')
  t.eq({ 3, 1 }, { #fake.sessions, #t.notes })
  dead = false
  client().start()
  state(t, 'connected')
end)

test('stops without a leftover process and stays stopped', function(t)
  local fake = require('fake')
  client().delays = { 1 }
  local s = fake.connect()
  local ended
  client().request('field.refresh', { path = '/a' }, function(err) ended = err.outcome end)
  client().stop()
  t.eq({ 'stopped', 'disconnected' }, { client().status.state, ended })
  t.wait('the end of the process', function() return not fake.alive(s.pid) end)
  local waited
  vim.defer_fn(function() waited = true end, 100)
  t.wait('some time', function() return waited end)
  t.eq({ 1, 'stopped' }, { #fake.sessions, client().status.state })
  client().start()
  state(t, 'connected')
end)

test('starting twice keeps one connection', function(t)
  local fake = require('fake')
  start(fake)
  client().start()
  state(t, 'connected')
  client().start()
  t.eq(1, #fake.sessions)
end)

test('gives the service a clean environment', function(t)
  -- The service passes it on to the editors it starts, which are other Neovims.
  local fake = require('fake')
  vim.env.MYVIMRC = '/somewhere'
  local env = client().environment()
  t.eq({}, { env.NVIM, env.VIM, env.VIMRUNTIME, env.MYVIMRC })
  t.eq(vim.env.NOWSYNC_ROOT, env.NOWSYNC_ROOT)
  t.eq({ ROOT = vim.env.NOWSYNC_ROOT }, fake.connect().env)
end)

--- Writes a configuration that uses the plugin, for a Neovim of its own.
local function configuration(t, fake)
  local plugin = vim.fs.dirname(vim.fs.dirname(fake.cmd[4]))
  t.write(t.dir .. '/init.lua', ("vim.opt.runtimepath:prepend(%q)\nrequire('nowsync_client').setup({ cmd = %s })\n"):format(plugin, vim.inspect(fake.cmd)))
  return t.dir .. '/init.lua'
end

test('does not start without a user interface', function(t)
  local fake = require('fake')
  local result = vim.system({ vim.v.progpath, '--headless', '-i', 'NONE', '-u', configuration(t, fake), '+lua io.stdout:write(vim.fn.exists("#nowsync_client"))', '+qa' }):wait(20000)
  t.eq({ 0, '1', '' }, { result.code, result.stdout, result.stderr })
  t.eq(0, #fake.sessions)
end)

test('starts with the user interface and leaves nothing behind at :qa', function(t)
  local fake = require('fake')
  local code, errors = nil, {}
  local job = vim.fn.jobstart({ vim.v.progpath, '--embed', '-i', 'NONE', '-u', configuration(t, fake) }, {
    rpc = true,
    on_stderr = function(_, lines) vim.list_extend(errors, lines) end,
    on_exit = function(_, status) code = status end,
  })
  vim.rpcrequest(job, 'nvim_ui_attach', 80, 24, {})
  local s = fake.session(1)
  s:next('editor.register')
  vim.rpcnotify(job, 'nvim_command', 'qa')
  t.wait('the exit', function() return code end)
  t.eq({ 0, '' }, { code, table.concat(errors) })
  t.wait('the end of the process', function() return not fake.alive(s.pid) end)
end)
