local origin = 'https://acmedev.service-now.com'
local function setup()
  local fake = require('fake')
  local s = fake.connect()
  fake.answers['script.origins'] = function() return { origins = { origin } } end
  return fake, s
end

test('find on active instance and open widget fields without losing unsaved text', function(t)
  local fake, s = setup()
  local path, record = fake.project('Greeting', 'saved\n')
  s:call('editor.open', fake.opening(record))
  vim.api.nvim_set_current_line('mine')
  fake.answers['script.origins'] = function() return { origins = { 'https://acmeuat.service-now.com', origin } } end
  fake.answers['script.find'] = function()
    return { matches = { { table = 'sp_widget', kind = 'Widget', name = 'Greet\n', scope = 'global', recordId = record.recordId,
      fields = { { field = 'script', writable = true }, { field = 'link', writable = false } } } }, denied = { 'sys_script' }, missing = {}, more = { 'sp_widget' } }
  end
  fake.answers['field.open'] = function() return { path = path, state = 'local_changes' } end
  local choices = {}
  vim.ui.select = function(items, opts, done)
    choices[#choices + 1] = opts.format_item(items[#items])
    done(items[#items])
  end
  vim.cmd('NowSyncLocal find Greet me')
  t.eq({ origin = origin, text = 'Greet me' }, s:next('script.find'))
  for _, field in ipairs({ 'script', 'link' }) do
    t.eq({ origin = origin, table = 'sp_widget', recordId = record.recordId, field = field, preferredEditor = 'none' }, s:next('field.open'))
  end
  t.match('Greet<U%+000A>.*Widget.*global', choices[1])
  t.eq('All fields', choices[2])
  t.note('sys_script.*sp_widget')
  t.eq('mine', vim.api.nvim_get_current_line())
end)

test('find ignores a late answer after another prompt was cancelled', function(t)
  local _, s = setup()
  local asked, shown = false, false
  vim.ui.input = function(opts, done) asked = opts.prompt; done(nil) end
  vim.ui.select = function() shown = true end
  local find = require('nowsync_client').find
  find('Greet')
  s:next('script.find')
  find()
  t.wait('name prompt', function() return asked end)
  t.match('acmedev', asked)
  s:send({ id = s.last['script.find'], result = { matches = { {} }, denied = { 'sys_script' }, missing = {}, more = {} } })
  s:call('editor.state', { path = '/other' })
  t.eq(false, shown)
  assert(not table.concat(t.notes):find('sys_script'))
end)

test('choose a host, wait for Enter and report partial empty results', function(t)
  local fake, s = setup()
  local enter, prompt
  fake.answers['script.origins'] = function() return { origins = { 'https://acmeuat.service-now.com', origin } } end
  fake.answers['script.find'] = function()
    return { matches = {}, denied = { 'sys_script' }, missing = { 'sp_widget' }, more = { 'sys_ui_action' } }
  end
  vim.ui.select = function(items, _, done) done(items[2]) end
  vim.ui.input = function(opts, done) enter, prompt = done, opts.prompt end
  vim.cmd('NowSyncLocal find')
  t.wait('prompt', function() return enter end)
  t.match('acmedev', prompt)
  t.eq(nil, s.last['script.find'])
  enter(' Greet ')
  t.eq({ origin = origin, text = 'Greet' }, s:next('script.find'))
  t.note('sys_script.*sp_widget.*sys_ui_action')
  assert(not table.concat(t.notes):lower():match('no match'))
end)

test('no connected instance explains Connect', function(t)
  local fake, s = setup()
  fake.answers['script.origins'] = function() return { origins = {} } end
  vim.cmd('NowSyncLocal find Greeting')
  t.note('Connect')
  t.eq(nil, s.last['script.find'])
end)

test('old service leaves other commands connected', function(t)
  local fake = require('fake')
  fake.answers['session.hello'] = function(params)
    return { major = 1, minor = 1, enabled = vim.tbl_filter(function(c) return not c.name:match('^script%.') end, params.wanted) }
  end
  fake.connect()
  vim.cmd('NowSyncLocal find Greeting')
  t.note('nowsync stop')
  vim.cmd('NowSyncLocal status')
  t.note('connected')
end)

test('cancel while waiting drops the reply', function(t)
  local _, s = setup()
  local client = require('nowsync_client')
  client.find('Greeting')
  s:next('script.find')
  client.cancel_find()
  s:send({ id = s.last['script.find'], result = { matches = {}, denied = {}, missing = { 'sp_widget' }, more = {} } })
  s:call('editor.state', { path = '/other' })
  assert(not table.concat(t.notes):find('sp_widget'))
end)

test('searching names the host and find-cancel drops the reply', function(t)
  local _, s = setup()
  vim.cmd('NowSyncLocal find Greeting')
  s:next('script.find')
  t.note('searching on acmedev')
  vim.cmd('NowSyncLocal find-cancel')
  s:send({ id = s.last['script.find'], result = { matches = {}, denied = {}, missing = { 'sp_widget' }, more = {} } })
  s:call('editor.state', { path = '/other' })
  assert(not table.concat(t.notes):find('sp_widget'))
end)

test('a complete empty answer only describes visible scripts', function(t)
  local fake = setup()
  fake.answers['script.find'] = function() return { matches = {}, denied = {}, missing = {}, more = {} } end
  vim.cmd('NowSyncLocal find Greeting')
  t.note('None that your account can see')
end)

test('hidden matches and unsearched tables are named', function(t)
  local fake = setup()
  fake.answers['script.find'] = function() return { matches = {}, denied = {}, missing = {}, more = {}, hidden = { 'sp_widget' }, unsearched = { 'sys_script' } } end
  vim.cmd('NowSyncLocal find Greeting')
  t.note('hidden from your account: sp_widget.*Not searched: sys_script')
end)

test('a long list of refused tables stays on one line', function(t)
  local fake = setup()
  fake.answers['script.find'] = function() return { matches = {}, denied = { 'a', 'b', 'c', 'd', 'e' }, missing = {}, more = { 'f', 'g', 'h' } } end
  vim.cmd('NowSyncLocal find Greeting')
  t.note('Your account cannot read: a, b and 3 more%. More matches exist, use a longer text: f, g, h$')
end)

for _, case in ipairs({ { 'account_ambiguous', 'Disconnect the instance' }, { 'identity_changed', 'signed%-in user changed' }, { 'search_replaced', 'another search was started' } }) do
  local outcome, pattern = unpack(case)
  test('search advice for ' .. outcome, function(t)
    local fake = setup()
    fake.answers['script.find'] = function() return nil, outcome end
    vim.cmd('NowSyncLocal find Greeting')
    t.note(pattern)
  end)
end

test('all fields continues after an unavailable field and names it', function(t)
  local fake, s = setup()
  local path, record = fake.project('Greeting', 'saved\n')
  fake.answers['script.find'] = function()
    return { matches = { { table = 'sp_widget', recordId = record.recordId, fields = { { field = 'css' }, { field = 'script' } } } }, denied = {}, missing = {}, more = {} }
  end
  fake.answers['field.open'] = function(p)
    if p.field == 'css' then return nil, 'field_unavailable' end
    return { path = path, state = 'created' }
  end
  vim.ui.select = function(items, _, done) done(items[#items]) end
  vim.cmd('NowSyncLocal find Greeting')
  t.eq('css', s:next('field.open').field)
  t.eq('script', s:next('field.open').field)
  t.note('could not open: css')
end)

test('old extension gives update advice', function(t)
  local fake = setup()
  fake.answers['script.find'] = function() return nil, 'provider_outdated' end
  vim.cmd('NowSyncLocal find Greeting')
  t.note('extension.*Update')
end)
