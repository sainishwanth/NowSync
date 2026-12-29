local ui = require('ui')
local origin = 'https://acmedev.service-now.com'
local id = function(c) return string.rep(c, 32) end
local acme, global = { id = id('4'), name = 'Acme App' }, { id = 'global', name = 'Global' }
local name = 'sys_script_include_' .. id('1')

local function entry(more)
  return vim.tbl_extend('force', { id = id('a'), name = name, type = 'Script Include', targetName = 'Greeting', action = 'INSERT_OR_UPDATE',
    table = 'sys_script_include', recordId = id('1'), scope = acme, replaceOnUpgrade = false, updatedBy = 'dev.example',
    updatedOn = '2026-01-02 03:04:05', fields = { 'script' } }, more or {})
end

local function review(more)
  return vim.tbl_extend('force', { origin = origin, user = { id = id('2'), name = 'Dev Example' },
    updateSet = { id = id('3'), name = 'Greeting work', state = 'in progress', isDefault = false, scope = acme },
    entries = { entry() }, hidden = 0, attention = {}, overlaps = { found = {}, checked = 1, notChecked = 0, complete = true, notes = {} } }, more or {})
end

--- An open file, and the review of its instance once it is asked for.
local function opened(t, answer)
  local fake = require('fake')
  local s = fake.connect()
  local path, record = fake.project('Greeting', 'mine\n')
  t.eq({ opened = true }, s:call('editor.open', fake.opening(record)))
  fake.answers['review.list'] = type(answer) == 'function' and answer or function() return answer end
  t.notes = {}
  return fake, s, path
end

local function shown(t, answer)
  local fake, s, path = opened(t, answer)
  vim.cmd('NowSyncLocal review')
  ui.tabs(t, 2)
  return ui.shown()[1], fake, s, path
end

test('review shows what to look at, possible overlaps and every entry', function(t)
  local text, _, s = shown(t, review({
    hidden = 1,
    entries = {
      { id = id('b'), name = 'sys_dictionary_x_acme_app_text', type = 'Dictionary', targetName = 'Text', action = 'DELETE', scope = global,
        replaceOnUpgrade = true, updatedBy = 'dev.example', updatedOn = '2026-01-02 03:04:05', fields = {} },
      entry(), entry({ id = id('c') }), { id = id('d'), fields = {} } },
    attention = { { kind = 'deletes', text = '1 entry has the action DELETE.' } },
    overlaps = { checked = 1, notChecked = 1, complete = false, notes = { '1 name was not checked.' }, found = { { id = id('e'), name = name,
      updateSet = { id = id('f'), name = 'Other work', state = 'in progress', scope = global }, updatedBy = 'other.example', updatedOn = '2026-01-03 03:04:05' } } },
  }))
  t.eq({ origin = origin }, s:next('review.list'))
  local want = {
    'Update set  Greeting work (in progress), application Acme App',
    'Instance    ' .. origin .. ', read as Dev Example',
    'Entries     4; hidden from you: 1',
    '',
    'Things to look at',
    '  - 1 entry has the action DELETE.',
    '',
    'Possible overlaps: the same name in another update set in progress',
    '  - Greeting (' .. name .. '): in Other work, application Global, changed by other.example on 2026-01-03 03:04:05 UTC',
    '  - 1 name was not checked.',
    '',
    'Dictionary (1)',
    '  DELETE Text (sys_dictionary_x_acme_app_text), changed by dev.example on 2026-01-02 03:04:05 UTC, application Global, replace on upgrade',
    '',
    'Script Include (2)',
    '  INSERT_OR_UPDATE Greeting (' .. name .. '), changed by dev.example on 2026-01-02 03:04:05 UTC',
    '  INSERT_OR_UPDATE Greeting (' .. name .. '), changed by dev.example on 2026-01-02 03:04:05 UTC',
    '',
    '[type not shown] (1)',
    '  [action not shown] [target not shown] ([name not shown])',
  }
  assert(text == table.concat(want, '\n'), text)
  t.eq({ 'nofile', false, true }, { vim.bo.buftype, vim.bo.modifiable, vim.bo.readonly })
end)

test('review does not call a set safe', function(t)
  local text = shown(t, review())
  t.match('None of the checks found something%..*does not show that the set is safe', text)
  t.match('None found for the 1 name checked, as far as the instance shows you%.', text)
end)

test('review of an empty set', function(t)
  t.match('The instance reports no entries in this update set%.', (shown(t, review({ entries = {} }))))
end)

