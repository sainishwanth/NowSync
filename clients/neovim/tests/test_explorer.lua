local ui = require('ui')
local api = vim.api

--- The file of the current buffer. The temporary folder of Windows can have a short name.
local function current()
  return vim.fs.normalize(assert(vim.uv.fs_realpath(api.nvim_buf_get_name(0))))
end

--- Opens the explorer next to the current window and returns its window.
local function explore(t)
  vim.cmd('NowSyncLocal explorer')
  t.wait('the explorer', function() return api.nvim_buf_get_name(0):find('/explorer$') end)
  return api.nvim_get_current_win()
end

--- Presses a key on the first line with this text.
local function press(text, key)
  local lines = api.nvim_buf_get_lines(0, 0, -1, false)
  for row, line in ipairs(lines) do
    if line:find(text, 1, true) then
      api.nvim_win_set_cursor(0, { row, 0 })
      return vim.cmd.normal(vim.keycode(key or '<CR>'))
    end
  end
  error('no line with ' .. text .. ' in ' .. vim.inspect(lines))
end

local function shows(t, pattern)
  t.wait(pattern .. ' in ' .. vim.inspect(ui.shown()):sub(1, 500), function()
    return table.concat(ui.shown(), '\n'):find(pattern)
  end)
end

test('shows the workspace as a tree and reads a folder when it is opened', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', 'a\n')
  t.write(fake.root .. '/other.example.com/x_acme_app/sp_widget/Card.css.css', '')
  local s = fake.connect()
  explore(t)
  t.match('acmedev', ui.shown()[1])
  t.match('other%.example%.com', ui.shown()[1])
  assert(not ui.shown()[1]:find('global'), 'read more than was opened')
  -- A folder is read when it is opened, not before.
  t.write(fake.root .. '/acmedev/x_late_app/sys_script/Rule.script.js', '')
  press('acmedev')
  press('x_late_app')
  t.match('sys_script', ui.shown()[1])
  press('x_late_app')
  assert(not ui.shown()[1]:find('sys_script'), 'did not close the folder')
  press('global')
  press('sys_script_include')
  t.eq({ false, true, '' }, { vim.bo.modifiable, vim.bo.readonly, vim.v.warningmsg })
  press('Greeting.script.js')
  t.eq(path, current())
  t.eq(2, #api.nvim_tabpage_list_wins(0))
  t.eq(0, ui.sent(t, s, 'field.refresh'))
end)

--- Opens the folder that fake.project() writes to.
local function unfold()
  press('acmedev')
  press('global')
  press('sys_script_include')
end

test('shows the state of each file and looks again on return', function(t)
  local fake = require('fake')
  local _, one = fake.project('One', 'a\n')
  local two = fake.project('Two', 'b\n')
  fake.known[two].state = 'modified'
  t.write(vim.fs.dirname(two) .. '/notes.txt', 'mine')
  local s = fake.connect()
  local win = explore(t)
  t.eq(0, ui.sent(t, s, 'workspace.resolve'), 'asked without a file')
  unfold()
  shows(t, 'One%.script%.js  synced')
  shows(t, 'Two%.script%.js  modified')
  shows(t, 'notes%.txt  no record')
  press('Two.script.js')
  vim.fn.setline(1, 'unsaved')
  one.state = 'modified'
  api.nvim_set_current_win(win)
  shows(t, 'One%.script%.js  modified')
  shows(t, 'Two%.script%.js  unsaved')
end)

test('asks only for the files on the screen among thousands', function(t)
  local fake = require('fake')
  local folder = vim.fs.dirname((fake.project('A', '')))
  for i = 1, 5000 do t.write(('%s/Greeting%04d.script.js'):format(folder, i), '') end
  local s = fake.connect()
  explore(t)
  unfold()
  t.eq(5004, api.nvim_buf_line_count(0))
  shows(t, 'Greeting0001%.script%.js  no record')
  local asked = ui.sent(t, s, 'workspace.resolve')
  assert(asked < 100, 'asked for files that nobody sees')
  vim.cmd('normal! G')
  -- nvim -l has no screen to scroll.
  api.nvim_exec_autocmds('WinScrolled', { buffer = 0 })
  shows(t, 'Greeting5000%.script%.js  no record')
  assert(ui.sent(t, s, 'workspace.resolve') < 200, 'asked for files between')
end)

test('shows and opens files with unusual names', function(t)
  local fake = require('fake')
  fake.project('A', '')
  local folder = fake.root .. '/acmedev/global/sys_script_include/'
  -- These are valid on every system.
  local names = { "100% #1 'x' [y].script.js", '-u NONE.script.js', 'Grüße 字.script.js', '$HOME `id`.script.js', '_CON.script.js' }
  local other = {}
  if vim.fn.has('win32') == 0 then
    names[#names + 1] = 'a|b\\c*?.script.js'
    other[#other + 1] = 'line\nbreak.script.js'
    -- macOS accepts only valid UTF-8.
    if vim.fn.has('mac') == 0 then other[#other + 1] = 'latin\xfc.script.js' end
  end
  for _, name in ipairs(names) do t.write(folder .. name, name) end
  for _, name in ipairs(other) do t.write(folder .. name, name) end
  local s = fake.connect()
  local win = explore(t)
  unfold()
  for _, name in ipairs(names) do
    api.nvim_set_current_win(win)
    press(name)
    t.eq(name, vim.fs.basename(api.nvim_buf_get_name(0)), name)
    t.eq(name, vim.fn.getline(1))
  end
  if other[1] then
    api.nvim_set_current_win(win)
    press('break.script.js')
    t.eq('line', vim.fn.getline(1))
    s:call('editor.state', { path = t.dir })
  end
  t.eq(4 + #names + #other, api.nvim_buf_line_count(api.nvim_win_get_buf(win)))
  for _, request in ipairs(s.requests) do
    assert(not request.params.path or not request.params.path:find('[\n\xfc]'), 'sent a path that the contract does not allow')
  end
  t.wait('a state for the names that cannot be sent', function()
    local _, unknown = table.concat(ui.shown(), '\n'):gsub('script%.js  no record', '')
    return unknown >= #other
  end)
  t.eq({}, t.notes)
end)

test('can be closed while files are looked up', function(t)
  local fake = require('fake')
  fake.project('Greeting', 'a\n')
  local waiting
  fake.answers['workspace.resolve'] = function(_, s) waiting = s.last['workspace.resolve'] end
  local s = fake.connect()
  explore(t)
  unfold()
  t.wait('the question', function() return waiting end)
  vim.cmd.close()
  s:send({ id = waiting, result = { state = 'synced' } })
  s:call('editor.state', { path = t.dir })
  t.eq('', vim.v.errmsg)
  t.eq({}, t.notes)
  -- It starts again as if nothing had happened.
  explore(t)
  press('acmedev')
end)

test('compares a file from the tree', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', 'a\n')
  fake.answers['field.diff'] = function() return { base = 'b\n', ['local'] = 'l\n', remote = 'r\n' } end
  local s = fake.connect()
  explore(t)
  unfold()
  press('sys_script_include', 'd')
  t.eq(0, ui.sent(t, s, 'field.diff'))
  press('Greeting.script.js', 'd')
  ui.tabs(t, 2)
  t.eq({ 'b', 'l', 'r' }, ui.shown())
  t.eq(path, vim.fs.normalize(s:next('field.diff').path))
end)

test('refreshes a file from the tree, open or not', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', 'a\n')
  local result = { state = 'updated', revision = '8', path = path }
  fake.answers['field.refresh'] = function()
    t.replace(path, 'b\n')
    return result
  end
  fake.connect()
  local win = explore(t)
  unfold()
  press('Greeting.script.js', 'r')
  t.note('Greeting%.script%.js.*updated')
  t.eq(2, #api.nvim_list_wins())
  press('Greeting.script.js')
  local buf = api.nvim_get_current_buf()
  t.eq('b', vim.fn.getline(1))
  t.replace(path, 'c\n')
  fake.answers['field.refresh'] = function()
    t.replace(path, 'd\n')
    return result
  end
  api.nvim_set_current_win(win)
  press('Greeting.script.js', 'r')
  t.wait('the new text', function() return api.nvim_buf_get_lines(buf, 0, 1, false)[1] == 'd' end)
end)

test('refresh keeps local edits, says so and shows the new state', function(t)
  local fake = require('fake')
  local path, record = fake.project('Greeting', 'mine\n')
  fake.answers['field.refresh'] = function()
    record.state = 'modified'
    return { state = 'local_changes', cause = 'disk', revision = '7', path = path }
  end
  fake.connect()
  explore(t)
  unfold()
  shows(t, 'synced')
  press('Greeting.script.js', 'r')
  t.note('kept')
  shows(t, 'modified')
  t.eq('mine\n', t.read(path))
  fake.answers['field.refresh'] = function() return nil, 'provider_unavailable' end
  press('Greeting.script.js', 'r')
  t.note('no browser is connected')
end)

test('reads the folders again and keeps them open', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', 'a\n')
  fake.connect()
  explore(t)
  unfold()
  t.write(vim.fs.dirname(path) .. '/New.script.js', '')
  vim.uv.fs_unlink(path)
  press('Greeting.script.js')
  t.note('cannot be read')
  press('Greeting.script.js', 'R')
  t.match('New%.script%.js', ui.shown()[1])
  assert(not ui.shown()[1]:find('Greeting'), 'still shows a deleted file')
end)

test('says why it cannot show anything', function(t)
  local fake = require('fake')
  vim.cmd('NowSyncLocal explorer')
  t.note('not connected')
  fake.connect()
  explore(t)
  t.match('empty', ui.shown()[1])
  press('empty')
end)

test('opening it again goes to the window that shows it', function(t)
  local fake = require('fake')
  fake.project('Greeting', 'a\n')
  fake.connect()
  local win = explore(t)
  press('acmedev')
  vim.cmd('wincmd p')
  t.eq(win, explore(t))
  t.match('global', ui.shown()[1])
  t.eq(2, #api.nvim_list_wins())
end)

test('a file opened from the last window does not look like the tree', function(t)
  local fake = require('fake')
  fake.project('Greeting', 'a\n')
  fake.connect()
  explore(t)
  unfold()
  vim.cmd.only()
  press('Greeting.script.js')
  t.eq({ 2, '', 'a' }, { #api.nvim_list_wins(), vim.wo.winbar, vim.fn.getline(1) })
end)

test('completes known instances from the workspace without browser reads', function(t)
  local fake = require('fake')
  fake.project('Greeting', '')
  local s = fake.connect()
  t.eq({ 'https://acmedev.service-now.com' }, vim.fn.getcompletion('NowSyncLocal pull https://ac', 'cmdline'))
  t.eq({}, vim.fn.getcompletion('NowSyncLocal pull https://acmedev.service-now.com ', 'cmdline'))
  t.eq(0, #s.requests)
end)

test('completes and opens literal workspace paths one folder at a time', function(t)
  local fake = require('fake')
  local path = fake.project('100% #字 [x]', '')
  fake.connect()
  local cmd = 'NowSyncLocal open '
  local folder = 'acmedev/global/sys_script_include/'
  t.eq({ 'acmedev/' }, vim.fn.getcompletion(cmd .. 'ac', 'cmdline'))
  local matches = vim.fn.getcompletion(cmd .. folder .. '100', 'cmdline')
  t.eq(1, #matches)
  vim.cmd(cmd .. matches[1])
  t.eq(path, current())
  vim.cmd(cmd .. '../outside')
  t.note('workspace file')
end)

test('bounds simultaneous state requests even on tall screens', function(t)
  local fake = require('fake')
  for i = 1, 24 do fake.project('Greeting' .. i, '') end
  local waiting = {}
  fake.answers['workspace.resolve'] = function(_, s)
    table.insert(waiting, s.last['workspace.resolve'])
  end
  local s = fake.connect()
  explore(t)
  unfold()
  s:call('editor.state', { path = t.dir })
  assert(#waiting > 0 and #waiting <= 4, 'too many outstanding state requests')
  local count = #waiting
  s:send({ id = waiting[1], result = { state = 'synced' } })
  t.wait('next file', function() return #waiting > count end)
end)

test('refuses a tree entry replaced with a link after expansion', function(t)
  local fake = require('fake')
  local path = fake.project('Greeting', '')
  local target = t.dir .. '/other.js'
  t.write(target, '')
  fake.connect()
  explore(t)
  unfold()
  assert(vim.uv.fs_unlink(path))
  if not vim.uv.fs_symlink(target, path) then
    io.stdout:write('SKIP symbolic links unavailable\n')
    return
  end
  press('Greeting.script.js')
  t.match('/explorer$', api.nvim_buf_get_name(0))
  t.note('cannot be read')
end)

test('completes a partially typed file with escaped spaces in a portable workspace', function(t)
  local fake = require('fake')
  fake.root = fake.root .. '/Team #1 字'
  local path = fake.project('Greeting letter', '')
  fake.connect()
  local cmd = 'NowSyncLocal open '
  local prefix = 'acmedev/global/sys_script_include/Greeting\\ l'
  local files = vim.fn.getcompletion(cmd .. prefix, 'cmdline')
  t.eq(1, #files)
  vim.cmd(cmd .. files[1])
  t.eq(path, current())
end)
