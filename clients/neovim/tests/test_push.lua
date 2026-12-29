local ui = require('ui')
local choose, enter, sent, shown = ui.choose, ui.enter, ui.sent, ui.shown

local origin = 'https://acmedev.service-now.com'
local user = { id = string.rep('2', 32), name = 'Dev Example' }
local scope = { id = 'global', name = 'global' }
local set = { id = string.rep('3', 32), name = 'Greeting work', state = 'in progress' }

local function job(changes)
  return vim.tbl_extend('force', {
    jobId = '4', state = 'staged', origin = origin, table = 'sys_script_include', recordId = string.rep('1', 32),
    field = 'script', name = 'Greeting', baseRevision = '7', problems = {}, user = user, scope = scope, updateSet = set,
    createdAt = '2026-01-02T03:04:05Z', updatedAt = '2026-01-02T03:04:05Z',
  }, changes or {})
end

local function reviewed(changes)
  return vim.tbl_extend('force', {
    job = job({ state = 'awaiting_approval' }), guard = 'checked', base = 'before\n', remote = 'before\n', ['local'] = 'after\n',
    remoteRevision = '7', user = user, scope = scope, updateSet = set, production = false, preconditions = {},
    reviewId = 'approval1', expiresAt = '2026-01-02T03:09:05Z',
  }, changes or {})
end

--- An open file with a saved edit, and a service that would accept its push.
local function edited(t)
  local fake = require('fake')
  local s = fake.connect()
  local path, record = fake.project('Greeting', 'after\n')
  record.state = 'modified'
  t.eq({ opened = true }, s:call('editor.open', fake.opening(record, { localChanges = true })))
  fake.answers['push.status'] = function() return { origin = origin, enabled = true, defaultSet = false, guard = 'checked' } end
  fake.answers['edit.stage'] = function() return job() end
  fake.answers['edit.review'] = function() return reviewed() end
  fake.answers['edit.cancel'] = function() return job({ state = 'held' }) end
  fake.answers['edit.commit'] = function()
    return job({ state = 'verified', value = 'matched', capture = 'proven', revision = '8' })
  end
  return fake, s, path, record
end

local function review(t)
  vim.cmd('NowSyncLocal push')
  ui.tabs(t, 2)
end

