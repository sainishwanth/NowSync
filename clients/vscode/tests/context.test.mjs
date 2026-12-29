import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch, openRequest, origin, other, refuse, scope, updateSet, user, until } from './fake.mjs';
import { describe } from '../dist/context.js';

const snapshot = { origin, user, scope, updateSet: { ...updateSet, isDefault: false },
  connected: true, ambiguous: false, production: false, pushEnabled: true, ageSeconds: 60 };

test('context on a browser open follows the browser, not the saved file', async t => {
  let answer = snapshot;
  const w = await launch(t, { answers: { 'editor.context': () => answer } });
  await w.service.ask('editor.open', openRequest());
  await until(() => w.bar.text.includes('Greeting work'));
  assert.match(w.bar.text, /acmedev.*Global.*1m/);
  assert.match(w.bar.tooltip, /Dev Example/);
  assert.equal(w.bar.backgroundColor, undefined);
  const update = async next => {
    answer = next;
    await w.service.ask('context.changed', { origin });
  };
  await update({ ...snapshot, updateSet: { ...updateSet, isDefault: true, name: '$(zap)' + '字'.repeat(100) } });
  await until(() => w.bar.text.includes('Default'));
  assert.ok(!w.bar.text.includes('$(') && !w.bar.text.includes('字'.repeat(25)));
  assert.equal(w.bar.backgroundColor.id, 'statusBarItem.warningBackground');
  await update({ ...snapshot, updateSet: { ...updateSet, state: 'complete' } });
  await until(() => w.bar.text.includes('closed'));
  assert.ok(w.bar.backgroundColor);
  await update({ origin, connected: true, ambiguous: true, production: true, ageSeconds: 30, pushEnabled: false });
  await until(() => w.bar.text.includes('browsers differ'));
  assert.match(w.bar.text, /production/);
  assert.doesNotMatch(w.bar.tooltip, /Global|Dev Example/);
  await update({ origin, connected: false, ambiguous: false, production: false, pushEnabled: false });
  await until(() => w.bar.text.includes('browser not connected'));
  assert.match(w.bar.text, lastKnown);
  assert.ok(w.bar.backgroundColor);
  w.service.exit();
  assert.equal(w.bar.command, undefined);
});

const lastKnown = /! production \(last known\)/;
const gone = { origin, connected: false, ambiguous: false, production: false, pushEnabled: true };
const settled = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const olderService = p => ({ major: 1, minor: 1, enabled: p.wanted.filter(c => !c.name.includes('context')), disabled: [] });
const resolved = ({ path }) => {
  const { openId, production, localChanges, ...file } = openRequest(path);
  return { ...file, state: 'synced' };
};

// The flag comes from the browser that opened the file, or from a later context.
for (const [source, production, answer] of [['open request', true, gone], ['context', false, { ...snapshot, production: true }]]) {
  test('a production warning known from the ' + source + ' survives every lost connection', async t => {
    let now = answer;
    const w = await launch(t, { answers: { 'editor.context': () => now, 'workspace.resolve': resolved } });
    const warns = text => {
      assert.match(w.bar.text, text);
      assert.match(w.bar.text, lastKnown);
      assert.equal(w.bar.backgroundColor?.id, 'statusBarItem.warningBackground');
    };
    await w.service.ask('editor.open', openRequest(greeting, { production }));
    if (!production) await until(() => w.bar.text.includes('! production ·'));
    now = gone;
    await w.service.ask('context.changed', { origin });
    await until(() => w.bar.text.includes('browser not connected'));
    warns(/acmedev/);
    assert.match(w.bar.tooltip, /Treated as production: yes \(last known\)/);

    w.service.exit();
    warns(/not connected/);
    assert.equal(w.bar.command, undefined);
    await w.run('nowsync.reconnect');
    await until(() => w.bar.text.includes('browser not connected'));
    warns(/acmedev/);

    // Only a browser that is connected can say that it is not production.
    now = snapshot;
    await w.service.ask('context.changed', { origin });
    await until(() => w.bar.text.includes('Greeting work'));
    assert.doesNotMatch(w.bar.text, /production/);
    now = gone;
    await w.service.ask('context.changed', { origin });
    await until(() => w.bar.text.includes('browser not connected'));
    assert.doesNotMatch(w.bar.text, /production/);
    assert.equal(w.bar.backgroundColor, undefined);
  });
}

test('a reconnect that cannot look up the file keeps its production warning', async t => {
  let outcome = 'timeout';
  const w = await launch(t, { answers: { 'session.hello': olderService, 'workspace.resolve': () => refuse(outcome) } });
  await w.service.ask('editor.open', openRequest(greeting, { production: true }));
  await w.run('nowsync.reconnect');
  await settled();
  assert.match(w.bar.text, lastKnown);
  assert.ok(w.bar.backgroundColor);
  outcome = 'not_in_workspace';
  await w.open(greeting);
  await until(() => w.bar.text === 'NowSync: connected');
  assert.equal(w.bar.backgroundColor, undefined);
});

test('a reconnect to another workspace forgets the files of the old one', async t => {
  let root = '/ws';
  const w = await launch(t, { answers: { 'editor.register': () => ({ sessionId: 'e1', workspaceRoot: root, cursor: 0 }) } });
  await w.service.ask('editor.open', openRequest());
  root = '/another';
  await w.run('nowsync.reconnect');
  assert.equal(w.bar.text, 'NowSync: connected');
  assert.equal(w.bar.command, undefined);
});

