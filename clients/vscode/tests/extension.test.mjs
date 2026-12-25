import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch, openRequest, origin, other, until } from './fake.mjs';

const refreshed = (state, more = {}) => ({ handle: '1', path: greeting, revision: '8', remoteRevision: '8', state, remoteChanged: true, ...more });

test('an open request shows the file and names the instance', async t => {
  const w = await launch(t);
  const reply = await w.service.ask('editor.open', openRequest());
  assert.deepEqual(reply.result, { opened: true });
  assert.equal(w.api.window.activeTextEditor.document.uri.path, greeting);
  assert.equal(w.bar.text, 'NowSync: ' + origin);
});

test('a refresh reloads the file when it is still active', async t => {
  const w = await launch(t, { answers: { 'field.refresh': () => { w.files[greeting] = 'new text'; return refreshed('updated'); } } });
  const { document } = await w.open(greeting);
  await w.run('nowsync.refresh');
  assert.equal(document.text, 'new text');
});

test('a refresh leaves the file alone that became active meanwhile', async t => {
  let finish;
  const w = await launch(t, { answers: { 'field.refresh': () => new Promise(resolve => { finish = resolve; }) } });
  await w.open(greeting);
  const running = w.run('nowsync.refresh');
  await until(() => finish);
  const { document } = await w.open(other);
  w.type(other, 'typed meanwhile');
  finish(refreshed('updated'));
  await running;
  assert.equal(document.text, 'typed meanwhile');
  assert.ok(!w.ran.includes('workbench.action.files.revert'));
});

test('an edit typed during a refresh is kept', async t => {
  let finish;
  const w = await launch(t, { answers: { 'field.refresh': () => new Promise(resolve => { finish = resolve; }) } });
  const { document } = await w.open(greeting);
  const running = w.run('nowsync.refresh');
  await until(() => finish);
  w.type(greeting, 'typed meanwhile');
  finish(refreshed('updated'));
  await running;
  assert.equal(document.text, 'typed meanwhile');
});

test('the service is told about unsaved text', async t => {
  const w = await launch(t);
  await w.open(greeting);
  assert.deepEqual((await w.service.ask('editor.state', { path: greeting })).result, { open: true, unsaved: false });
  w.type(greeting, 'typed');
  assert.deepEqual((await w.service.ask('editor.state', { path: greeting })).result, { open: true, unsaved: true });
});

test('reconnect replaces the process and registers again', async t => {
  const w = await launch(t);
  const first = w.service;
  await w.run('nowsync.reconnect');
  assert.equal(w.services.length, 2);
  assert.equal(first.killed, true);
  assert.equal(w.service.calls('editor.register').length, 1);
  assert.equal(w.contexts['nowsync.connected'], true);
  // The old process may end later. That must not touch the new connection.
  first.exit();
  assert.equal(w.contexts['nowsync.connected'], true);
});

test('a reconnect during the greeting reports no error', async t => {
  const w = await launch(t, { connect: false });
  await w.run('nowsync.reconnect');
  await until(() => w.contexts['nowsync.connected'] === true);
  assert.deepEqual(w.messages, []);
});

test('a lost process is shown as not connected', async t => {
  const w = await launch(t);
  w.service.exit();
  assert.equal(w.contexts['nowsync.connected'], false);
  assert.equal(w.bar.text, 'NowSync: not connected');
});

test('a program that cannot start is named once', async t => {
  const w = await launch(t, { connect: false, setting: { globalValue: '/opt/nowsync' }, answers: { 'session.hello': () => new Promise(() => {}) } });
  w.service.emit('error', new Error('spawn ENOENT'));
  // A process that never ran also breaks its input.
  w.service.stdin.emit('error', new Error('EPIPE'));
  await until(() => w.messages.length);
  await new Promise(setImmediate);
  assert.deepEqual(w.said(), ['NowSync cannot start /opt/nowsync.']);
});

test('an untrusted workspace starts nothing', async t => {
  const w = await launch(t, { trusted: false });
  assert.equal(w.spawned.length, 0);
  assert.equal(w.commands.size, 0);
});

test('a workspace cannot choose the program that is started', async t => {
  const w = await launch(t, { setting: { workspaceValue: '/tmp/evil' } });
  assert.deepEqual(w.spawned.map(item => [item.program, item.args, item.options.shell]), [['nowsync', ['connect'], false]]);
  assert.match(w.said('warning')[0], /ignored a workspace setting/);
});

test('a read-only revision with the same path cannot hide a dirty file from the service', async t => {
  const w = await launch(t);
  const { Uri } = w.api;
  w.documents.push({ uri: Uri.from({ scheme: 'git', path: greeting }), isDirty: false });
  const { document } = await w.open(greeting);
  document.isDirty = true;
  const reply = await w.service.ask('editor.state', { path: greeting });
  assert.deepEqual(reply.result, { open: true, unsaved: true });
});
