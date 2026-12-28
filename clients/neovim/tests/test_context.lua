test('status preserves local state across context changes', function(t)
  local fake = require('fake')
  local snapshot = { ageSeconds = 70, connected = true, production = true, pushEnabled = false,
    user = { name = 'Dev' }, scope = { name = 'Global' }, notProductionSince = '2026-01-01',
    updateSet = { name = '%{bad}' .. string.rep('字', 120), state = 'complete', isDefault = true } }
  fake.answers['editor.context'] = function(q) snapshot.origin = q.origin return snapshot end
  local s = fake.connect()
  local path, record = fake.project('Greeting', 'one')
  vim.cmd.edit(path)
  local status = require('nowsync_client').statusline
  t.wait('warning', function() return status():find('Default') end)
  t.match('synced.*acmedev.*Global.*1m', status())
  t.match('closed', status())
  t.match('production', status())
  assert(not status():find('%%') and not status():find(string.rep('字', 30)))
  vim.cmd('NowSyncLocal context')
  t.note('2026%-01%-01')
  vim.fn.setline(1, 'two')
  snapshot = { connected = true, ambiguous = true, ageSeconds = 33 }
  s:call('context.changed', { origin = record.origin })
  t.wait('different accounts', function() return status():find('browsers differ') end)
  assert(not status():find('Global'))
  snapshot = { connected = false }
  s:call('context.changed', { origin = record.origin })
  t.wait('disconnect', function() return status():find('unsaved.*browser not connected') end)
end)

-- Opens a file from a browser. The other functions change what the service answers.
local function opened(t, production)
  local fake = require('fake')
  local answer
  local function set(more, updateSet)
    answer = vim.tbl_extend('force', { ageSeconds = 5, connected = true, ambiguous = false, production = false, pushEnabled = true,
      user = { name = 'Dev' }, scope = { name = 'Global' },
      updateSet = vim.tbl_extend('force', { name = 'Work', state = 'in progress' }, updateSet or { isDefault = false }) }, more or {})
  end
  set({ connected = false })
  fake.answers['editor.context'] = function(q)
    if not answer then return nil, 'timeout' end
    answer.origin = q.origin
    return answer
  end
  local s = fake.connect()
  local _, record = fake.project('Greeting', 'one')
  s:call('editor.open', fake.opening(record, { production = production or false }))
  local status = require('nowsync_client').statusline
  return {
    set = set,
    status = status,
    changed = function(more, updateSet)
      set(more, updateSet)
      s:call('context.changed', { origin = record.origin })
    end,
    fails = function()
      answer = nil
      s:call('context.changed', { origin = record.origin })
    end,
    expect = function(pattern)
      t.wait(pattern .. ' in the status line', function() return status():find(pattern) end)
    end,
  }
end

local last = '! production %(last known%)'

-- The flag comes from the browser that opened the file, or from a later context.
for _, source in ipairs({ 'open request', 'context' }) do
  test('a production warning known from the ' .. source .. ' survives every lost connection', function(t)
    local o = opened(t, source == 'open request')
    if source == 'context' then
      o.changed({ production = true })
      o.expect('! production ·')
    end
    o.changed({ connected = false })
    o.expect('acmedev · browser not connected · ' .. last .. '$')
    vim.cmd('NowSyncLocal context')
    t.note('Treated as production: yes %(last known%)')
    o.fails()
    o.expect('acmedev · context unavailable · ' .. last .. '$')
    vim.cmd('NowSyncLocal stop')
    t.match('%(offline%) · ' .. last .. '$', o.status())
    o.set({ connected = false })
    vim.cmd('NowSyncLocal start')
    o.expect('browser not connected · ' .. last .. '$')
    -- Only a browser that is connected can say that it is not production.
    o.set()
    vim.cmd('NowSyncLocal context')
    o.expect('Work · %d+s ago$')
    o.set({ connected = false })
    vim.cmd('NowSyncLocal context')
    o.expect('browser not connected$')
  end)
end

test('an unknown Default flag is marked and never shown as yes or no', function(t)
  local o = opened(t)
  o.changed({}, {})
  o.expect('Work · ! Default%? · %d+s ago$')
  vim.cmd('NowSyncLocal context')
  t.note('Default: unknown')
  o.changed({ updateSet = vim.NIL })
  o.expect('Global · %? · ! Default%? · %d+s ago$')
  -- Here the line already says why nothing is known about the set.
  o.changed({ ambiguous = true, updateSet = vim.NIL })
  o.expect('browsers differ · %d+s ago$')
end)

test('a set named Default counts as Default without its flag', function(t)
  local o = opened(t)
  o.changed({}, { name = ' default ' })
  o.expect('! Default ·')
  vim.cmd('NowSyncLocal context')
  t.note('Default: yes')
end)

test('both spellings of the open state are not a closed set', function(t)
  local o = opened(t)
  o.changed({}, { isDefault = false, name = 'Other', state = 'in_progress' })
  o.expect('Other · %d+s ago$')
  o.changed({}, { isDefault = false, state = 'ignore' })
  o.expect('! closed ·')
end)

test('the age runs on after the report', function(t)
  local o = opened(t)
  o.changed({ ageSeconds = 600 })
  o.expect('· 10m ago$')
  local time = os.time
  os.time = function() return time() + 600 end
  local text = o.status()
  os.time = time
  t.match('· 20m ago$', text)
end)
