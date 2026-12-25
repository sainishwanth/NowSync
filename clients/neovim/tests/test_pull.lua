-- The program is replaced here. test_integration.lua runs the real one.
local ui = require('ui')
local origin = 'https://acmedev.service-now.com'

--- Starts a pull. The returned table holds what was started, and ends it.
local function start(t, args)
  local child = { killed = 0, count = 0 }
  require('nowsync_client.process').spawn = function(argv, env, on)
    child.argv, child.env, child.on, child.count = argv, env, on, child.count + 1
    return { write = function() end, kill = function() child.killed = child.killed + 1 end }
  end
  function child.finish(code, report, errors)
    if report then child.on.stdout(type(report) == 'string' and report or vim.json.encode(report)) end
    if errors then child.on.stderr(errors) end
    child.on.exit(code)
  end
  t.defer(function() require('nowsync_client.pull').leave() end)
  require('nowsync_client').setup({ cmd = { vim.v.progpath, 'first' } })
  vim.cmd('NowSyncLocal pull ' .. (args or origin .. ' x_acme_app'))
  return child
end

local function field(name, result, more)
  return vim.tbl_extend('force', { table = 'sys_script_include', recordId = string.rep('1', 32), field = 'script', name = name,
    result = result }, more or {})
end

local function report(fields, problems, skipped)
  return { origin = origin, scope = 'x_acme_app', fields = fields, problems = problems or {}, skipped = skipped or {} }
end

test('pull runs the program without a shell and shows that it is working', function(t)
  vim.env.VIMRUNTIME = '/somewhere'
  local child = start(t)
  t.eq({ vim.fn.exepath(vim.v.progpath), 'first', 'pull', origin, 'x_acme_app', '--json' }, child.argv)
  t.eq(nil, child.env.VIMRUNTIME)
  t.match('x_acme_app.*' .. vim.pesc(origin), ui.shown()[1])
  t.wait('the time', function() return ui.shown()[1]:find('[1-9]%d* s so far') end)
  child.finish(0, report({ field('One', 'opened', { state = 'created', path = '/one' }) }))
  t.match('[Oo]pened all 1', t.note('x_acme_app'))
  t.match('opened +sys_script_include%.script  One.*created', ui.shown()[1])
  assert(not ui.shown()[1]:find('so far'), 'still shows progress')
end)

test('pull shows every result and never calls a part of it a success', function(t)
  local child = start(t)
  child.finish(1, report({
    field('One', 'opened', { state = 'created', path = '/one' }),
    field('Two', 'kept', { state = 'local_changes', path = '/two', reason = 'local edits' }),
    field('Three', 'failed', { outcome = 'timeout', reason = 'the browser did not answer in time; try again' }),
    field('Four\nlines', 'cancelled', { reason = 'not read' }),
    field('Five', 'other'),
  }, { { table = 'sys_script', outcome = 'field_unavailable', access = 'hidden' } }, { { table = 'sys_ui_page', count = 3 } }))
  local note = t.note('x_acme_app')
  t.match('[Oo]pened 1 of 5', note)
  assert(not note:find('all'), note)
  local text = ui.shown()[1]
  for _, want in ipairs({ 'failed +sys_script_include%.script  Three.*in time', 'kept +sys_script_include%.script  Two.*local edits',
    'cancelled +sys_script_include%.script  Four%^@lines.*not read', 'failed +sys_script_include%.script  Five.*unknown result',
    'failed +sys_script  .*does not show every record', 'skipped +sys_ui_page  3 records', '1 table' }) do
    t.match(want, text)
  end
  assert(text:find('Three') < text:find('One'), 'failures are not first')
end)

local partial = {
  ['a table that was not listed'] = { 1, { { field('One', 'opened') }, { { table = 'sys_script', outcome = 'timeout' } } } },
  ['a program that reports a failure'] = { 1, { { field('One', 'opened') } } },
  ['a cancelled field'] = { 1, { { field('One', 'cancelled') } } },
}
for _, name in ipairs(vim.fn.sort(vim.tbl_keys(partial))) do
  local case = partial[name]
  test('pull is not complete with ' .. name, function(t)
    start(t).finish(case[1], report(unpack(case[2])))
    assert(not t.note('x_acme_app'):find('all'), 'reported full success')
    t.match('not complete', t.notes[1])
  end)
end

test('pull says when there is nothing to open', function(t)
  start(t).finish(0, report({}, {}, { { table = 'sys_ui_page', count = 1 } }))
  t.note('nothing to open')
end)

local invalid = { nothing = '', garbage = '{"fields":', ['another shape'] = '{"fields":[]}', ['fields without a name'] =
  '{"fields":[{"result":"opened"}],"problems":[],"skipped":[]}' }
for _, name in ipairs(vim.fn.sort(vim.tbl_keys(invalid))) do
  local output = invalid[name]
  test('pull is not a success when the program answers ' .. name, function(t)
    start(t).finish(0, output, 'private diagnostic')
    t.match('without a result', t.note('x_acme_app'))
    assert(not ui.shown()[1]:find('private'), 'untrusted stderr displayed')
  end)
end

test('pull explains a refusal', function(t)
  start(t).finish(9, nil, '{"error":"text","outcome":"scope_not_found"}\n')
  t.note('no scope with this name')
end)

