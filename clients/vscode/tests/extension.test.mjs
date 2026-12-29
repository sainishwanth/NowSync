import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greeting, installed, launch, openRequest, origin, other, refuse, until } from './fake.mjs';

const refreshed = (state, more = {}) => ({ handle: '1', path: greeting, revision: '8', remoteRevision: '8', state, remoteChanged: true, ...more });

test('an open request shows the file and names the instance', async t => {
  const w = await launch(t);
  const reply = await w.service.ask('editor.open', openRequest());
  assert.deepEqual(reply.result, { opened: true });
  assert.equal(w.api.window.activeTextEditor.document.uri.path, greeting);
  assert.equal(w.bar.text, 'NowSync: acmedev · context unavailable');
});

test('Save As leaves the copy untracked and resolves Push only against the copy', async t => {
  const w = await launch(t, { answers: { 'workspace.resolve': () => refuse('not_in_workspace') } });
  await w.service.ask('editor.open', openRequest());
  await w.open(other);
  w.type(other, 'copy');
  w.save(other);
  assert.equal(w.bar.text, 'NowSync: connected');
  await w.run('nowsync.push');
  assert.deepEqual(w.service.calls('workspace.resolve'), [{ path: greeting }, { path: other }, { path: other }]);
  assert.equal(w.service.calls('edit.stage').length, 0);
  assert.match(w.said('error')[0], /does not belong/);
  await w.open(greeting);
  assert.equal(w.bar.text, 'NowSync: acmedev · context unavailable');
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

// A real folder with one file, and the same file behind a linked folder and a linked file.
function linked(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ns-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const at = { real: join(base, 'ws', 'A.js'), folder: join(base, 'link', 'A.js'), file: join(base, 'short.js'), loop: join(base, 'loop.js') };
  mkdirSync(join(base, 'ws'));
  writeFileSync(at.real, 'text');
  try {
    symlinkSync(join(base, 'ws'), join(base, 'link'), 'junction');
    symlinkSync(at.real, at.file);
    symlinkSync(at.loop, at.loop);
  } catch (error) {
    if (process.platform !== 'win32') throw error;
    t.skip('links need a permission here');
    return undefined;
  }
  return at;
}
const stateOf = async (w, path) => (await w.service.ask('editor.state', { path })).result;

test('unsaved text behind a link is reported', async t => {
  const at = linked(t);
  if (!at) return;
  for (const path of [at.folder, at.file]) {
    const w = await launch(t, { files: { [path]: 'text' } });
    await w.open(path);
    assert.deepEqual(await stateOf(w, at.real), { open: true, unsaved: false });
    w.type(path, 'typed');
    assert.deepEqual(await stateOf(w, at.real), { open: true, unsaved: true });
  }
});

test('a clean copy of an open file does not hide the unsaved one', async t => {
  const at = linked(t);
  if (!at) return;
  const w = await launch(t, { files: { [at.real]: 'text', [at.folder]: 'text' } });
  await w.open(at.real);
  await w.open(at.folder);
  w.type(at.folder, 'typed');
  assert.deepEqual(await stateOf(w, at.real), { open: true, unsaved: true });
  await w.open(at.real);
  await w.service.ask('editor.open', openRequest(at.real));
  assert.equal(w.api.window.activeTextEditor.document.text, 'typed');
});

test('unsaved text whose path cannot be read counts for the file that is asked about', async t => {
  const at = linked(t);
  if (!at) return;
  const w = await launch(t, { files: { [at.loop]: 'text' } });
  await w.open(at.loop);
  assert.deepEqual(await stateOf(w, at.real), { open: false, unsaved: false });
  w.type(at.loop, 'typed');
  assert.deepEqual(await stateOf(w, at.real), { open: true, unsaved: true });
});

test('an open request reuses the document behind a link and tracks it', async t => {
  const at = linked(t);
  if (!at) return;
  const w = await launch(t, { files: { [at.real]: 'text', [at.folder]: 'text' } });
  await w.open(at.folder);
  w.type(at.folder, 'typed');
  await w.service.ask('editor.open', openRequest(at.real));
  assert.equal(w.documents.length, 1);
  assert.equal(w.bar.text, 'NowSync: acmedev · context unavailable (differs)');
});

test('a refresh does not revert the same file opened under another path', async t => {
  const at = linked(t);
  if (!at) return;
  let finish;
  const w = await launch(t, { files: { [at.real]: 'text', [at.folder]: 'text' }, answers: { 'field.refresh': () => new Promise(resolve => { finish = resolve; }) } });
  await w.open(at.folder);
  const running = w.run('nowsync.refresh');
  await until(() => finish);
  await w.open(at.real);
  finish(refreshed('updated'));
  await running;
  assert.ok(!w.ran.includes('workbench.action.files.revert'));
});

test('two windows report independent dirty state and reopening keeps the edit', async t => {
  const first = await launch(t);
  const second = await launch(t);
  const request = () => first.service.ask('editor.open', openRequest());
  await request();
  assert.equal(first.tabs.length, 1);
  assert.equal(second.tabs.length, 0);
  await second.open(greeting);
  first.type(greeting, 'unsaved');
  for (const w of [second, first]) {
    const reply = await w.service.ask('editor.state', { path: greeting });
    assert.deepEqual(reply.result, { open: true, unsaved: w === first });
  }
  await request();
  const doc = first.api.window.activeTextEditor.document;
  assert.ok(doc.isDirty && doc.getText() === 'unsaved');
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
  const { checkInactive } = await import('./editor/untrusted.js');
  await checkInactive(w.api, () => w.spawned.length);
  assert.equal(w.commands.size, 0);
});

test('a workspace cannot choose the program that is started', async t => {
  const w = await launch(t, { setting: { workspaceValue: '/tmp/evil', workspaceFolderValue: '/tmp/evil' } });
  assert.deepEqual(w.spawned.map(item => [item.program, item.args, item.options.shell]), [[installed, ['connect'], false]]);
  assert.match(w.said('warning')[0], /ignored a workspace setting/);
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.contributes.configuration.properties['nowsync.binary'].scope, 'machine');
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
});

test('a program that is not in PATH starts nothing and names the setting', async t => {
  const w = await launch(t, { connect: false, path: '' });
  await until(() => w.messages.length);
  assert.deepEqual(w.spawned, []);
  assert.match(w.said('error')[0], /nowsync was not found in PATH.*full path/);
  assert.deepEqual(w.messages[0].buttons, ['Open settings']);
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
const resolvedFile = (path, more = {}) => {
  const { openId, localChanges, production, ...record } = openRequest(path);
  return { ...record, state: 'modified', ...more };
};

test('record links and status follow a file opened from disk', async t => {
  const w = await launch(t, { answers: { 'workspace.resolve': ({ path }) => resolvedFile(path) } });
  await w.open(other);
  await until(() => w.bar.text.includes('differs'));
  const url = `${origin}/sys_script_include.do?sys_id=${openRequest().recordId}`;
  await w.run('nowsync.copyLink');
  assert.equal(w.clipboard, url);
  await w.run('nowsync.copySysId');
  assert.equal(w.clipboard, openRequest().recordId);
  await w.run('nowsync.openBrowser');
  assert.equal(w.external, url);
});

test('a record address that is not a ServiceNow one is never opened or copied', async t => {
  let bad;
  const w = await launch(t, { answers: { 'workspace.resolve': ({ path }) => resolvedFile(path, bad) } });
  await w.open(other);
  for (bad of [{ origin: 'http://acmedev.service-now.com' }, { origin: 'https://acmedev.service-now.com.example.com' },
    { table: 'a/../b' }, { recordId: '1'.repeat(31) + '&' }]) {
    for (const command of ['openBrowser', 'copyLink', 'copySysId']) await w.run('nowsync.' + command);
    assert.deepEqual(w.said('error').splice(-3), Array(3).fill('Invalid record address.'));
  }
  assert.equal(w.external, undefined);
  assert.equal(w.clipboard, undefined);
  w.service.invalid = undefined; // the bad answers were meant to break the contract
});
