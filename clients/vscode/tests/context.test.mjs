import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch, openRequest, origin, other, scope, updateSet, user, until } from './fake.mjs';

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
  assert.equal(w.bar.backgroundColor, undefined);
  w.service.exit();
  assert.equal(w.bar.command, undefined);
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
