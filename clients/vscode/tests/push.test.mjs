import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, job, launch, openRequest, origin, other, recordId, refuse, scope, until, updateSet, user } from './fake.mjs';
import * as messages from '../dist/messages.js';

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
  let offered, title;
  const w = await start(t, {}, [(items, options) => { offered = items.map(item => item.label); title = options.title; return confirm(items); }]);
  await w.run('nowsync.push');
  assert.equal(title, 'Review this push');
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

// The property could not be read when the file was opened, and can be read now.
test('what the browser said when the file was opened does not stop a push', async t => {
  const w = await start(t);
  await w.service.ask('editor.open', openRequest(greeting, { production: true }));
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.commit']);
});

test('a review that says production is never offered for confirmation', async t => {
  const w = await start(t, { 'edit.review': review({ production: true }) }, []);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.match(w.said('warning').at(-1), /production/);
});

const sentence = 'NowSync treats this instance as production. You marked it as not production on 2026-12-28.';
const markedStatus = { origin, enabled: true, defaultSet: false, notProductionSince: '2026-12-28', guard: 'checked' };

test('an instance that the user marked can be pushed, and the review says so', async t => {
  let offered, title;
  const w = await start(t, { 'push.status': markedStatus, 'edit.review': review({ production: true, notProductionSince: '2026-12-28' }) },
    [(items, options) => { offered = items.map(item => item.label); title = options.title; return confirm(items); }]);
  await w.service.ask('editor.open', openRequest(greeting, { production: true }));
  await w.run('nowsync.push');
  // Typing filters the rows, but not the title.
  assert.equal(title, 'Review this push. Treated as production, marked as not production on 2026-12-28');
  assert.ok(offered.indexOf(sentence) >= 0 && offered.indexOf(sentence) < offered.findIndex(label => label.startsWith('Push to ')));
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.commit']);
});

test('a mark that is gone when the review comes stops the push', async t => {
  const w = await start(t, { 'push.status': markedStatus, 'edit.review': review({ production: true }) }, []);
  await w.service.ask('editor.open', openRequest(greeting, { production: true }));
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.cancel']);
  assert.match(w.said('warning').at(-1), /production check blocked this push.*nowsync push not-production.*update the clients and review again/);
});

test('a mark does not outweigh another reason', async t => {
  const held = review({ production: true, notProductionSince: '2026-12-28', job: job({ state: 'held', problems: ['set_closed'] }), preconditions: ['set_closed'] });
  delete held.reviewId;
  const w = await start(t, { 'push.status': markedStatus, 'edit.review': held }, []);
  await w.run('nowsync.push');
  assert.deepEqual(edits(w), ['edit.stage', 'edit.review']);
  assert.match(w.said('warning')[0], /Nothing was sent.*not in progress/);
  assert.ok(w.said('warning')[0].includes(sentence));
});

test('only a date is a mark', () => {
  const { markedSince } = messages;
  assert.equal(markedSince({ production: true, notProductionSince: '2026-12-28' }), '2026-12-28');
  for (const since of [undefined, null, true, '', 'yes', 20261228, '2026-12-28T01:30:00Z', '2026-12-28\n']) {
    assert.equal(markedSince({ production: true, notProductionSince: since }), undefined, String(since));
  }
});

test('the client tells the service what its review shows', async t => {
  const w = await start(t);
  const [hello] = w.service.calls('session.hello');
  for (const name of ['push.not-production', 'push.record-moved']) {
    assert.deepEqual(hello.wanted.filter(item => item.name === name), [{ name, version: 1 }]);
  }
});

const movedLine = 'The record changed: revision 7, now 8. This field on the instance matches your base exactly.';

test('the review says when only the revision of the record has changed', async t => {
  for (const [more, end] of [[{}, ''], [{ updatedBy: 'dev.example', updatedOn: '2026-01-02 03:04:05' }, ' Last change by dev.example on 2026-01-02 03:04:05 UTC.'],
    [{ updatedBy: 'dev.example' }, ' Last change by dev.example.']]) {
    let offered, title;
    const w = await start(t, { 'edit.review': review({ remoteRevision: '8', recordMoved: { fromRevision: '7', ...more } }) },
      [(items, options) => { offered = items.map(item => item.label); title = options.title; return confirm(items); }]);
    await w.run('nowsync.push');
    // Typing filters the rows, but not the title.
    assert.equal(title, 'Review this push. Revision 7, now 8: this field matches your base');
    assert.equal(offered.filter(label => label === movedLine + end).length, 1);
    assert.ok(offered.indexOf(movedLine + end) < offered.findIndex(label => label.startsWith('Push to ')));
    assert.deepEqual(edits(w), ['edit.stage', 'edit.review', 'edit.commit']);
  }
});

test('the title of a marked instance also names the moved revision', async t => {
  let title;
  const w = await start(t, { 'push.status': markedStatus,
    'edit.review': review({ production: true, notProductionSince: '2026-12-28', remoteRevision: '8', recordMoved: { fromRevision: '7' } }) },
    [(items, options) => { title = options.title; return confirm(items); }]);
  await w.run('nowsync.push');
  assert.equal(title, 'Review this push. Treated as production, marked as not production on 2026-12-28. Revision 7, now 8: this field matches your base');
});

// Three edited fields of one widget: each push is one command and one yes.
test('the other files of a record need no step after a push', async t => {
  let revision = 7;
  const w = await start(t, {
    'edit.review': () => review({ remoteRevision: String(revision), ...(revision > 7 && { recordMoved: { fromRevision: '7' } }) }),
    'edit.commit': () => job({ state: 'verified', value: 'matched', capture: 'proven', revision: String(++revision) }),
  }, [confirm, confirm, confirm]);
  for (const path of [greeting, other, greeting]) {
    await w.open(path);
    await w.run('nowsync.push');
  }
  assert.deepEqual(edits(w), Array(3).fill(['edit.stage', 'edit.review', 'edit.commit']).flat());
  for (const method of ['field.refresh', 'field.diff', 'conflict.resolve']) assert.equal(w.service.calls(method).length, 0);
  assert.equal(w.picks.length, 0);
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
  const w = await start(t, { 'workspace.resolve': ({ path }) => path === other ? refuse('not_in_workspace') : resolved() });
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
  // Switching to the second file does a local lookup. Neither save asks the browser.
  assert.deepEqual(w.service.sent.slice(before).map(m => m.method), ['workspace.resolve']);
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
