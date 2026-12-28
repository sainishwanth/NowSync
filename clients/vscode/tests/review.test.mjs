import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch, origin, other, recordId, refuse, root, updateSet, user } from './fake.mjs';

const resolved = { handle: '1', path: greeting, origin, table: 'sys_script_include', recordId, field: 'script', name: 'Greeting', revision: '7', state: 'synced' };
const acme = { id: '4'.repeat(32), name: 'Acme App' }, global = { id: 'global', name: 'Global' };
const name = 'sys_script_include_' + recordId;
const entry = (more = {}) => ({
  id: 'a'.repeat(32), name, type: 'Script Include', targetName: 'Greeting', action: 'INSERT_OR_UPDATE', table: 'sys_script_include', recordId,
  scope: acme, replaceOnUpgrade: false, updatedBy: 'dev.example', updatedOn: '2026-01-02 03:04:05', fields: ['script'], ...more,
});
const unnamed = more => { const { table, recordId, ...rest } = entry(more); return rest; };
const checked = { found: [], checked: 1, notChecked: 0, complete: true, notes: [] };
const review = (more = {}) => ({ origin, user, updateSet: { ...updateSet, isDefault: false, scope: acme }, entries: [entry()], hidden: 0, attention: [], overlaps: checked, ...more });

async function shown(t, answer, more = {}) {
  const w = await launch(t, { answers: { 'workspace.resolve': resolved, 'review.list': answer, ...more } });
  await w.open(greeting);
  await w.run('nowsync.review');
  return w;
}
const page = w => w.api.window.activeTextEditor.document;

test('the review shows what to look at, possible overlaps and every entry', async t => {
  const w = await shown(t, review({
    hidden: 1,
    entries: [
      unnamed({ id: 'b'.repeat(32), name: 'sys_dictionary_x_acme_app_text', type: 'Dictionary', targetName: 'Text', action: 'DELETE', scope: global, replaceOnUpgrade: true, fields: [] }),
      entry(), entry({ id: 'c'.repeat(32) }), { id: 'd'.repeat(32), fields: [] }],
    attention: [{ kind: 'deletes', text: '1 entry has the action DELETE.' }],
    overlaps: { ...checked, complete: false, notes: ['1 name was not checked.'],
      found: [{ id: 'e'.repeat(32), name, updateSet: { id: 'f'.repeat(32), name: 'Other work', state: 'in progress', scope: global }, updatedBy: 'other.example', updatedOn: '2026-01-03 03:04:05' }] },
  }));
  assert.deepEqual(w.service.calls('review.list'), [{ origin }]);
  assert.equal(page(w).uri.scheme, 'nowsync');
  assert.equal(page(w).text, `Update set: Greeting work (in progress), application Acme App
Instance:   ${origin}, read as Dev Example
Entries:    4; hidden from you: 1

Things to look at
  - 1 entry has the action DELETE.

Possible overlaps: the same name in another update set in progress
  - Greeting (${name}): in Other work, application Global, changed by other.example on 2026-01-03 03:04:05 UTC
  - 1 name was not checked.

Dictionary (1)
  DELETE Text (sys_dictionary_x_acme_app_text), changed by dev.example on 2026-01-02 03:04:05 UTC, application Global, replace on upgrade

Script Include (2)
  INSERT_OR_UPDATE Greeting (${name}), changed by dev.example on 2026-01-02 03:04:05 UTC
  INSERT_OR_UPDATE Greeting (${name}), changed by dev.example on 2026-01-02 03:04:05 UTC

[type not shown] (1)
  [action not shown] [target not shown] ([name not shown])
`);
  // Only an entry with a supported field is a link.
  assert.deepEqual(w.links(page(w)).map(link => link.text), ['Greeting', 'Greeting']);
});

test('nothing found is not called safe', async t => {
  const { text } = page(await shown(t, review()));
  assert.match(text, /None of the checks found something\..*does not show that the set is safe/);
  assert.match(text, /None found for the 1 name checked, as far as the instance shows you\./);
});

test('an empty set and a hidden one have their own text', async t => {
  const none = { entries: [], overlaps: { ...checked, checked: 0 } };
  assert.match(page(await shown(t, review(none))).text, /The instance reports no entries in this update set\./);
  const { text } = page(await shown(t, review({ ...none, hidden: 3 })));
  assert.match(text, /counts 3 entries, but it shows none of them to you\. Check your roles\. Reading update sets usually needs an administrator role\./);
  assert.doesNotMatch(text, /no entries|None/);
});

