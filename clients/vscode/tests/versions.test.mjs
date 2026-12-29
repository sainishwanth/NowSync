import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, job, launch, openRequest, origin, recordId, refuse, scope, until, updateSet, user } from './fake.mjs';

const diff = (more = {}) => ({ handle: '1', path: greeting, base: 'base text', local: 'local text', remote: 'remote text', revision: '7', remoteRevision: '8', ...more });
const resolved = { handle: '1', path: greeting, origin, table: 'sys_script_include', recordId, field: 'script', name: 'Greeting', revision: '7', state: 'modified' };
const kept = state => ({ handle: '1', path: greeting, revision: '8', state });
const choose = text => items => items.find(item => item.label.includes(text));

async function start(t, answers, picks = []) {
  const w = await launch(t, { answers });
  w.picks.push(...picks);
  await w.open(greeting);
  return w;
}

test('a conflict shows all three texts and then keeps the local one', async t => {
  const w = await start(t, { 'field.diff': diff(), 'conflict.resolve': kept('modified'), 'workspace.resolve': resolved }, [choose('Keep my text')]);
  await w.run('nowsync.conflict');
  assert.deepEqual(w.diffs.map(d => [d.left, d.right]), [['base text', 'local text'], ['base text', 'remote text'], ['local text', 'remote text']]);
  assert.deepEqual(w.service.calls('conflict.resolve'), [{ path: greeting, keep: 'local', remoteRevision: '8' }]);
  assert.equal(w.files[greeting], 'local text');
  assert.match(w.said('info')[0], /Kept your text.*not been pushed/);
});

test('keeping the instance text reloads the file', async t => {
  const w = await start(t, {
    'field.diff': diff(), 'workspace.resolve': { ...resolved, state: 'synced' },
    'conflict.resolve': () => { w.files[greeting] = 'remote text'; return kept('synced'); },
  }, [choose('Keep the instance text')]);
  await w.run('nowsync.conflict');
  assert.equal(w.service.calls('conflict.resolve')[0].keep, 'remote');
  assert.equal(w.api.window.activeTextEditor.document.uri.path, greeting);
  assert.equal(w.api.window.activeTextEditor.document.text, 'remote text');
  assert.match(w.said('info')[0], /history/);
});

for (const [name, pick] of [['dismissing', () => undefined], ['deciding later on', items => items[0]]]) {
  test(name + ' a conflict changes nothing', async t => {
    const w = await start(t, { 'field.diff': diff() }, [pick]);
    await w.run('nowsync.conflict');
    assert.equal(w.service.calls('conflict.resolve').length, 0);
    assert.match(w.said('info')[0], /Nothing was changed/);
  });
}

test('a conflict is not resolved over unsaved text', async t => {
  const w = await start(t, { 'field.diff': diff() }, [items => { w.type(greeting, 'typed'); return choose('Keep the instance text')(items); }]);
  await w.run('nowsync.conflict');
  assert.equal(w.service.calls('conflict.resolve').length, 0);
  // Also when it was unsaved from the start.
  await w.open(greeting);
  await w.run('nowsync.conflict');
  assert.equal(w.service.calls('field.diff').length, 1);
  assert.equal(w.said('warning').length, 2);
});

test('without a change on the instance there is nothing to resolve', async t => {
  const w = await start(t, { 'field.diff': diff({ remote: 'base text', remoteRevision: '7' }) });
  await w.run('nowsync.conflict');
  assert.deepEqual(w.diffs, []);
  assert.match(w.said('info')[0], /still has the text.*no conflict.*gave up.*--keep local/);
});

test('a conflict that moved on is explained', async t => {
  const w = await start(t, { 'field.diff': diff(), 'conflict.resolve': () => refuse('stale_base') }, [choose('Keep my text')]);
  await w.run('nowsync.conflict');
  assert.match(w.said('error')[0], /changed on the instance/);
});

test('a refresh that found both sides changed offers to resolve it', async t => {
  const w = await start(t, {
    'field.refresh': { handle: '1', path: greeting, revision: '7', remoteRevision: '8', state: 'local_changes', cause: 'disk', remoteChanged: true }, 'field.diff': diff(),
  }, [() => undefined]);
  w.buttons['Resolve conflict'] = true;
  await w.run('nowsync.refresh');
  assert.match(w.said('warning')[0], /kept your text/i);
  await until(() => w.diffs.length === 3);
});