test('review of a set whose entries are all hidden', function(t)
  local text = shown(t, review({ entries = {}, hidden = 3 }))
  t.match('counts 3 entries, but it shows none of them to you%. Check your roles%. Reading update sets usually needs an administrator role%.', text)
  assert(not text:find('no entries', 1, true) and not text:find('None', 1, true), text)
end)

test('an empty text is not one that is not shown', function(t)
  t.match('INSERT_OR_UPDATE %[target empty%] %(sys_', (shown(t, review({ entries = { entry({ targetName = '' }) } }))))
end)

test('review shows hidden characters and keeps a name in its line', function(t)
  local text = shown(t, review({ entries = { entry({ targetName = 'a\n  DELETE fake\226\128\174', name = 'x\27[2K\r', type = 'T\226\128\168é字' }) } }))
  assert(text:find('\nT<U+2028>é字 (1)\n  INSERT_OR_UPDATE a<U+000A>  DELETE fake<U+202E> (x<U+001B>[2K<U+000D>), changed', 1, true), text)
end)

-- Vim functions take text with a NUL for a Blob and fail.
test('review shows a NUL, and Enter works on its line', function(t)
  local text, _, s = shown(t, review({ entries = { entry({ targetName = 'ab\0cd', name = '\0' }) },
    attention = { { kind = 'hidden', text = '\0' } } }))
  assert(text:find('  INSERT_OR_UPDATE ab<U+0000>cd (<U+0000>), changed', 1, true), text)
  t.match('ab<U%+0000>cd', vim.api.nvim_get_current_line())
  ui.enter()
  t.eq('script', s:next('field.open').field)
end)

test('Enter opens a supported entry', function(t)
  local _, fake, s, path = shown(t, review({ entries = { entry(), entry({ id = id('b'), type = 'Table', fields = {} }) } }))
  fake.answers['field.open'] = function()
    t.replace(path, 'theirs\n')
    return { handle = '1', path = path, revision = '8', remoteRevision = '8', state = 'updated', remoteChanged = true, route = 'none', choices = {}, production = false }
  end
  -- The cursor waits on the first entry, not on the heading.
  t.match('INSERT_OR_UPDATE Greeting', vim.api.nvim_get_current_line())
  local first = vim.api.nvim_win_get_cursor(0)
  vim.cmd('$')
  ui.enter()
  t.note('cannot open this')
  t.eq(0, ui.sent(t, s, 'field.open'))
  vim.api.nvim_win_set_cursor(0, first)
  ui.enter()
  t.eq({ origin = origin, table = 'sys_script_include', recordId = id('1'), field = 'script', preferredEditor = 'none' }, s:next('field.open'))
  t.wait('the file', function() return vim.fs.normalize(vim.api.nvim_buf_get_name(0)) == path end)
  t.eq('theirs', vim.fn.getline(1))
end)

test('Enter asks for one of several fields', function(t)
  local _, fake, s = shown(t, review({ entries = { entry({ table = 'sp_widget', fields = { 'script', 'css' } }) } }))
  fake.answers['field.open'] = function() return nil, 'not_signed_in' end
  local asked = ui.choose(false)
  ui.enter()
  t.eq({ 'script', 'css' }, asked[1].items)
  t.eq(0, ui.sent(t, s, 'field.open'))
  ui.choose('css')
  ui.enter()
  t.eq('css', s:next('field.open').field)
  t.note('not signed in')
end)

-- In a fixed order, because the runner starts each test by its number.
for outcome, text in vim.spairs({ field_unavailable = 'your account may not read update sets on this instance%. This usually needs an administrator role',
  not_signed_in = 'not signed in', too_large = 'more than 10,000 entries or more than 8 MiB of text',
  list_changed = 'added or removed while the update set was read.*again', set_unknown = 'no current update set.*could not be read just now.*ry again.*usually needs an administrator role', provider_unavailable = 'no browser is connected', provider_disconnected = 'the browser disconnected',
  provider_outdated = 'extension does not know this operation', account_ambiguous = 'Disconnect the instance in one' }) do
  test('review explains ' .. outcome, function(t)
    opened(t, function() return nil, outcome, outcome == 'field_unavailable' and { access = 'denied' } or nil end)
    vim.cmd('NowSyncLocal review')
    t.note(text)
    t.eq(1, #vim.api.nvim_list_tabpages())
  end)
end

test('an older service loses only the review', function(t)
  local fake = require('fake')
  fake.answers['session.hello'] = function(params)
    return { major = 1, minor = 1, enabled = vim.tbl_filter(function(c) return c.name ~= 'review.list' end, params.wanted) }
  end
  local _, s = opened(t, review())
  vim.cmd('NowSyncLocal review')
  t.note('does not support')
  t.eq(0, ui.sent(t, s, 'review.list'))
end)