test('reviews the saved text and commits it after a yes', function(t)
  local _, s, path = edited(t)
  local asked = choose('Yes')
  review(t)
  local stage = s:next('edit.stage')
  t.eq('explicit', stage.intent)
  t.eq(path, vim.fs.normalize(stage.path))
  t.match('^%w+$', stage.operationId)
  t.eq(nil, stage.text)
  t.eq({ jobId = '4' }, s:next('edit.review'))
  local texts = shown()
  t.eq(3, #texts)
  for _, part in ipairs({ origin, 'Greeting', 'Dev Example', user.id, 'global', 'Greeting work', set.id, 'in progress', 'revision 7' }) do
    assert(texts[1]:find(part, 1, true), 'the review does not show ' .. part)
  end
  assert(texts[2] == 'before' and texts[3] == 'after', 'wrong sides')
  t.eq(0, sent(t, s, 'edit.commit'))
  t.eq(0, #asked)
  enter()
  t.eq({ jobId = '4', reviewId = 'approval1' }, s:next('edit.commit'))
  t.match('acmedev', asked[1].prompt)
  t.match('^No', asked[1].items[1])
  t.note('verified')
  t.eq(1, #vim.api.nvim_list_tabpages())
  t.eq(0, sent(t, s, 'edit.commit') + sent(t, s, 'edit.cancel'))
end)

test('refuses unsaved edits', function(t)
  local _, s = edited(t)
  vim.fn.setline(1, 'unsaved')
  vim.cmd('NowSyncLocal push')
  t.note('[Ss]ave')
  t.eq(0, sent(t, s, 'edit.stage'))
  t.eq(true, vim.bo.modified)
end)

test('does not stage a file without changes', function(t)
  local _, s, _, record = edited(t)
  record.state = 'synced'
  vim.cmd('NowSyncLocal push')
  t.note('nothing to push')
  t.eq(0, sent(t, s, 'edit.stage'))
end)

test('does not stage where push is off', function(t)
  local fake, s = edited(t)
  fake.answers['push.status'] = function() return { origin = origin, enabled = false, defaultSet = false, guard = 'checked' } end
  vim.cmd('NowSyncLocal push')
  t.note('nowsync push enable ' .. vim.pesc(origin))
  t.eq({ origin = origin }, s:next('push.status'))
  t.eq(0, sent(t, s, 'edit.stage'))
end)

test('explains a refused stage', function(t)
  local fake, s = edited(t)
  fake.answers['edit.stage'] = function() return nil, 'queue_full' end
  vim.cmd('NowSyncLocal push')
  t.note('queue is full')
  t.eq(0, sent(t, s, 'edit.review'))
end)

test('declining the review cancels it', function(t)
  for _, answer in ipairs({ 'No', false }) do
    local _, s = edited(t)
    choose(answer)
    review(t)
    enter()
    t.eq({ jobId = '4' }, s:next('edit.cancel'))
    t.eq(1, #vim.api.nvim_list_tabpages())
    t.note('cancelled')
    t.eq(0, sent(t, s, 'edit.commit') + sent(t, s, 'edit.cancel'))
    vim.cmd('NowSyncLocal stop')
  end
end)

test('closing any part of the review cancels it once', function(t)
  local _, s = edited(t)
  local asked = choose('Yes')
  for window = 1, 3 do
    review(t)
    vim.api.nvim_win_close(vim.api.nvim_tabpage_list_wins(0)[window], true)
    t.wait('one tab', function() return #vim.api.nvim_list_tabpages() == 1 end)
    s:next('edit.cancel')
  end
  review(t)
  vim.cmd.tabclose()
  s:next('edit.cancel')
  t.eq(0, sent(t, s, 'edit.commit') + sent(t, s, 'edit.cancel'))
  t.eq(0, #asked)
end)

test('a yes after the review was closed does nothing', function(t)
  local _, s = edited(t)
  local answer
  vim.ui.select = function(items, _, done) answer = function() done(items[2], 2) end end
  review(t)
  enter()
  vim.cmd.tabclose()
  s:next('edit.cancel')
  answer()
  t.eq(0, sent(t, s, 'edit.commit') + sent(t, s, 'edit.cancel'))
end)

test('shows why a review is blocked and offers no push', function(t)
  local fake, s = edited(t)
  local asked = choose('Yes')
  fake.answers['edit.review'] = function()
    return vim.tbl_extend('force', reviewed({ production = true, preconditions = { 'production', 'set_closed' }, job = job({ state = 'held' }) }),
      { reviewId = vim.NIL, scope = vim.NIL })
  end
  review(t)
  t.match('production check blocked this push', shown()[1])
  t.match('not in progress', shown()[1])
  t.match('Scope +unknown', shown()[1])
  enter()
  vim.cmd.tabclose()
  t.eq(0, #asked)
  t.eq(0, sent(t, s, 'edit.commit') + sent(t, s, 'edit.cancel'))
end)

test('never offers a push to production', function(t)
  local fake, s = edited(t)
  local asked = choose('Yes')
  fake.answers['edit.review'] = function() return reviewed({ production = true }) end
  review(t)
  t.match('production check blocked this push', shown()[1])
  enter()
  t.eq(0, #asked)
  t.eq(0, sent(t, s, 'edit.commit'))
end)

test('offers a push to an instance that the user marked, and says so', function(t)
  local fake, s = edited(t)
  local asked = choose('Yes')
  fake.answers['edit.review'] = function() return reviewed({ production = true, notProductionSince = '2026-12-28' }) end
  review(t)
  t.match('NowSync treats this instance as production%. You marked it as not production on 2026%-12%-28%.', shown()[1])
  assert(not shown()[1]:find('blocked'), 'called it blocked')
  enter()
  s:next('edit.commit')
  t.eq(1, #asked)
end)

test('the review says when only the revision of the record has changed', function(t)
  local fake, s = edited(t)
  local moved = 'The record changed: revision 7, now 8. This field on the instance matches your base exactly.'
  for _, case in ipairs({
    { { fromRevision = '7' }, moved },
    { { fromRevision = '7', updatedBy = 'dev.example', updatedOn = '2026-01-02 03:04:05' }, moved .. ' Last change by dev.example on 2026-01-02 03:04:05 UTC.' },
    { { fromRevision = '7', updatedOn = '2026-01-02 03:04:05' }, moved .. ' Last change on 2026-01-02 03:04:05 UTC.' },
  }) do
    fake.answers['edit.review'] = function() return reviewed({ remoteRevision = '8', recordMoved = case[1] }) end
    review(t)
    assert(vim.list_contains(vim.split(shown()[1], '\n'), case[2]), 'the review does not say it in one line: ' .. shown()[1])
    choose('Yes')
    enter()
    s:next('edit.commit')
    t.note('verified')
  end
  fake.answers['edit.review'] = function() return reviewed() end
  review(t)
  assert(not shown()[1]:find('The record changed'), 'said it without a reason')
end)

test('takes nothing but a date for the mark, and shows other reasons beside it', function(t)
  local fake, s = edited(t)
  local asked = choose('Yes')
  for _, since in ipairs({ true, '', 'yes', '2026-12-28T01:30:00Z', '2026-12-28\nPress Enter', 20261228 }) do
    fake.answers['edit.review'] = function() return reviewed({ production = true, notProductionSince = since }) end
    review(t)
    t.match('production check blocked this push', shown()[1])
    assert(not shown()[1]:find('You marked'), 'believed ' .. tostring(since))
    enter()
    vim.cmd.tabclose()
    s:next('edit.cancel')
  end
  fake.answers['edit.review'] = function()
    return vim.tbl_extend('force', reviewed({ production = true, notProductionSince = '2026-12-28', preconditions = { 'set_closed' }, job = job({ state = 'held' }) }),
      { reviewId = vim.NIL })
  end
  review(t)
  t.match('You marked it', shown()[1])
  t.match('not in progress', shown()[1])
  assert(not shown()[1]:find('production check'), 'blocked by production')
  enter()
  t.eq(0, #asked)
  t.eq(0, sent(t, s, 'edit.commit'))
end)

test('names the command that marks an instance', function(t)
  t.match('nowsync push not%-production <origin>', require('nowsync_client.messages').explain({ outcome = 'production' }))
end)

test('cancels when the review fails', function(t)
  local fake, s = edited(t)
  fake.answers['edit.review'] = function() return nil, 'provider_unavailable' end
  vim.cmd('NowSyncLocal push')
  t.note('no browser is connected.*update set switch.*earlier push.*two minutes.*NowSync popup.*Nothing was pushed')
  t.eq({ jobId = '4' }, s:next('edit.cancel'))
  t.eq(1, #vim.api.nvim_list_tabpages())
end)

test('a connection lost during the review is repaired and the job cancelled', function(t)
  local fake, s = edited(t)
  require('nowsync_client.connection').delays = { 1 }
  fake.answers['edit.review'] = function() s:exit(0) end
  vim.cmd('NowSyncLocal push')
  t.note('Nothing was pushed')
  t.eq({ jobId = '4' }, fake.session(2):next('edit.cancel'))
  t.eq(1, #vim.api.nvim_list_tabpages())
end)

test('has an explanation for every outcome', function()
  local explain = require('nowsync_client.messages').explain
  local missing = {}
  for _, outcome in ipairs({ 'push_disabled', 'production', 'field_read_only', 'provider_read_only', 'identity_changed',
    'scope_unknown', 'wrong_scope', 'set_unknown', 'set_changed', 'set_closed', 'default_set', 'stale_base', 'no_change',
    'approval_expired', 'capture_unknown', 'delivery_unknown', 'unresolved_push', 'overlap_possible', 'update_rejected',
    'wrong_state', 'job_not_found', 'no_conflict', 'unsaved_edits', 'history_not_found', 'provider_outdated',
    'unsupported_field', 'operation_reused', 'default_set_unknown', 'set_scope_unknown', 'not_sent', 'queue_full', 'too_large', 'list_changed' }) do
    if explain({ outcome = outcome }) == explain({ outcome = 'new' }) then missing[#missing + 1] = outcome end
  end
  assert(#missing == 0, 'no explanation for ' .. table.concat(missing, ', '))
end)

test('says how to make room in a full queue', function(t)
  local text = require('nowsync_client.messages').explain({ outcome = 'queue_full' })
  t.match('NowSyncLocal queue', text)
  t.match('job export', text)
  t.match('job discard', text)
end)

--- Pushes with a yes and returns what the user is told in the end.
local function result(t, s)
  choose('Yes')
  review(t)
  t.notes = {}
  enter()
  s:next('edit.commit')
  t.wait('a result', function() return #t.notes > 0 end)
  t.eq(1, #t.notes)
  return t.notes[1]
end

-- A list, because the runner finds a test by its position.
for _, case in ipairs({
  { 'verified', { state = 'verified', value = 'matched', capture = 'proven', revision = '8' },
    { 'NowSync: verified', 'Greeting work', 'revision 8' }, { 'not proven' } },
  { 'saved', { state = 'saved', value = 'matched', capture = 'not_proven', problems = { 'capture_unknown' } },
    { 'saved on the instance, capture not proven', 'update set' } },
  { 'update stopped by the last check', { state = 'rejected', problems = { 'update_rejected' } },
    { 'rejected', 'was not sent', 'last check', 'nothing was sent' }, { 'refused', 'role', '403' } },
  { 'update without effect', { state = 'rejected', value = 'not_saved', capture = 'not_proven' },
    { 'rejected', 'still has the old text' } },
  { 'unconfirmed update without effect', { state = 'rejected', value = 'not_saved', capture = 'not_proven', problems = { 'delivery_unknown' } },
    { 'rejected', 'still has the old text', 'possible cause.*403.*snc_required_script_writer_permission' } },
  { 'record of another class', { state = 'rejected', problems = { 'not_sent', 'unsupported_field' } },
    { 'rejected', 'was not sent', 'class' } },
  { 'update that never left', { state = 'rejected', problems = { 'not_sent', 'tab_unavailable' } },
    { 'rejected', 'was not sent', 'still has the old text', 'no usable tab' }, { 'refused the update', 'unknown' } },
  { 'given up', { state = 'abandoned', value = 'unknown', capture = 'unknown', problems = { 'delivery_unknown' } },
    { 'abandoned', 'gave up', 'may be on the instance' }, { 'rejected', 'NowSyncLocal queue' } },
  { 'default set not known', { state = 'held', problems = { 'default_set_unknown' } },
    { 'held', 'was not sent', 'Default', 'Update the extension' } },
  { 'application of the set not known', { state = 'held', problems = { 'set_scope_unknown' } },
    { 'held', 'was not sent', 'cannot read which application the current update set belongs to', 'ush again' } },
  { 'held', { state = 'held', problems = { 'set_changed' } },
    { 'held', 'was not sent', 'another one than before' } },
  { 'conflict before the update', { state = 'conflict', problems = { 'stale_base' } },
    { 'conflict', 'was not sent', 'NowSyncLocal conflict' } },
  { 'conflict after the update', { state = 'conflict', value = 'mismatch', capture = 'unknown', problems = { 'overlap_possible' } },
    { 'conflict', 'was sent', 'other text', 'someone else' }, { 'not sent' } },
  { 'unknown', { state = 'unknown', value = 'unknown', capture = 'unknown', problems = { 'delivery_unknown' } },
    { 'unknown', 'may or may not', 'NowSyncLocal queue', '403.*snc_required_script_writer_permission' } },
  { 'unknown capture', { state = 'unknown', value = 'matched', capture = 'unknown', problems = { 'capture_unknown' } },
    { 'unknown', 'has the text', 'NowSyncLocal queue' }, { 'may or may not' } },
  { 'verified without proof', { state = 'verified', value = 'matched', capture = 'not_proven' },
    { 'unknown' } },
  { 'unexpected state', { state = 'dispatching' }, { 'unknown', 'still', 'NowSyncLocal queue' } },
}) do
  test('tells the exact result: ' .. case[1], function(t)
    local fake, s = edited(t)
    fake.answers['edit.commit'] = function() return job(case[2]) end
    local told = result(t, s)
    for _, part in ipairs(case[3]) do t.match(part, told) end
    for _, part in ipairs(case[4] or {}) do assert(not told:find(part), 'must not say ' .. part) end
    if case[1] ~= 'verified' then assert(not told:find('verified'), 'called it verified') end
  end)
end

test('a lost answer to a commit is unknown and never sent again', function(t)
  local fake, s = edited(t)
  require('nowsync_client.connection').delays = { 1 }
  fake.answers['edit.commit'] = function() s:exit(0) end
  local told = result(t, s)
  t.match('unknown', told)
  t.match('NowSyncLocal queue', told)
  local again = fake.session(2)
  again:next('editor.register')
  t.eq(0, sent(t, again, 'edit.commit') + sent(t, again, 'edit.cancel'))
end)

test('a failed service leaves the result unknown', function(t)
  local fake, s = edited(t)
  fake.answers['edit.commit'] = function() return nil, 'internal_error' end
  t.match('unknown', result(t, s))
  t.eq(0, sent(t, s, 'edit.cancel') + sent(t, s, 'edit.commit'))
end)

test('a refused commit was not sent', function(t)
  local fake, s = edited(t)
  fake.answers['edit.commit'] = function() return nil, 'approval_expired' end
  local told = result(t, s)
  t.match('too old', told)
  t.match('Nothing was pushed', told)
  s:next('edit.cancel')
  t.eq(0, sent(t, s, 'edit.commit'))
end)

test('does not keep a commit for a later connection', function(t)
  local fake, s = edited(t)
  local connection = require('nowsync_client.connection')
  connection.delays = { 600000 }
  choose('Yes')
  review(t)
  s:exit(0)
  t.wait('the loss', function() return connection.status.state == 'waiting' end)
  enter()
  t.note('Nothing was pushed')
  connection.start()
  local again = fake.session(2)
  again:next('editor.register')
  t.eq(0, sent(t, again, 'edit.commit'))
end)

test('shows the new state after a verified push', function(t)
  local fake, s, _, record = edited(t)
  local status = require('nowsync_client').statusline
  t.match('modified', status())
  local commit = fake.answers['edit.commit']
  fake.answers['edit.commit'] = function()
    record.state = 'synced'
    return commit()
  end
  result(t, s)
  t.wait('the state', function() return status():find('synced') end)
end)

test('leaving Neovim cancels the review', function(t)
  local fake = edited(t)
  local cancelled = 0
  fake.answers['edit.cancel'] = function()
    cancelled = cancelled + 1
    return job({ state = 'held' })
  end
  review(t)
  vim.api.nvim_exec_autocmds('VimLeavePre', {})
  t.eq(1, cancelled)
end)

test('a review that cannot be shown is cancelled', function(t)
  local _, s = edited(t)
  local block = vim.api.nvim_create_autocmd('TabNew', { callback = function() error('no room') end })
  vim.cmd('NowSyncLocal push')
  t.note('cannot show the review')
  s:next('edit.cancel')
  vim.api.nvim_del_autocmd(block)
  vim.cmd('silent! tabonly')
  review(t)
end)

test('saving never pushes', function(t)
  local _, s = edited(t)
  t.eq({ origin = origin }, s:next('editor.context')) -- the lookup on open, before any write
  vim.o.autowriteall = true
  for _, write in ipairs({ 'write', 'wall', 'update', 'doautocmd <nomodeline> FocusLost' }) do
    vim.fn.setline(1, write)
    vim.cmd('silent ' .. write)
  end
  s:next('workspace.resolve')
  for _, request in ipairs(s.requests) do
    assert(not request.method:find('^edit') and request.method ~= 'push.status', 'a write sent ' .. request.method)
  end
  t.eq(0, sent(t, s, 'edit.stage') + sent(t, s, 'push.status'))
end)

local function queue(t, jobs)
  local fake = require('fake')
  local s = fake.connect()
  fake.answers['job.list'] = function() return { jobs = jobs } end
  vim.cmd('NowSyncLocal queue')
  ui.tabs(t, 2)
  return fake, s
end

test('the queue shows every job with its instance, field and state', function(t)
  local _, s = queue(t, {
    job({ state = 'held', problems = { 'set_closed' } }),
    job({ jobId = '5', state = 'unknown', value = 'unknown', capture = 'unknown', problems = { 'delivery_unknown' } }),
    job({ jobId = '6', state = 'saved', value = 'matched', capture = 'not_proven', name = vim.NIL, user = vim.NIL, scope = vim.NIL, updateSet = vim.NIL }),
  })
  t.eq({}, s:next('job.list'))
  local text = shown()[1]
  for _, part in ipairs({ origin, 'Greeting', 'sys_script_include.script', 'held', 'not in progress', 'Dev Example', 'global',
    'Greeting work', 'unknown', 'not proven', '2026-01-02T03:04:05Z' }) do
    assert(text:find(part, 1, true), 'the queue does not show ' .. part)
  end
  assert(text:find('Job 6', 1, true) < text:find('Job 4', 1, true), 'the newest job is not first')
  t.eq({ 'nofile', false }, { vim.bo.buftype, vim.bo.modifiable })
end)

test('an empty queue says so', function(t)
  local fake = require('fake')
  fake.connect()
  fake.answers['job.list'] = function() return { jobs = {} } end
  vim.cmd('NowSyncLocal queue')
  t.note('queue is empty')
  t.eq(1, #vim.api.nvim_list_tabpages())
end)

test('the queue checks an unknown job once and shows the result', function(t)
  local jobs = { job(), job({ jobId = '5', state = 'unknown', problems = { 'delivery_unknown' } }) }
  local _, s = queue(t, jobs)
  vim.fn.search('^Job 5')
  vim.cmd('normal! j')
  enter()
  enter()
  t.eq({ jobId = '5' }, s:next('job.reconcile'))
  t.eq(0, sent(t, s, 'job.reconcile'))
  jobs[2] = job({ jobId = '5', state = 'saved', value = 'matched', capture = 'not_proven' })
  s:send({ id = s.last['job.reconcile'], result = jobs[2] })
  t.note('capture not proven')
  t.wait('the new state', function() return shown()[1]:find('Job 5: saved', 1, true) end)
  t.eq(2, #vim.api.nvim_list_tabpages())
end)

test('the queue checks nothing but unknown jobs', function(t)
  local _, s = queue(t, { job({ state = 'held' }) })
  enter()
  t.note('[Oo]nly.*unknown')
  t.eq(0, sent(t, s, 'job.reconcile'))
end)

test('a failed check keeps the job unknown and can be repeated', function(t)
  local fake, s = queue(t, { job({ state = 'unknown' }) })
  fake.answers['job.reconcile'] = function() return nil, 'provider_unavailable' end
  enter()
  s:next('job.reconcile')
  t.note('no browser is connected')
  enter()
  s:next('job.reconcile')
end)

test('allows one push at a time', function(t)
  local _, s, path = edited(t)
  choose('No')
  review(t)
  s:next('edit.stage')
  vim.cmd('tab split ' .. vim.fn.fnameescape(path))
  vim.cmd('NowSyncLocal push')
  t.note('another push')
  t.eq(0, sent(t, s, 'edit.stage'))
  vim.cmd.tabclose()
  vim.cmd('tablast | tabclose')
  s:next('edit.cancel')
  review(t)
end)
