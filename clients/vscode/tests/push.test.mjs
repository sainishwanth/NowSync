import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, job, launch, openRequest, origin, other, recordId, refuse, scope, until, updateSet, user } from './fake.mjs';

const resolved = (more = {}) => ({ handle: '1', path: greeting, origin, table: 'sys_script_include', recordId, field: 'script', name: 'Greeting', revision: '7', state: 'modified', ...more });
const review = (more = {}) => ({
  job: job({ state: 'awaiting_approval' }), guard: 'checked', base: 'old', local: 'local text', remote: 'old', remoteRevision: '7', preconditions: [],
  production: false, user, scope, updateSet, reviewId: 'r1', expiresAt: '2026-01-02T03:09:05Z', ...more,
});
const verified = job({ state: 'verified', value: 'matched', capture: 'proven', revision: '8' });
const service = (more = {}) => ({
  'workspace.resolve': resolved(),
  'push.status': { origin, enabled: true, defaultSet: false, guard: 'checked' },
  'edit.stage': job(),
  'edit.review': review(),
  'edit.commit': verified,
  'edit.cancel': job({ state: 'held' }),
  ...more,
});
const confirm = items => items.find(item => item.label.startsWith('Push to '));
const dismiss = () => undefined;
const edits = w => w.services.flatMap(s => s.sent).map(m => m.method).filter(m => m.startsWith('edit.'));

async function start(t, answers = {}, picks = [confirm]) {
  const w = await launch(t, { answers: service(answers) });
  w.picks.push(...picks);
  await w.open(greeting);
  return w;
}

test('a confirmed push stages the saved file, shows the review and commits that review once', async t => {
  let offered;
  const w = await start(t, {}, [items => { offered = items.map(item => item.label); return confirm(items); }]);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.commit']);
  const [stage] = w.service.calls('edit.stage');
  assert.deepEqual({ ...stage, operationId: '' }, { path: greeting, intent: 'explicit', operationId: '' });
  assert.deepEqual(w.service.calls('edit.commit'), [{ jobId: '5', reviewId: 'r1' }]);
  assert.deepEqual(w.diffs.map(d => [d.left, d.right]), [['old', 'local text']]);
  const text = offered.join('\n');
  for (const part of [origin, 'Dev Example', 'Global', 'Greeting work', 'in progress', 'Revision: 7', 'Greeting']) assert.ok(text.includes(part), part);
  // Enter without reading must not push.
  assert.ok(!offered[0].startsWith('Push to '));
  assert.equal(w.messages.at(-1).kind, 'info');
  assert.match(w.messages.at(-1).text, /^Verified/);
});

test('the review names changed line endings beside its question', async t => {
  let offered;
  const w = await start(t, { 'edit.review': review({ remote: 'a\r\nb\r\n', local: 'a\nb' }) }, [items => { offered = items.map(item => item.label); }]);
  await w.run('nowsync.push');
  const button = offered.findIndex(label => label.startsWith('Push to '));
  assert.deepEqual(offered.slice(button - 3, button),
    ['Line endings: instance CRLF, saved LF', 'Final newline: instance yes, saved no [noeol]', 'Whitespace-only change']);
});

test('a dismissed review is cancelled and nothing is committed', async t => {
  const w = await start(t, {}, [dismiss]);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.deepEqual(w.service.calls('edit.cancel'), [{ jobId: '5' }]);
  assert.match(w.messages.at(-1).text, /cancelled.*Nothing was sent/);
});

test('choosing a detail of the review asks again', async t => {
  const w = await start(t, {}, [items => items[0], dismiss]);
  await w.run('nowsync.push');
  assert.equal(w.picks.length, 0);
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
});

test('a file with unsaved text is refused before anything is staged', async t => {
  const w = await start(t);
  w.type(greeting, 'typed');
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
  assert.match(w.said('warning')[0], /Save the file/);
});

test('text typed while the push is prepared is refused too', async t => {
  const w = await start(t, { 'push.status': () => { w.type(greeting, 'typed'); return { origin, enabled: true, defaultSet: false, guard: 'checked' }; } });
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
});

