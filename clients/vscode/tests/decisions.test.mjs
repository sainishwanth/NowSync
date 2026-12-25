import { test } from 'node:test';
import assert from 'node:assert/strict';
import { binaryPath, refreshAction, reloadPath, sameFile, statusText, workspaceOverrode } from '../dist/decisions.js';

test('a workspace cannot choose the program', () => {
  const inspected = { globalValue: '/usr/bin/nowsync', workspaceValue: '/tmp/evil', defaultValue: 'nowsync' };
  assert.equal(binaryPath(inspected), '/usr/bin/nowsync');
  assert.equal(workspaceOverrode(inspected), true);
  assert.equal(binaryPath({ defaultValue: 'nowsync' }), 'nowsync');
});

test('a dirty document is not reloaded', () => {
  assert.equal(refreshAction(true, 'updated'), 'keep');
  assert.equal(refreshAction(false, 'updated'), 'reload');
  assert.equal(refreshAction(false, 'unchanged'), 'keep');
});

test('status names production and a local difference', () => {
  assert.equal(statusText({ connected: false, production: false, dirty: false }), 'NowSync: not connected');
  assert.match(statusText({ connected: true, production: true, dirty: true, origin: 'https://acme.service-now.com' }), /production, read-only/);
  assert.match(statusText({ connected: true, production: true, dirty: true, origin: 'https://acme.service-now.com' }), /differs from instance/);
});

test('a refresh reloads only the file that was asked for', () => {
  assert.equal(reloadPath('/a.js', false, 'updated'), '/a.js');
  assert.equal(reloadPath('/a.js', true, 'updated'), undefined);
});

test('another file name is not the same record', () => {
  assert.equal(sameFile('C:/NowSync/A.js', 'c:\\nowsync\\a.js'), true);
  assert.equal(sameFile('/NowSync/A.js', '/NowSync/A-copy.js'), false);
});