test('an empty text is not one that is not shown', async t => {
  const w = await shown(t, review({ entries: [entry({ targetName: '' })] }));
  assert.match(page(w).text, /INSERT_OR_UPDATE \[target empty\] \(sys_/);
  assert.equal(w.links(page(w))[0].text, '[target empty]');
});

test('hidden characters are shown, and a name cannot look like another line', async t => {
  const w = await shown(t, review({ entries: [entry({ targetName: 'a\n  DELETE fake\u202e', name: 'x\u001b[2K\r', type: 'T\u2028' })] }));
  assert.match(page(w).text, /\nT<U\+2028> \(1\)\n  INSERT_OR_UPDATE a<U\+000A>  DELETE fake<U\+202E> \(x<U\+001B>\[2K<U\+000D>\),/);
  assert.equal(w.links(page(w))[0].text, 'a<U+000A>  DELETE fake<U+202E>');
});

const opened = (path, more = {}) => ({ handle: '1', path, revision: '9', remoteRevision: '9', state: 'created', remoteChanged: false, route: 'none', choices: [], production: true, ...more });

test('an entry opens in this window', async t => {
  const w = await shown(t, review(), { 'field.open': opened(other) });
  await w.follow(w.links(page(w))[0]);
  assert.deepEqual(w.service.calls('field.open'), [{ origin, table: 'sys_script_include', recordId, field: 'script', preferredEditor: 'none' }]);
  assert.equal(page(w).uri.path, other);
  // The status bar knows the file as after any other open.
  assert.match(w.bar.text, /acmedev/);
  assert.match(w.bar.text, /production/i);
});

// An open file keeps the text it had, until the editor reads the file again.
for (const state of ['created', 'updated']) test('an entry whose file is open already shows its new text: ' + state, async t => {
  const w = await shown(t, review(), { 'field.open': opened(greeting, { state }) });
  w.files[greeting] = 'fresh';
  await w.follow(w.links(page(w))[0]);
  assert.equal(page(w).uri.path, greeting);
  assert.equal(page(w).text, 'fresh');
});

test('unsaved text of an entry stays', async t => {
  const w = await shown(t, review(), { 'field.open': opened(greeting, { state: 'updated' }) });
  w.files[greeting] = 'fresh';
  w.type(greeting, 'mine');
  await w.follow(w.links(page(w))[0]);
  assert.deepEqual([page(w).text, page(w).isDirty], ['mine', true]);
});

test('a large review does not copy or search the list again for each entry', async t => {
  const size = 2000, id = n => n.toString(16).padStart(32, '0');
  const names = Array.from({ length: size }, (_, n) => 'sys_script_include_' + id(n));
  const entries = names.map((name, n) => entry({ id: id(n), recordId: id(n), name, targetName: 'Target ' + n }));
  const found = names.slice(-200).map((name, n) => ({ id: id(size + n), name, updateSet: { id: 'f'.repeat(32), name: 'Other work', state: 'in progress' } }));
  const w = await launch(t, { answers: { 'workspace.resolve': resolved, 'review.list': review({ entries, overlaps: { ...checked, checked: 200, found } }) } });
  await w.open(greeting);
  let steps = 0;
  const { find, [Symbol.iterator]: iterate } = Array.prototype;
  // What a spread or a search of an array of entries costs.
  const isEntry = item => item?.targetName !== undefined && Array.isArray(item.fields);
  Array.prototype.find = function (...args) { return find.call(this, (item, ...rest) => { if (isEntry(item)) steps++; return args[0](item, ...rest); }); };
  Array.prototype[Symbol.iterator] = function () { if (isEntry(this[0])) steps += this.length; return iterate.call(this); };
  try { await w.run('nowsync.review'); }
  finally { Object.assign(Array.prototype, { find }); Array.prototype[Symbol.iterator] = iterate; }
  assert.match(page(w).text, /\nScript Include \(2000\)\n/);
  assert.match(page(w).text, /- Target 1999 \(sys_script_include_0+7cf\): in Other work/);
  assert.ok(steps < 20 * size, steps + ' steps for ' + size + ' entries');
});

test('a record with several fields asks which one', async t => {
  const answers = { 'field.open': opened(root + '/acmedev/global/sp_widget/W.css.css') };
  const w = await shown(t, review({ entries: [entry({ table: 'sp_widget', fields: ['script', 'css'] })] }), answers);
  w.files[root + '/acmedev/global/sp_widget/W.css.css'] = 'a {}';
  w.picks.push(() => undefined, items => items[1]);
  const [link] = w.links(page(w));
  await w.follow(link);
  assert.equal(w.service.calls('field.open').length, 0);
  await w.follow(link);
  assert.equal(w.service.calls('field.open')[0].field, 'css');
});

test('kept text and a refused open are explained', async t => {
  let answer = () => opened(greeting, { state: 'local_changes', cause: 'disk' });
  const w = await shown(t, review(), { 'field.open': () => answer() });
  const [link] = w.links(page(w));
  await w.follow(link);
  assert.match(w.said('warning')[0], /kept your text/);
  answer = () => refuse('not_signed_in');
  await w.follow(link);
  assert.match(w.said('error')[0], /not signed in/);
});

test('each reason for a missing review has its own text', async t => {
  const texts = new Set();
  const reasons = {
    field_unavailable: /Your account may not read update sets on this instance\. This usually needs an administrator role/, not_signed_in: /not signed in/,
    too_large: /more than 10,000 entries or more than 8 MiB of text/, set_unknown: /no current update set.*could not be read just now.*try again.*usually needs an administrator role/i, list_changed: /added or removed while the update set was read.*again/,
    provider_unavailable: /No browser is connected/, provider_disconnected: /disconnected/, provider_outdated: /extension in the browser is too old/, account_ambiguous: /different accounts/,
  };
  for (const [outcome, text] of Object.entries(reasons)) {
    const w = await shown(t, () => refuse(outcome));
    assert.match(w.said('error')[0], text);
    assert.equal(page(w).uri.path, greeting, 'no page is shown');
    texts.add(w.said('error')[0]);
  }
  assert.equal(texts.size, Object.keys(reasons).length);
});

test('an older service loses only the review', async t => {
  const w = await launch(t, { answers: {
    'workspace.resolve': resolved, 'report.updates': { origin, user, updateSet, hidden: 0, unnamed: 0, records: [] },
    'session.hello': params => ({ major: 1, minor: 1, disabled: [], enabled: params.wanted.filter(item => item.name !== 'review.list') }),
  } });
  await w.open(greeting);
  await w.run('nowsync.review');
  assert.equal(w.service.calls('review.list').length, 0);
  assert.match(w.said('error')[0], /does not support/);
  await w.run('nowsync.report');
  assert.match(page(w).text, /Greeting work/);
});
