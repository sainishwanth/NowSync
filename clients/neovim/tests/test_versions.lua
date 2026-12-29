local ui = require('ui')
local origin = 'https://acmedev.service-now.com'

--- An open file whose text differs from its base, and other text on the instance.
local function opened(t)
  local fake = require('fake')
  local s = fake.connect()
  local path, record = fake.project('Greeting', 'mine\n')
  record.state = 'modified'
  t.eq({ opened = true }, s:call('editor.open', fake.opening(record, { localChanges = true })))
  fake.answers['field.diff'] = function()
    return { handle = '1', path = path, base = 'before\n', ['local'] = 'mine\n', remote = 'theirs\n', revision = '7', remoteRevision = '8' }
  end
  t.notes = {}
  return fake, s, path, record
end

local function resolved(path, state)
  return { handle = '1', path = path, revision = '8', state = state }
end

test('conflict shows three texts and changes nothing without a choice', function(t)
  local _, s, path = opened(t)
  local asked = ui.choose(false)
  vim.cmd('NowSyncLocal conflict')
  ui.tabs(t, 2)
  t.eq({ 'before', 'mine', 'theirs' }, vim.list_slice(ui.shown(), 2))
  t.match('revision 8', ui.shown()[1])
  t.eq(0, #asked)
  ui.enter()
  t.eq(1, #asked)
  t.match('later', asked[1].items[1])
  t.eq(2, #vim.api.nvim_list_tabpages())
  vim.cmd.tabclose()
  t.eq(0, ui.sent(t, s, 'conflict.resolve'))
  t.eq('mine\n', t.read(path))
end)

test('conflict keeps the local text', function(t)
  local fake, s, path = opened(t)
  fake.answers['conflict.resolve'] = function() return resolved(path, 'modified') end
  ui.choose('Keep local')
  vim.cmd('NowSyncLocal conflict')
  ui.tabs(t, 2)
  ui.enter()
  local params = s:next('conflict.resolve')
  t.eq({ 'local', '8', path }, { params.keep, params.remoteRevision, vim.fs.normalize(params.path) })
  t.note('kept the local text.*NowSyncLocal push')
  t.eq(1, #vim.api.nvim_list_tabpages())
  t.eq('mine', vim.fn.getline(1))
  t.eq(0, ui.sent(t, s, 'edit.stage'))
end)

test('conflict takes the text of the instance and says where the local one is', function(t)
  local fake, _, path, record = opened(t)
  fake.answers['conflict.resolve'] = function()
    t.replace(path, 'theirs\n')
    record.state = 'synced'
    return resolved(path, 'synced')
  end
  local asked = ui.choose('Keep remote')
  vim.cmd('NowSyncLocal conflict')
  ui.tabs(t, 2)
  ui.enter()
  t.note('NowSyncLocal history')
  t.eq('theirs', vim.fn.getline(1))
  t.eq(false, vim.bo.modified)
  t.match('history', table.concat(asked[1].items, ' '))
  t.wait('the state', function() return require('nowsync_client').statusline():find('synced') end)
end)

test('conflict refuses unsaved edits', function(t)
  local _, s = opened(t)
  vim.fn.setline(1, 'unsaved')
  vim.cmd('NowSyncLocal conflict')
  t.note('[Ss]ave')
  t.eq(0, ui.sent(t, s, 'field.diff'))
end)

test('conflict never replaces edits made while it was open', function(t)
  local fake, s, path = opened(t)
  fake.answers['conflict.resolve'] = function() return resolved(path, 'synced') end
  local file = vim.api.nvim_get_current_buf()
  ui.choose('Keep remote')
  vim.cmd('NowSyncLocal conflict')
  ui.tabs(t, 2)
  vim.api.nvim_buf_set_lines(file, 0, -1, false, { 'typed meanwhile' })
  ui.enter()
  t.note('[Ss]ave')
  t.eq(0, ui.sent(t, s, 'conflict.resolve'))
  t.eq({ 'typed meanwhile' }, vim.api.nvim_buf_get_lines(file, 0, -1, false))
end)

test('conflict explains a refusal and leaves the file alone', function(t)
  local fake, _, path = opened(t)
  fake.answers['conflict.resolve'] = function() return nil, 'stale_base' end
  ui.choose('Keep remote')
  vim.cmd('NowSyncLocal conflict')
  ui.tabs(t, 2)
  ui.enter()
  t.note('has changed.*NowSyncLocal conflict')
  t.eq('mine\n', t.read(path))
end)

test('conflict says when there is none', function(t)
  local fake = opened(t)
  fake.answers['field.diff'] = function()
    return { base = 'before\n', ['local'] = 'mine\n', remote = 'before\n', revision = '7', remoteRevision = '7' }
  end
  vim.cmd('NowSyncLocal conflict')
  t.note('still has the text.*no conflict.*gave up.*%-%-keep local')
  t.eq(1, #vim.api.nvim_list_tabpages())
end)

test('history lists saved versions and shows one read-only', function(t)
  local fake, s, path = opened(t)
  fake.answers['history.list'] = function()
    return { entries = {
      { id = '9', jobId = '4', source = 'replaced', revision = '7', savedAt = '2026-01-02T03:04:05Z' },
      { id = '8', source = 'local', revision = '6', savedAt = '2026-01-01T03:04:05Z' },
    } }
  end
  fake.answers['history.read'] = function() return { text = 'older\ntext' } end
  vim.fn.setline(1, 'unsaved')
  local asked = ui.choose('revision 6')
  vim.cmd('NowSyncLocal history')
  ui.tabs(t, 2)
  t.match('2026%-01%-02T03:04:05Z.*revision 7', asked[1].items[1])
  local params = s:next('history.read')
  t.eq({ '8', path }, { params.id, vim.fs.normalize(params.path) })
  t.eq({ 'older\ntext' }, ui.shown())
  t.eq({ 'nofile', false, true }, { vim.bo.buftype, vim.bo.modifiable, vim.bo.readonly })
  vim.cmd.tabclose()
  t.eq('unsaved', vim.fn.getline(1))
  t.eq('mine\n', t.read(path))
end)

test('history without a choice or a version shows nothing', function(t)
  local fake, s = opened(t)
  local entries = { { id = '9', source = 'server', revision = '7', savedAt = '2026-01-02T03:04:05Z' } }
  fake.answers['history.list'] = function() return { entries = entries } end
  local asked = ui.choose(false)
  vim.cmd('NowSyncLocal history')
  t.wait('the list', function() return #asked == 1 end)
  t.eq(0, ui.sent(t, s, 'history.read'))
  entries = {}
  vim.cmd('NowSyncLocal history')
  t.note('no saved versions')
  t.eq(1, #asked)
end)

test('report shows the records of the current update set', function(t)
  local fake, s = opened(t)
  fake.answers['report.updates'] = function()
    return { origin = origin, user = { id = string.rep('2', 32), name = 'Dev Example' },
      updateSet = { id = string.rep('3', 32), name = 'Greeting work', state = 'in progress' }, hidden = 2, unnamed = 1,
      records = { { table = 'sys_script_include', recordId = string.rep('1', 32), name = 'Greeting' },
        { table = 'sys_script', recordId = string.rep('4', 32) } } }
  end
  vim.cmd('NowSyncLocal report')
  ui.tabs(t, 2)
  t.eq({ origin = origin }, s:next('report.updates'))
  local text = ui.shown()[1]
  for _, part in ipairs({ origin, 'Dev Example', 'Greeting work', 'in progress', '2 records', 'sys_script_include', 'Greeting',
    string.rep('4', 32), '2 entries are hidden', '1 entry names no single record' }) do
    assert(text:find(part, 1, true), 'the report does not show ' .. part)
  end
  t.eq(false, vim.bo.modifiable)
end)

test('report explains a missing update set', function(t)
  local fake = opened(t)
  fake.answers['report.updates'] = function() return nil, 'set_unknown' end
  vim.cmd('NowSyncLocal report')
  t.note('no current update set.*could not be read just now.*ry again')
end)

test('report explains that the entries changed meanwhile', function(t)
  local fake = opened(t)
  fake.answers['report.updates'] = function() return nil, 'list_changed' end
  vim.cmd('NowSyncLocal report')
  t.note('added or removed while the update set was read, so nothing is shown')
end)

test('report explains that the account may not read update sets', function(t)
  local fake = opened(t)
  fake.answers['report.updates'] = function() return nil, 'field_unavailable', { access = 'denied' } end
  vim.cmd('NowSyncLocal report')
  t.note('your account may not read update sets on this instance%. This usually needs an administrator role')
end)

test('a comparison shows mixed line endings', function(t)
  local fake = opened(t)
  fake.answers['field.diff'] = function()
    return { base = 'a\r\nb\r\n', ['local'] = 'a\r\nb\n', remote = 'a\nb\n', revision = '7', remoteRevision = '8' }
  end
  vim.cmd('NowSyncLocal diff')
  ui.tabs(t, 2)
  t.wait('three windows', function() return #vim.api.nvim_tabpage_list_wins(0) == 3 end)
  t.eq({ 'a\nb', 'a\r\nb', 'a\nb' }, ui.shown())
  local bars = {}
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do bars[#bars + 1] = vim.wo[win].winbar end
  t.eq({ 'base CRLF', 'local mixed CRLF and LF', 'remote LF' }, bars)
end)
