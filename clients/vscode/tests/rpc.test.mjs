import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Peer } from '../dist/rpc.js';

test('a split line is still one reply', async () => {
  let inbound = '';
  const client = new Peer(line => { inbound += line; }, {});
  const remote = new Peer(line => client.feed(line), {
    'editor.state': params => ({ open: true, unsaved: params.path === 'dirty' }),
  });
  const pending = client.request('editor.state', { path: 'dirty' }, 1000);
  remote.feed(inbound.slice(0, 4));
  remote.feed(inbound.slice(4));
  assert.deepEqual(await pending, { open: true, unsaved: true });
});

test('two replies arrive in one chunk, the later request first', async () => {
  const lines = [];
  const client = new Peer(line => lines.push(line), {});
  const one = client.request('field.refresh', { path: '/a' }, 1000);
  const two = client.request('field.refresh', { path: '/b' }, 1000);
  const sent = lines.map(line => JSON.parse(line));
  client.feed(JSON.stringify({ jsonrpc: '2.0', id: sent[1].id, result: { state: 'b' } }) + '\n'
    + JSON.stringify({ jsonrpc: '2.0', id: sent[0].id, result: { state: 'a' } }) + '\n');
  assert.deepEqual(await two, { state: 'b' });
  assert.deepEqual(await one, { state: 'a' });
});

test('close ends a waiting request once', async () => {
  const client = new Peer(() => {}, {});
  const pending = client.request('field.refresh', { path: '/a' }, 5000);
  client.close();
  await assert.rejects(pending, error => error.outcome === 'disconnected');
});
