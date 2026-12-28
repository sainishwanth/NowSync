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
  assert.match(statusText({ connected: true, production: true, dirty: true, origin: 'https://acme.service-now.com' }), /\(treated as production when opened, differs/);
  assert.match(statusText({ connected: true, production: true, dirty: true, origin: 'https://acme.service-now.com' }), /differs from instance/);
});

test('a refresh reloads only the file that was asked for', () => {
  assert.equal(reloadPath('/a.js', false, 'updated'), '/a.js');
  assert.equal(reloadPath('/a.js', true, 'updated'), undefined);
});

// A disk with only these entries. A value is the real path, or the error that reading it gives.
function disk(platform, entries) {
  const fold = path => platform === 'linux' ? path : path.toLowerCase();
  const known = new Map(Object.entries(entries).map(([path, real]) => [fold(path), real]));
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  const look = path => known.get(fold(path)) ?? fail('ENOENT');
  return {
    platform,
    realpath: path => { const real = look(path); return /^E[A-Z]+$/.test(real) ? fail(real) : real; },
    lstat: look,
  };
}

test('another file name is not the same record', () => {
  const linux = disk('linux', { '/ws': '/ws', '/ws/A.js': '/ws/A.js', '/ws/a.js': '/ws/a.js' });
  assert.equal(sameFile('/ws/A.js', '/ws/A.js', linux), true);
  assert.equal(sameFile('/ws/A.js', '/ws/A-copy.js', linux), false);
  assert.equal(sameFile('/ws/A.js', '/ws/a.js', linux), false);
});

test('a linked folder and a linked file lead to the same file', () => {
  const linux = disk('linux', { '/ws/A.js': '/ws/A.js', '/link/A.js': '/ws/A.js', '/home/short.js': '/ws/A.js', '/home/A.js': '/home/A.js' });
  assert.equal(sameFile('/link/A.js', '/ws/A.js', linux), true);
  assert.equal(sameFile('/home/short.js', '/ws/A.js', linux), true);
  assert.equal(sameFile('/home/A.js', '/ws/A.js', linux), false);
});

test('a file that does not exist yet is found by its folder', () => {
  const linux = disk('linux', { '/ws': '/ws', '/link': '/ws' });
  assert.equal(sameFile('/link/new/A.js', '/ws/new/A.js', linux), true);
  assert.equal(sameFile('/link/new/A.js', '/ws/new/B.js', linux), false);
});

test('Windows and macOS ignore upper and lower case, also behind a link', () => {
  const [folder, file] = ['C:\\NowSync', 'C:\\NowSync\\A.js'];
  const windows = disk('win32', { [folder]: folder, [file]: file, 'D:\\Link': folder, 'D:\\Link\\A.js': file });
  assert.equal(sameFile(file, 'c:\\nowsync\\a.js', windows), true);
  assert.equal(sameFile('d:\\link\\a.js', file, windows), true);
  assert.equal(sameFile('d:\\link\\new.js', 'C:\\NowSync\\New.js', windows), true);
  assert.equal(sameFile(file, 'C:\\NowSync\\B.js', windows), false);
  const mac = disk('darwin', { '/Users/dev': '/Users/dev', '/link': '/Users/dev' });
  assert.equal(sameFile('/LINK/new.js', '/users/dev/New.js', mac), true);
  // The same name with a composed and a separate accent.
  assert.equal(sameFile('/link/\u00fc.js', '/Users/dev/u\u0308.js', mac), true);
});

test('a path that cannot be read is neither the same file nor another one', () => {
  // The second one is a link whose target is gone.
  const linux = disk('linux', { '/ws/A.js': '/ws/A.js', '/locked/A.js': 'EACCES', '/gone.js': 'ENOENT' });
  assert.equal(sameFile('/locked/A.js', '/ws/A.js', linux), undefined);
  assert.equal(sameFile('/gone.js', '/ws/A.js', linux), undefined);
  assert.equal(sameFile('/locked/A.js', '/locked/A.js', linux), true);
});