test('a production file is refused before anything is staged', async t => {
  const w = await start(t);
  await w.service.ask('editor.open', openRequest(greeting, { production: true }));
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
  assert.match(w.said('warning')[0], /production.*read-only/);
});

test('a review that says production is never offered for confirmation', async t => {
  const w = await start(t, { 'edit.review': review({ production: true }) }, []);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.match(w.said('warning').at(-1), /production/);
});

test('an instance with push turned off names the command that turns it on', async t => {
  const w = await start(t, { 'push.status': { origin, enabled: false, defaultSet: false, guard: 'checked' } });
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
  assert.ok(w.said('warning')[0].includes('nowsync push enable ' + origin));
});

test('an unedited file has nothing to push', async t => {
  const w = await start(t, { 'workspace.resolve': resolved({ state: 'synced' }) });
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
  assert.match(w.said()[0], /no changes/);
});

test('a refused review is not offered for confirmation', async t => {
  const held = review({ job: job({ state: 'held', problems: ['set_closed'] }), preconditions: ['set_closed'] });
  delete held.reviewId;
  const w = await start(t, { 'edit.review': held }, []);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review']);
  assert.match(w.said('warning')[0], /Nothing was sent.*update set.*not in progress/);
});

test('a review that fails is cancelled', async t => {
  const w = await start(t, { 'edit.review': () => refuse('provider_unavailable') }, []);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.match(w.said('error')[0], /no browser is connected.*update set switch.*earlier push.*two minutes.*NowSync popup/i);
});

test('a lost commit reply is reported as unknown and never sent again', async t => {
  const w = await start(t, { 'edit.commit': (_params, process) => { process.exit(); return new Promise(() => {}); } });
  await w.run('nowsync.push');
  assert.equal(w.service.calls('edit.commit').length, 1);
  const text = w.said('warning').at(-1);
  assert.match(text, /^Unknown/);
  assert.match(text, /job 5/);
  await w.run('nowsync.reconnect');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.commit']);
});

test('a commit that the service refused is reported as not sent', async t => {
  const w = await start(t, { 'edit.commit': () => refuse('approval_expired') });
  await w.run('nowsync.push');
  assert.equal(w.service.calls('edit.commit').length, 1);
  assert.match(w.said('warning').at(-1), /^Nothing was sent/);
});

test('a reconnect during the review ends it', async t => {
  const w = await start(t, {}, [async items => { await w.run('nowsync.reconnect'); return confirm(items); }]);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.match(w.said('warning').at(-1), /connection.*Nothing was sent/);
});

test('a second push waits for the open review', async t => {
  let answer;
  const w = await start(t, {}, [() => new Promise(resolve => { answer = resolve; })]);
  const first = w.run('nowsync.push');
  await until(() => answer);
  await w.open(greeting);
  await w.run('nowsync.push');
  assert.equal(w.service.calls('edit.stage').length, 1);
  answer(undefined);
  await first;
  assert.match(w.said('warning')[0], /open push review/);
});

test('a comparison cannot be pushed', async t => {
  const w = await start(t, { 'field.diff': { handle: '1', path: greeting, base: 'a', local: 'b', remote: 'c', revision: '7', remoteRevision: '8' } });
  await w.run('nowsync.compare');
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), []);
  assert.match(w.said('warning')[0], /Open a file/);
});

test('saving one or many files never talks to the instance', async t => {
  const w = await start(t);
  await w.service.ask('editor.open', openRequest());
  const before = w.service.sent.length;
  w.type(greeting, 'one');
  w.save(greeting);
  await w.open(other);
  w.type(other, 'two');
  w.type(greeting, 'three');
  w.save(other);
  w.save(greeting);
  await new Promise(setImmediate);
  assert.equal(w.service.sent.length, before);
});

test('a verified push clears the difference in the status bar', async t => {
  let state = 'modified';
  const w = await start(t, { 'workspace.resolve': () => resolved({ state }), 'edit.commit': () => { state = 'synced'; return verified; } });
  await w.service.ask('editor.open', openRequest(greeting, { localChanges: true }));
  assert.match(w.bar.text, /differs/);
  await w.run('nowsync.push');
  await w.open(greeting);
  assert.doesNotMatch(w.bar.text, /differs/);
});
