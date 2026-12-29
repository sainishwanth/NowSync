import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch, origin, recordId, refuse } from './fake.mjs';

for (const [error, message] of [['account_ambiguous', /disconnect the instance/i], ['identity_changed', /signed-in user changed/i], ['search_replaced', /another search was started/i]]) {
  test('find explains ' + error + ' without referring to an open file', async t => {
    const w = await launch(t, { answers: { ...answers, 'script.find': () => refuse(error) } });
    w.api.window.showInputBox = async () => 'Greeting';
    await w.run('nowsync.find');
    assert.match(w.said().join(' '), message);
  });
}

test('find reports a lost connection while searching', async t => {
  const w = await launch(t, { answers: { ...answers, 'script.find': (_, process) => { process.exit(); return new Promise(() => {}); } } });
  w.api.window.showInputBox = async () => 'Greeting';
  await w.run('nowsync.find');
  assert.match(w.said().join(' '), /connection|disconnected/i);
});

test('all fields names unreadable fields and opens the next one', async t => {
  const w = await launch(t, { answers: { ...answers, 'field.open': ({field}) => field === 'script' ? refuse('field_unavailable') : answers['field.open'] } });
  w.api.window.showInputBox = async () => 'Greeting';
  w.picks.push(items => items[0], items => items.at(-1));
  await w.run('nowsync.find');
  assert.deepEqual(w.service.calls('field.open').map(p => p.field), ['script', 'link']);
  assert.match(w.said().join(' '), /could not open: script/i);
});

test('a long list of refused tables stays short', async t => {
  const w = await launch(t, { answers: { ...answers, 'script.find': { ...page, matches: [], denied: ['a', 'b', 'c', 'd', 'e'], more: ['f', 'g', 'h'] } } });
  w.api.window.showInputBox = async () => 'Greeting';
  await w.run('nowsync.find');
  assert.match(w.said().join(' '), /Your account cannot read: a, b and 3 more\. More matches exist, use a longer text: f, g, h$/);
});

test('find distinguishes hidden and unfinished tables from a complete empty answer', async t => {
  const empty = { origin, searched: ['sp_widget'], matches: [], denied: [], missing: [], more: [], unsearched: [], hidden: [] };
  const w = await launch(t, { answers: { ...answers, 'script.find': () => empty } });
  w.api.window.showInputBox = async () => 'Greeting';
  await w.run('nowsync.find');
  assert.match(w.said().join(' '), /None that your account can see/);
  empty.hidden.push('sp_widget'); empty.unsearched.push('sys_script');
  await w.run('nowsync.find');
  assert.match(w.said().join(' '), /hidden from your account: sp_widget.*Not searched: sys_script/);
});

const row = { table: 'sp_widget', kind: 'Widget', recordId, name: 'Greeting\n$(zap)', scope: 'global\u202e',
  fields: [{ field: 'script', writable: true }, { field: 'link', writable: false }] };
const page = { origin, searched: ['sp_widget'], hidden: [], unsearched: [], matches: [row], denied: ['sys_script'], missing: [], more: ['sp_widget'] };
const answers = {
  'script.origins': { origins: [origin] }, 'script.find': page,
  'field.open': { handle: '1', path: greeting, revision: '9', remoteRevision: '9', state: 'local_changes', remoteChanged: false, route: 'none', choices: [], production: false },
  'workspace.resolve': { handle: '1', path: greeting, origin, table: row.table, recordId, field: 'script', name: 'Greeting', revision: '9', state: 'modified' },
};

test('find uses the active instance, shows safe labels and keeps unsaved text when opening all fields', async t => {
  const w = await launch(t, { answers: { ...answers, 'script.origins': { origins: ['https://acmeuat.service-now.com', origin] } } });
  await w.open(greeting);
  w.type(greeting, 'mine');
  w.api.window.showInputBox = async opts => { assert.match(opts.title, /acmedev/); return 'Greet'; };
  w.picks.push(items => {
    assert.doesNotMatch(items[0].label, /\n|\$\(/);
    assert.match(items[0].description, /Widget.*global<U\+202E>/);
    return items[0];
  }, items => items.find(item => item.label === 'All fields'));
  await w.run('nowsync.find');
  assert.deepEqual(w.service.calls('script.find'), [{ origin, text: 'Greet' }]);
  assert.match(w.said().join(' '), /sys_script.*sp_widget/);
  assert.deepEqual(w.service.calls('field.open'), ['script', 'link'].map(field => ({ origin, table: row.table, recordId, field, preferredEditor: 'none' })));
  assert.equal(w.api.window.activeTextEditor.document.text, 'mine');
});

test('a disconnected active instance needs Connect, not a prompt for another instance', async t => {
  const w = await launch(t, { answers: { ...answers, 'script.origins': { origins: ['https://acmeuat.service-now.com'] } } });
  await w.open(greeting);
  let asked = false;
  w.api.window.showInputBox = async () => { asked = true; };
  await w.run('nowsync.find');
  assert.equal(asked, false);
  assert.match(w.said().join(' '), /acmedev.*Connect/);
});

test('cancelled second search supersedes a late first reply', async t => {
  const started = Promise.withResolvers(), late = Promise.withResolvers();
  const w = await launch(t, { answers: { ...answers, 'script.find': () => { started.resolve(); return late.promise; } } });
  w.api.window.showInputBox = async () => 'Greeting';
  const first = w.run('nowsync.find');
  await started.promise;
  w.api.window.showInputBox = async () => undefined;
  await w.run('nowsync.find');
  late.resolve(page);
  await first;
  assert.equal(w.service.calls('script.find').length, 1);
  assert.deepEqual(w.said(), []);
});

test('old service keeps the connection and explains how to enable find', async t => {
  const w = await launch(t, { answers: {
    'session.hello': params => ({ major: 1, minor: 1, disabled: [], enabled: params.wanted.filter(item => !item.name.startsWith('script.')) }),
  } });
  await w.run('nowsync.find');
  assert.match(w.said('error')[0], /nowsync stop/);
  assert.equal(w.contexts['nowsync.connected'], true);
  assert.deepEqual(w.service.calls('script.find'), []);
});

test('a partial empty search names the tables rather than claiming no matches', async t => {
  const w = await launch(t, { answers: { ...answers, 'script.find': { ...page, matches: [] } } });
  w.api.window.showInputBox = async () => 'Greeting';
  await w.run('nowsync.find');
  assert.match(w.said().join(' '), /sys_script.*sp_widget/);
  assert.doesNotMatch(w.said().join(' '), /no match/i);
});