test('pull explains wrong arguments', function(t)
  start(t, 'acmedev x_acme_app').finish(2, nil, 'Usage')
  t.note('NowSyncLocal pull https://')
  local child = start(t, origin)
  t.eq(0, child.count)
  t.eq(2, #t.notes)
end)

test('pull without the program says so', function(t)
  require('nowsync_client').setup({ cmd = { 'nowsync-does-not-exist' } })
  vim.cmd('NowSyncLocal pull ' .. origin .. ' x_acme_app')
  t.note('was not found')
  t.eq(1, #vim.api.nvim_list_tabpages())
end)

test('pull never runs a program of the current folder for a bare name', function(t)
  local started
  require('nowsync_client.process').spawn = function(argv) started = argv[1] end
  t.planted('nowsync')
  require('nowsync_client').setup({ cmd = { 'nowsync' } })
  vim.cmd('NowSyncLocal pull ' .. origin .. ' x_acme_app')
  t.eq(nil, started)
  t.note('was not found')
end)

test('pull is cancelled with a key and shows what was read before', function(t)
  local child = start(t)
  vim.cmd.normal('c')
  t.eq(1, child.killed)
  t.match('[Cc]ancelling', ui.shown()[1])
  child.finish(1, report({ field('One', 'opened'), field('Two', 'cancelled') }), 'Cancelled: no new reads\n')
  t.match('[Oo]pened 1 of 2', t.note('x_acme_app'))
  vim.cmd.normal('c')
  t.eq(1, child.killed)
end)

test('pull cancelled before the first field, or stopped at once', function(t)
  local child = start(t)
  vim.cmd.normal('c')
  child.finish(1, nil, 'Cancelled: no new reads\n{"error":"cancelled before any field was read"}\n')
  t.match('cancelled', t.note('x_acme_app'))
end)

test('pull runs once at a time and survives the end of its window', function(t)
  local child = start(t)
  vim.cmd.tabclose()
  vim.cmd('NowSyncLocal pull ' .. origin .. ' x_other_app')
  t.note('already running')
  t.eq(1, child.count)
  t.match('x_acme_app', ui.shown()[1])
  vim.cmd.tabclose()
  child.finish(0, report({ field('One', 'opened') }))
  t.note('[Oo]pened all')
  t.eq(1, #vim.api.nvim_list_tabpages())
  vim.cmd('NowSyncLocal pull')
  t.match('One', ui.shown()[1])
end)

test('pull shows new texts in open files and opens a file from the list', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', 'old\n')
  local kept = fake.project('Kept', 'mine\n')
  vim.cmd.edit(path)
  local buf = vim.api.nvim_get_current_buf()
  local child = start(t)
  t.replace(path, 'new\n')
  child.finish(1, report({ field('Greeting', 'opened', { state = 'updated', path = path }),
    field('Kept', 'kept', { state = 'local_changes', path = kept, reason = 'local edits' }) }))
  t.eq({ 'new' }, vim.api.nvim_buf_get_lines(buf, 0, -1, false))
  vim.fn.search('Kept')
  ui.enter()
  t.eq('mine', vim.fn.getline(1))
  t.eq(kept, vim.fs.normalize(vim.api.nvim_buf_get_name(0)))
end)

test('leaving Neovim cancels a pull', function(t)
  local child = start(t)
  vim.api.nvim_exec_autocmds('VimLeavePre', {})
  t.eq(1, child.killed)
end)

test('a separate child returning local changes cannot claim success even on exit zero', function(t)
  local script = t.dir .. '/CLI #1 字.lua'
  local reply = report({ field('Greeting', 'opened', { state = 'local_changes' }) })
  t.write(script, ([[
    assert(arg[1] == 'pull' and arg[2] == %q and arg[3] == 'x_acme_app' and arg[4] == '--json')
    io.stdout:write(%q)
  ]]):format(origin, vim.json.encode(reply)))
  require('nowsync_client').setup({ cmd = { vim.v.progpath, '--clean', '-l', script } })
  t.defer(function() require('nowsync_client.pull').leave() end)
  vim.cmd('NowSyncLocal pull ' .. origin .. ' x_acme_app')
  t.match('Opened 0 of 1', t.note('x_acme_app'))
  t.match('kept +sys_script_include%.script', ui.shown()[1])
end)

test('rejects invalid paths in a successful report without touching buffers', function(t)
  start(t).finish(0, report({ field('Greeting', 'opened', { state = 'updated', path = vim.empty_dict() }) }))
  t.match('without a result', t.note('x_acme_app'))
end)

test('preserves edits typed while the pull runs and warns about the buffer', function(t)
  local path = require('fake').project('Greeting', 'old\n')
  vim.cmd.edit(path)
  local buf = vim.api.nvim_get_current_buf()
  local child = start(t)
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { 'mine' })
  t.replace(path, 'new\n')
  child.finish(0, report({ field('Greeting', 'opened', { state = 'updated', path = path }) }))
  t.eq(true, vim.bo[buf].modified)
  t.eq({ 'mine' }, vim.api.nvim_buf_get_lines(buf, 0, -1, false))
  t.note('unsaved changes')
  t.match('unsaved', ui.shown()[1])
end)
