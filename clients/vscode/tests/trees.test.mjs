import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { greeting, job, launch, openRequest, origin, refuse, root, until } from './fake.mjs';

const file = 1, folder = 2, link = 64;
const folders = {
  [root]: [['prodacme', folder], ['acmedev', folder], ['notes.txt', file], ['.git', folder], ['linked', folder | link]],
  [root + '/acmedev']: [['global', folder]],
  [root + '/acmedev/global']: [['sys_script_include', folder]],
  [root + '/acmedev/global/sys_script_include']: [['Greeting.script.js', file], ['.nowsync-1.tmp', file], ['more', folder], ['linked.js', file | link]],
};
const labels = async (tree, node) => (await tree.getChildren(node)).map(item => tree.getTreeItem(item).label);
const unknown = job({ jobId: '9', state: 'unknown', value: 'unknown', capture: 'unknown', problems: ['delivery_unknown'] });

test('the files are listed one level at a time', async t => {
  const w = await launch(t, { folders });
  const tree = w.trees['nowsync.files'];
  assert.deepEqual(w.listed, []);
  let nodes = await tree.getChildren();
  assert.deepEqual(nodes.map(n => tree.getTreeItem(n).label), ['acmedev', 'prodacme']);
  assert.deepEqual(w.listed, [root]);
  for (const label of ['global', 'sys_script_include', 'Greeting.script.js']) {
    nodes = await tree.getChildren(nodes[0]);
    assert.deepEqual(nodes.map(n => tree.getTreeItem(n).label), [label]);
  }
  const item = tree.getTreeItem(nodes[0]);
  assert.equal(item.collapsibleState, 0);
  assert.equal(item.command.command, 'vscode.open');
  assert.equal(item.command.arguments[0].fsPath, greeting);
});

test('the trees are empty without a connection and fill after one', async t => {
  const w = await launch(t, { folders, connect: false });
  const files = w.trees['nowsync.files'], jobs = w.trees['nowsync.jobs'];
  assert.deepEqual([await labels(files), await labels(jobs)], [[], []]);
  const seen = [];
  files.onDidChangeTreeData(() => seen.push('files'));
  jobs.onDidChangeTreeData(() => seen.push('jobs'));
  await until(() => w.contexts['nowsync.connected'] === true);
  assert.deepEqual(seen.sort(), ['files', 'jobs']);
  assert.equal((await labels(files)).length, 2);
});

test('a workspace folder that does not exist yet is empty', async t => {
  const w = await launch(t);
  assert.deepEqual(await labels(w.trees['nowsync.files']), []);
});

test('a newly opened file appears in the tree', async t => {
  const w = await launch(t, { folders });
  let changes = 0;
  w.trees['nowsync.files'].onDidChangeTreeData(() => changes++);
  await w.service.ask('editor.open', openRequest());
  assert.equal(changes, 1);
});

test('the queue shows the newest job first with its details', async t => {
  const w = await launch(t, { answers: { 'job.list': { jobs: [job({ jobId: '8', state: 'saved', value: 'matched', capture: 'not_proven' }), unknown] } } });
  const tree = w.trees['nowsync.jobs'];
  const nodes = await tree.getChildren();
  const items = nodes.map(n => tree.getTreeItem(n));
  assert.deepEqual(items.map(i => i.contextValue), ['job.unknown', 'job.saved']);
  assert.match(items[0].description, /unknown/);
  assert.match(items[1].description, /capture not proven/);
  const text = (await labels(tree, nodes[0])).join('\n');
  for (const part of [origin, 'Dev Example', 'Global', 'Greeting work', 'Value: unknown', 'Capture: unknown', 'instance did not confirm the update', 'snc_required_script_writer_permission']) assert.ok(text.includes(part), part);
});

test('a verified job without its evidence is not shown as verified', async t => {
  const w = await launch(t, { answers: { 'job.list': { jobs: [job({ state: 'verified' })] } } });
  const tree = w.trees['nowsync.jobs'];
  assert.match(tree.getTreeItem((await tree.getChildren())[0]).description, /capture not proven/);
});

test('a queue that cannot be read says why', async t => {
  const w = await launch(t, { answers: { 'job.list': () => refuse('busy') } });
  assert.match((await labels(w.trees['nowsync.jobs']))[0], /Too many operations/);
});

test('a job that changed refreshes the queue', async t => {
  const w = await launch(t);
  let changes = 0;
  w.trees['nowsync.jobs'].onDidChangeTreeData(() => changes++);
  const reply = await w.service.ask('job.changed', { cursor: 4, job: unknown });
  assert.deepEqual(reply.result, {});
  assert.equal(changes, 1);
});

test('reconcile reads the result of an unknown job and sends nothing', async t => {
  const w = await launch(t, { answers: { 'job.list': { jobs: [unknown] }, 'job.reconcile': job({ jobId: '9', state: 'saved', value: 'matched', capture: 'not_proven' }) } });
  const [node] = await w.trees['nowsync.jobs'].getChildren();
  await w.run('nowsync.reconcile', node);
  assert.deepEqual(w.service.calls('job.reconcile'), [{ jobId: '9' }]);
  assert.match(w.said('warning')[0], /^Saved, capture not proven/);
  assert.ok(!w.service.sent.some(m => m.method.startsWith('edit.')));
});

test('nothing reconciles by itself, also after a reconnect', async t => {
  const w = await launch(t, { answers: { 'job.list': { jobs: [unknown] } } });
  await w.run('nowsync.reconnect');
  await w.trees['nowsync.jobs'].getChildren();
  assert.deepEqual(w.services.flatMap(s => s.calls('job.reconcile')), []);
});

test('reconcile from anywhere but an unknown job does nothing', async t => {
  const w = await launch(t, { answers: { 'job.list': { jobs: [job({ state: 'held' })] } } });
  const [node] = await w.trees['nowsync.jobs'].getChildren();
  await w.run('nowsync.reconcile', node);
  await w.run('nowsync.reconcile');
  assert.deepEqual(w.service.calls('job.reconcile'), []);
});

test('the manifest fits what the extension registers', async t => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const w = await launch(t);
  const { commands, views, configuration, menus } = manifest.contributes;
  assert.deepEqual(commands.map(c => c.command).sort(), [...w.commands.keys()].sort());
  assert.deepEqual(views.nowsync.map(v => v.id).sort(), Object.keys(w.trees).sort());
  assert.equal(configuration.properties['nowsync.binary'].scope, 'machine');
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
  assert.equal(manifest.dependencies, undefined);
  const known = new Set(commands.map(c => c.command));
  for (const item of Object.values(menus).flat()) assert.ok(known.has(item.command), item.command);
  // A push starts from the command palette or the editor, not by a key that is close to saving.
  assert.equal(manifest.contributes.keybindings, undefined);
});
