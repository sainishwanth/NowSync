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
