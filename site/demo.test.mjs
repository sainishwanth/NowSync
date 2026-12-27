import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Demo, compare} from './demo.js';

const type = (demo, text) => { for (const key of text) demo.key(key === '\n' ? 'Enter' : key === '\x1b' ? 'Escape' : key); };
const text = demo => demo.screen().rows.map(row => row.map(([part]) => part).join('')).join('\n');
const path = 'acmedev/x_acme_app/sys_script_include/GreetingService.script.js';

test('edits, saves, reviews and pushes', () => {
  const d = new Demo(100, 30);
  type(d, '7GA // hi\x1b');
  assert.match(text(d), /function \(user\) \{ \/\/ hi/);
  type(d, ':NowSyncLocal push\n');
  assert.match(d.message, /save the file first/);
  type(d, ':w\n');
  assert.match(d.message, /written/);
  assert.equal(d.files[path].remote.includes('// hi'), false, 'a save never pushes');
  type(d, ':NowSyncLocal push\n');
  assert.match(text(d), /Push GreetingService to https:\/\/acmedev/);
  assert.match(text(d), /revision 7/);
  type(d, '\n2\n');
  assert.match(d.message, /verified: the instance has the text as revision 8, and the update set Greeting work has captured it/);
  assert.ok(d.files[path].remote.includes('// hi'));
  type(d, ':NowSyncLocal push\n');
  assert.match(d.message, /nothing to push/);
  type(d, ':NowSyncLocal report\n');
  assert.match(text(d), /1 record\b/);
  type(d, ':q\n:NowSyncLocal history\n1\n');
  assert.match(text(d), /replaced by a push/);
});

test('anything but yes keeps the text local', () => {
  for (const answer of ['1\n', '\n', 'q\n', '\x1b']) {
    const d = new Demo(100, 30);
    type(d, 'dd:w\n:NowSyncLocal push\n\n' + answer);
    assert.match(d.message, /push cancelled/);
    assert.equal(d.files[path].revision, 7);
  }
  const d = new Demo(100, 30);
  type(d, 'dd:w\n:NowSyncLocal push\n:q\n');
  assert.equal(d.files[path].revision, 7);
  assert.equal(d.view.kind, 'file');
});

test('normal mode commands', () => {
  const d = new Demo(80, 24), line = () => d.buffer.lines[d.buffer.row];
  const first = line();
  type(d, 'x'); assert.equal(line(), first.slice(1));
  type(d, 'u'); assert.equal(line(), first);
  type(d, 'yyp'); assert.equal(d.buffer.lines[1], first);
  type(d, 'u2dd'); assert.equal(d.buffer.lines.length, 10);
  type(d, 'uwcwX\x1b'); assert.match(line(), /^var X = /);
  type(d, 'ofoo\nbar\x1b'); assert.deepEqual(d.buffer.lines.slice(1, 3), ['foo', 'bar']);
  type(d, 'u'); assert.notEqual(d.buffer.lines[1], 'foo');
  type(d, 'G'); assert.equal(d.buffer.row, d.buffer.lines.length - 1);
  type(d, 'gg/welcome\n'); assert.match(line(), /welcome/);
  type(d, ':%s/user/person/g\n'); assert.ok(!d.buffer.lines.join('').includes('user'));
});

test('visual mode', () => {
  const fresh = () => { const d = new Demo(80, 24); type(d, ':e!\n'); return d; };
  let d = fresh();
  const first = d.buffer.lines[0], second = d.buffer.lines[1], size = d.buffer.lines.length;
  type(d, 'v');
  assert.match(text(d), /-- VISUAL --/);
  type(d, 'll');
  assert.equal(d.screen().rows[0].filter(([, style]) => style.includes('visual')).map(([part]) => part).join(''), 'var');
  type(d, 'd'); assert.equal(d.buffer.lines[0], first.slice(3)); assert.equal(d.mode, 'normal');
  type(d, 'P'); assert.equal(d.buffer.lines[0], first);
  type(d, 'uu'); assert.equal(d.buffer.lines[0], first);

  d = fresh(); type(d, 'V');
  assert.match(text(d), /-- VISUAL LINE --/);
  type(d, 'jy'); assert.equal(d.buffer.row, 0);
  type(d, 'P'); assert.deepEqual(d.buffer.lines.slice(0, 4), [first, second, first, second]);
  type(d, 'uVjd'); assert.equal(d.buffer.lines.length, size - 2);
  type(d, 'u2GVkd'); assert.equal(d.buffer.lines.length, size - 2, 'selects upwards');
  type(d, 'uggVGd'); assert.deepEqual(d.buffer.lines, ['']);

  d = fresh(); type(d, 'wviwcX\x1b'); assert.match(d.buffer.lines[0], /^var X = /);
  d = fresh(); type(d, 'wciwY\x1b'); assert.match(d.buffer.lines[0], /^var Y = /);
  d = fresh(); type(d, 'v$jd'); assert.equal(d.buffer.lines.length, size - 2);
  d = fresh(); type(d, 'Vj>'); assert.deepEqual(d.buffer.lines.slice(0, 2), ['  ' + first, '  ' + second]);
  type(d, 'Vj<'); assert.deepEqual(d.buffer.lines.slice(0, 2), [first, second]);
  d = fresh(); type(d, 'veU'); assert.match(d.buffer.lines[0], /^VAR /);
  d = fresh(); type(d, 'vlloh'); assert.equal(d.buffer.col, 0);
  d = fresh(); type(d, 'yiwwviwp'); assert.match(d.buffer.lines[0], /^var var = /);
  d = fresh(); type(d, 'VjJ'); assert.equal(d.buffer.lines[0], first + ' ' + second);
  d = fresh(); type(d, 'Vj:s/GreetingService/G/g\n');
  assert.ok(!d.buffer.lines.slice(0, 2).join('').includes('GreetingService'));
  assert.ok(d.buffer.lines.at(-2).includes('GreetingService'), 'only the selection changes');
  d = fresh(); type(d, 'v/welcome\n'); assert.equal(d.mode, 'visual'); assert.ok(d.buffer.row > 0);
  type(d, '\x1b'); assert.equal(d.mode, 'normal');
  d = fresh(); type(d, 'vv'); assert.equal(d.mode, 'normal');
  type(d, 'vV'); assert.match(text(d), /VISUAL LINE/);
  type(d, 'VV:'); assert.equal(d.input, "'<,'>");
});

test('quits like Neovim and works from the shell', () => {
  const d = new Demo(80, 24);
  type(d, 'x:q\n'); assert.match(d.message, /E37/);
  type(d, ':q!\n'); assert.equal(d.view, undefined);
  type(d, 'ls\nnvim ' + path + '\n'); assert.equal(d.view.kind, 'file');
  assert.match(d.buffer.lines[0], /^var/);
  type(d, 'x:wq\nnowsync push ' + path + '\ny\n');
  assert.match(text(d), /Capture: proven/);
  type(d, 'bogus\n'); assert.match(text(d), /command not found/);
});

test('explorer, completion, diff and info', () => {
  const d = new Demo(100, 30);
  type(d, ':NowSyncLocal ex'); d.key('Tab'); type(d, '\n');
  assert.equal(d.view.kind, 'explorer');
  assert.match(text(d), /GreetingService\.script\.js {2}synced/);
  type(d, ':q\nx:w\n:NowSyncLocal diff\n');
  assert.match(text(d), /remote LF/);
  type(d, ':q\n:NowSyncLocal info\n'); assert.match(d.message, /revision 7 {2}modified/);
  type(d, ':NowSyncLocal nope\n'); assert.match(d.message, /Choose conflict, diff/);
});

test('every screen has the exact size at any width', () => {
  for (const [cols, rows] of [[38, 22], [100, 30]]) {
    const d = new Demo(cols, rows);
    for (const keys of ['', 'vG$', '\x1bggVG', '\x1b', 'x:w\n', ':NowSyncLocal push\n', '\n', '1\n', ':NowSyncLocal explorer\n', ':q\n:NowSyncLocal history\n', ':q\n', 'ls\nnowsync help\n']) {
      type(d, keys);
      const {rows: lines, cursor} = d.screen();
      assert.equal(lines.length, rows);
      for (const line of lines) assert.equal(line.reduce((n, [part]) => n + part.length, 0), cols);
      assert.ok(cursor.row >= 0 && cursor.row < rows && cursor.col >= 0 && cursor.col < cols);
    }
  }
});

test('compare aligns changed, added and removed lines', () => {
  assert.deepEqual(compare(['a', 'b', 'c'], ['a', 'x', 'y', 'c']), [[0, 0], [1, 1], [null, 2], [2, 3]]);
});
