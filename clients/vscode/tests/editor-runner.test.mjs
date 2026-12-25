import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('a refused browser greeting closes the native host before returning', async t => {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new EventEmitter();
  let closed = false;
  child.kill = () => setImmediate(() => {
    closed = true;
    child.emit('exit');
  });
  t.mock.method(require('node:child_process'), 'spawn', () => child);
  const { Browser } = require('./editor/browser.js');
  t.mock.method(Browser.prototype, 'ask', async () => { throw new Error('refused'); });
  await assert.rejects(Browser.connect('unused'), /refused/);
  assert.equal(closed, true);
});

test('editor failures keep the test name and location without exposing document contents', async t => {
  const fs = require('node:fs');
  const reports = [];
  t.mock.method(fs, 'appendFileSync', (_, line) => reports.push(JSON.parse(line)));
  const scenario = require.resolve('./editor/trusted.js');
  process.env.NOWSYNC_TEST_SCENARIO = 'trusted';
  require.cache[scenario] = { exports: {
    start: async () => {},
    stop: async () => {},
    tests: { compare: async () => assert.equal('private-marker', '') },
  } };
  t.after(() => {
    delete require.cache[scenario];
    delete process.env.NOWSYNC_TEST_SCENARIO;
  });
  await assert.rejects(require('./editor/index.js').run(), /1 failed/);
  const failure = reports.find(item => item.name === 'compare');
  assert.ok(!JSON.stringify(reports).includes('private-marker'));
  assert.match(failure.error, /editor-runner.test.mjs:\d+/);
});

test('Windows installs the VSIX with literal paths even in a folder with spaces', () => {
  const { installCommand } = require('./editor/launch.js');
  const code = 'C:/VS Code/Code.exe';
  const vsix = 'C:/a & b/nowsync.vsix';
  const folders = ['--user-data-dir=C:/test data', '--extensions-dir=C:/test extensions'];
  const command = installCommand(code, folders, vsix, 'win32');
  assert.equal(command.program, code);
  assert.deepEqual(command.args.slice(1), [...folders, '--install-extension', vsix]);
  assert.equal(command.env.ELECTRON_RUN_AS_NODE, '1');
});

test('the command line is found in the versioned folder of a Windows archive', t => {
  const fs = require('node:fs');
  const { join } = require('node:path');
  const folder = fs.mkdtempSync(join(require('node:os').tmpdir(), 'ns-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const app = join(folder, '39d5031f21', 'resources', 'app');
  fs.mkdirSync(app, { recursive: true });
  const { installCommand } = require('./editor/launch.js');
  assert.equal(installCommand(join(folder, 'Code.exe'), [], 'x.vsix', 'win32').args[0], join(app, 'out', 'cli.js'));
});