test('a failed context read says so instead of showing a plain address', async t => {
  let answer = () => ({ ...snapshot, updateSet: { ...updateSet, isDefault: true } });
  const w = await launch(t, { answers: { 'editor.context': () => answer() } });
  await w.service.ask('editor.open', openRequest());
  await until(() => w.bar.text.includes('! Default'));
  answer = () => refuse('timeout');
  await w.service.ask('context.changed', { origin });
  await settled();
  assert.equal(w.bar.text, 'NowSync: acmedev · context unavailable');
  assert.match(w.bar.tooltip, /Context unavailable/);
  answer = () => ({ ...snapshot, production: true });
  await w.service.ask('context.changed', { origin });
  await until(() => w.bar.text.includes('! production'));
  answer = () => refuse('timeout');
  await w.service.ask('context.changed', { origin });
  await settled();
  assert.equal(w.bar.text, 'NowSync: acmedev · context unavailable · ! production (last known)');
  assert.ok(w.bar.backgroundColor);
});

const shown = (more = {}, set = {}, elapsed = 0) =>
  describe(origin, { ...snapshot, updateSet: { ...updateSet, isDefault: false, ...set }, ...more }, elapsed, false);

test('an unknown Default flag is marked and never shown as yes or no', () => {
  for (const view of [shown({}, { isDefault: undefined }), shown({ updateSet: undefined })]) {
    assert.match(view.text, /! Default\? ·/);
    assert.match(view.tooltip, /Default: unknown/);
    assert.equal(view.warning, true);
  }
  assert.doesNotMatch(shown().text, /Default/);
  assert.match(shown().tooltip, /Default: no/);
  // Here the line already says why nothing is known about the set.
  for (const more of [{ connected: false }, { ambiguous: true }]) {
    assert.doesNotMatch(shown({ ...more, updateSet: undefined }).text, /Default/);
  }
});

test('a set named Default counts as Default without its flag', () => {
  const view = shown({}, { name: ' default ', isDefault: undefined });
  assert.match(view.text, /! Default ·/);
  assert.match(view.tooltip, /Default: yes/);
  assert.equal(view.warning, true);
});

test('both spellings of the open state are not a closed set', () => {
  for (const state of ['in progress', 'in_progress', 'In Progress']) {
    assert.equal(shown({}, { state }).warning, false, state);
  }
  assert.match(shown({}, { state: 'ignore' }).text, /! closed/);
});

test('the age runs on after the report', () => {
  assert.match(shown({ ageSeconds: 50 }, {}, 5000).text, / · 55s ago$/);
  assert.match(shown({ ageSeconds: 50 }, {}, 600000).text, / · 10m ago$/);
  assert.match(shown({ ageSeconds: undefined }).text, / · age unknown$/);
});

test('control and direction marks in a name become visible', () => {
  const view = shown({}, { name: 'a\nb\u202ec\u200bd' });
  assert.ok(view.text.includes('a�b�c�d') && view.tooltip.includes('a�b�c�d'));
});

test('only the newest reply for an instance counts', async t => {
  const waiting = [];
  const w = await launch(t, { answers: { 'editor.context': () => new Promise(resolve => { waiting.push(resolve); }) } });
  await w.service.ask('editor.open', openRequest());
  await w.service.ask('context.changed', { origin });
  await until(() => waiting.length === 2);
  waiting[1]({ ...snapshot, updateSet: { ...updateSet, name: 'Newer', isDefault: false } });
  await until(() => w.bar.text.includes('Newer'));
  waiting[0]({ ...snapshot, production: true });
  await settled();
  assert.match(w.bar.text, /Newer/);
  assert.doesNotMatch(w.bar.text, /production/);
});

test('status menu works with a service without context support', async t => {
  const { openId, production, localChanges, ...file } = openRequest();
  const w = await launch(t, { answers: {
    'session.hello': p => ({ major: 1, minor: 1, enabled: p.wanted.filter(c => !c.name.includes('context')), disabled: [] }),
    'workspace.resolve': { ...file, state: 'synced' },
  } });
  await w.open(greeting);
  await until(() => w.bar.command);
  w.picks.push(items => {
    assert.equal(items.length, 5);
    return items.find(item => item.label === 'Copy sys_id');
  });
  await w.run(w.bar.command);
  assert.equal(w.clipboard, file.recordId);
  assert.deepEqual(w.service.calls('editor.context'), []);
});
test('a late context reply cannot overwrite the active file', async t => {
  let finish;
  const second = 'https://acmeuat.service-now.com';
  const w = await launch(t, { answers: {
    'editor.context': p => p.origin === origin ? new Promise(resolve => { finish = resolve; }) :
      { ...snapshot, origin: second, production: true, notProductionSince: '2026-01-01' },
  } });
  await w.service.ask('editor.open', openRequest());
  await until(() => finish);
  await w.service.ask('editor.open', openRequest(other, { origin: second }));
  await until(() => w.bar.text.includes('production'));
  finish(snapshot);
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.match(w.bar.text, /acmeuat/);
  assert.match(w.bar.tooltip, /2026-01-01/);
  assert.ok(w.bar.backgroundColor);
});