test('a push that met a newer version offers to resolve it', async t => {
  const review = { job: job({ state: 'conflict', problems: ['stale_base'] }), guard: 'checked', base: 'a', local: 'b', remote: 'c', remoteRevision: '8', preconditions: ['stale_base'], production: false, user, scope, updateSet };
  const w = await start(t, {
    'workspace.resolve': resolved, 'push.status': { origin, enabled: true, defaultSet: false, guard: 'checked' },
    'edit.stage': job(), 'edit.review': review, 'field.diff': diff(),
  }, [() => undefined]);
  // An ignored notification must not block the next push.
  w.buttons['Resolve conflict'] = 'ignored';
  void w.run('nowsync.push');
  await until(() => w.messages.length === 1);
  await new Promise(setImmediate);
  w.buttons['Resolve conflict'] = true;
  await w.run('nowsync.push');
  assert.equal(w.service.calls('edit.stage').length, 2);
  await until(() => w.diffs.length === 3);
});

test('a saved version is picked and shown read-only', async t => {
  const entries = [{ id: '3', source: 'replaced', revision: '6', savedAt: '2026-01-02T03:04:05Z' }, { id: '4', source: 'local', revision: '7', savedAt: '2026-01-03T03:04:05Z' }];
  let offered;
  const w = await start(t, { 'history.list': { entries }, 'history.read': { text: 'older text' } }, [items => { offered = items; return items[1]; }]);
  await w.run('nowsync.history');
  assert.equal(offered.length, 2);
  assert.match(offered[0].label, /2026-01-02/);
  assert.match(offered[0].description, /revision 6/);
  assert.deepEqual(w.service.calls('history.read'), [{ path: greeting, id: '4' }]);
  const { document } = w.api.window.activeTextEditor;
  assert.equal(document.text, 'older text');
  assert.equal(document.uri.scheme, 'nowsync');
  assert.equal(w.files[greeting], 'local text');
});

test('a file without saved versions says so', async t => {
  const w = await start(t, { 'history.list': { entries: [] } });
  await w.run('nowsync.history');
  assert.match(w.said('info')[0], /no saved versions/);
});

test('the report lists the records of the current update set', async t => {
  const report = { origin, user, updateSet, hidden: 2, unnamed: 1, records: [{ table: 'sys_script_include', recordId, name: 'Greeting' }, { table: 'sys_script', recordId }] };
  const w = await start(t, { 'workspace.resolve': resolved, 'report.updates': report });
  await w.run('nowsync.report');
  assert.deepEqual(w.service.calls('report.updates'), [{ origin }]);
  const { document } = w.api.window.activeTextEditor;
  assert.equal(document.uri.scheme, 'nowsync');
  for (const part of [origin, 'Dev Example', 'Greeting work', 'in progress', 'sys_script_include', recordId, 'Greeting', '2 more', '1 more']) assert.ok(document.text.includes(part), part);
});

test('a refused report speaks of update sets, not of a field', async t => {
  const w = await start(t, { 'workspace.resolve': resolved, 'report.updates': () => refuse('field_unavailable') });
  await w.run('nowsync.report');
  assert.match(w.said('error')[0], /Your account may not read update sets on this instance\. This usually needs an administrator role/);
});

test('the report needs a file that names the instance', async t => {
  const w = await launch(t, { answers: { 'workspace.resolve': () => refuse('not_in_workspace') } });
  await w.open(greeting);
  await w.run('nowsync.report');
  assert.match(w.said('error')[0], /does not belong/);
});

test('an older service is named as the reason', async t => {
  const w = await launch(t, { answers: { 'session.hello': params => ({ major: 1, minor: 1, disabled: [], enabled: params.wanted.filter(item => item.name !== 'history.list') }) } });
  await w.open(greeting);
  await w.service.ask('editor.open', openRequest());
  await w.run('nowsync.history');
  assert.equal(w.service.calls('history.list').length, 0);
  assert.match(w.said('error')[0], /does not support/);
});
