import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting, launch } from './fake.mjs';

const diff = { handle: '1', path: greeting, base: 'base text', local: 'local text', remote: 'remote text', revision: '7', remoteRevision: '8' };

test('compared texts are read-only and never ask to be saved', async t => {
  const w = await launch(t, { answers: { 'field.diff': diff } });
  await w.open(greeting);
  await w.run('nowsync.compare');
  assert.deepEqual(w.diffs.map(d => [d.left, d.right]), [['local text', 'remote text']]);
  const shown = w.documents.filter(doc => doc.uri.path !== greeting);
  assert.equal(shown.length, 2);
  for (const doc of shown) {
    assert.equal(doc.isDirty, false);
    assert.equal(doc.uri.scheme, 'nowsync');
    // The name keeps its ending, so the editor picks the language.
    assert.match(doc.uri.path, /Greeting\.script\.js$/);
  }
});

test('a compared text is forgotten when its last tab closes', async t => {
  const w = await launch(t, { answers: { 'field.diff': diff } });
  await w.open(greeting);
  await w.run('nowsync.compare');
  const { original } = w.tabs[0].input;
  const read = () => w.providers.get('nowsync').provideTextDocumentContent(original);
  assert.equal(read(), 'local text');
  w.closeTabs();
  assert.doesNotMatch(read(), /local text/);
});
