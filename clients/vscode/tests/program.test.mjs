import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProgram } from '../dist/program.js';

// Looks for a program on a computer that has only the file named in there.
function search(name, system, there) {
  const probed = [];
  const found = findProgram(name, { ...system, executable: path => { probed.push(path); return path === there; } });
  return [found, probed];
}
const windows = (path, pathext) => ({ platform: 'win32', path, pathext });

test('a bare name is looked up in absolute PATH folders only', () => {
  const path = ':.:..:bin:./bin:/usr/bin::/opt/bin/';
  assert.deepEqual(search('nowsync', { platform: 'linux', path }, '/opt/bin/nowsync'), ['/opt/bin/nowsync', ['/usr/bin/nowsync', '/opt/bin/nowsync']]);
  assert.deepEqual(search('nowsync', { platform: 'linux', path: ':.:bin' }, 'bin/nowsync'), [undefined, []]);
  assert.deepEqual(search('nowsync', { platform: 'linux', path: undefined }), [undefined, []]);
});

test('Windows ignores folders that depend on the current folder or drive', () => {
  const relative = ';.;..;bin;.\\bin;C:;C:bin;\\bin;/bin;"."';
  assert.deepEqual(search('nowsync', windows(relative, '.EXE'), '.\\nowsync.exe'), [undefined, []]);
  const path = relative + ';C:\\Tools;"D:\\Program Files\\NowSync\\";\\\\server\\share';
  assert.deepEqual(search('nowsync', windows(path, '.EXE;.CMD'), '\\\\server\\share\\nowsync.cmd'), ['\\\\server\\share\\nowsync.cmd', [
    'C:\\Tools\\nowsync.exe', 'C:\\Tools\\nowsync.cmd',
    'D:\\Program Files\\NowSync\\nowsync.exe', 'D:\\Program Files\\NowSync\\nowsync.cmd',
    '\\\\server\\share\\nowsync.exe', '\\\\server\\share\\nowsync.cmd',
  ]]);
});

test('a name with an extension of PATHEXT is complete, and PATHEXT may be unset', () => {
  assert.deepEqual(search('nowsync.EXE', windows('C:\\', '.exe'), 'C:\\nowsync.EXE'), ['C:\\nowsync.EXE', ['C:\\nowsync.EXE']]);
  assert.deepEqual(search('nowsync', windows('C:/', undefined), 'C:\\nowsync.cmd'),
    ['C:\\nowsync.cmd', ['C:\\nowsync.com', 'C:\\nowsync.exe', 'C:\\nowsync.bat', 'C:\\nowsync.cmd']]);
});

test('a configured path is used as it is', () => {
  assert.deepEqual(search('/opt/my tools/nowsync', { platform: 'linux', path: '/usr/bin' }), ['/opt/my tools/nowsync', []]);
  assert.deepEqual(search('C:\\Tools\\nowsync.exe', windows('C:\\Other', '.exe')), ['C:\\Tools\\nowsync.exe', []]);
  assert.deepEqual(search('C:/Tools/nowsync.exe', windows('C:\\Other', '.exe')), ['C:/Tools/nowsync.exe', []]);
});

test('a folder or a file that cannot run is passed over', { skip: process.platform === 'win32' }, t => {
  const base = mkdtempSync(join(tmpdir(), 'ns-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const name of ['folder', 'plain', 'good']) mkdirSync(join(base, name));
  mkdirSync(join(base, 'folder', 'nowsync'));
  writeFileSync(join(base, 'plain', 'nowsync'), '', { mode: 0o644 });
  writeFileSync(join(base, 'good', 'nowsync'), '');
  chmodSync(join(base, 'good', 'nowsync'), 0o755);
  const path = ['folder', 'plain', 'good'].map(name => join(base, name)).join(':');
  assert.equal(findProgram('nowsync', { platform: 'linux', path }), join(base, 'good', 'nowsync'));
});
