// Runs the packaged extension in a real VS Code, with the real nowsync program and a fake browser.
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { installCommand } from './launch.js';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../../', import.meta.url));
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const windows = process.platform === 'win32';
const batches = [['trusted', 'untrusted'], ['primary', 'secondary']];
const group = name => ['primary', 'secondary'].includes(name) ? 'pair' : name;
const limit = 180000;

const oldest = JSON.parse(readFileSync(join(client, 'package.json'))).engines.vscode.replace(/^\^/, '');
const code = process.env.NOWSYNC_TEST_CODE || await downloadAndUnzipVSCode({ version: oldest, cachePath: join(client, '.vscode-test') });
console.log('Testing VS Code ' + oldest);
// Socket paths are limited to about 104 bytes, and the temporary folder of macOS is long.
const base = realpathSync(mkdtempSync(join(windows ? tmpdir() : '/tmp', 'ns-')));
const bin = join(base, 'nowsync.exe');
const rootOf = name => join(base, group(name), 'r');
const running = new Set();

function endTree(child) {
  if (!child.pid) return;
  if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* it has already ended */ }
}

function stopService(name) {
  if (!existsSync(rootOf(name))) return true;
  return spawnSync(bin, ['stop'], { env: { ...process.env, NOWSYNC_ROOT: rootOf(name) }, stdio: 'ignore', timeout: 20000 }).status === 0;
}

// Separate profiles force two VS Code processes even when the workspace is shared.
async function scenario(name) {
  const args = name === 'untrusted' ? [] : ['--disable-workspace-trust'];
  const at = Object.fromEntries(['home', 'user', 'extensions', 'workspace', 'host'].map(part => [part, join(base, name, part)]));
  const shared = join(base, group(name));
  at.workspace = join(shared, 'workspace');
  for (const path of Object.values(at)) mkdirSync(path, { recursive: true });
  const results = join(base, name, 'results');
  mkdirSync(join(at.user, 'User'));
  writeFileSync(join(at.user, 'User', 'settings.json'), JSON.stringify({
    'nowsync.binary': bin,
    'security.workspace.trust.startupPrompt': 'never',
    // The tests cannot see dialogs of the system.
    'window.dialogStyle': 'custom',
    'files.simpleDialog.enable': true,
    'workbench.startupEditor': 'none',
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.autoUpdate': false,
    'extensions.autoCheckUpdates': false,
  }));
  // VS Code never disables an extension that is loaded for development, not even in an untrusted
  // workspace. So the package is installed, and an empty extension carries the tests.
  writeFileSync(join(at.host, 'package.json'), JSON.stringify({ name: 'host', publisher: 'nowsync-tests', version: '1.0.0', engines: { vscode: '^' + oldest } }));

  const env = {
    ...process.env, HOME: at.home, USERPROFILE: at.home, NOWSYNC_ROOT: rootOf(name),
    NOWSYNC_TEST_BINARY: bin, NOWSYNC_TEST_RESULTS: results, NOWSYNC_TEST_USER: at.user, NOWSYNC_TEST_SCENARIO: group(name),
    NOWSYNC_TEST_WINDOW: name, NOWSYNC_TEST_SHARED: shared,
  };
  // These lead to the user's folders, or make VS Code run as plain Node.
  for (const key of Object.keys(env)) if (/^(XDG_.*_(HOME|DIR)|VSCODE_.*|ELECTRON_.*)$/.test(key)) delete env[key];

  let late = false;
  const run = async (program, words, extraEnv) => {
    const child = spawn(program, words, { env: { ...env, ...extraEnv }, detached: !windows, stdio: 'ignore' });
    running.add(child);
    const timer = setTimeout(() => { late = true; endTree(child); }, limit);
    const status = await new Promise(resolve => {
      child.on('error', error => resolve(error.code));
      child.on('exit', (exit, signal) => resolve(exit ?? signal));
    });
    clearTimeout(timer);
    endTree(child);
    running.delete(child);
    return status;
  };
  const folders = ['--user-data-dir=' + at.user, '--extensions-dir=' + at.extensions];
  const install = installCommand(code, folders, join(client, 'nowsync.vsix'));
  let status = await run(install.program, install.args, install.env);
  const installed = status === 0;
  if (installed) {
    status = await run(code, [
      at.workspace, ...folders,
      '--extensionDevelopmentPath=' + at.host, '--extensionTestsPath=' + join(client, 'tests', 'editor', 'index.js'),
      '--no-sandbox', '--disable-gpu', '--disable-updates', '--skip-welcome', '--skip-release-notes', '--disable-telemetry',
      '--disable-experiments', '--use-inmemory-secretstorage', '--password-store=basic', '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND', ...args,
    ]);
  }

  const lines = existsSync(results) ? readFileSync(results, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  // Set-up and tear-down are only named when they fail.
  const tests = lines.filter(line => line.test || line.error);
  const failed = tests.filter(line => line.error);
  console.log(`\n${name}: ${tests.length - failed.length} passed, ${failed.length} failed`);
  for (const line of tests) console.log(`  ${line.error ? 'FAIL' : 'ok  '} ${line.name} (${line.ms} ms)${line.error ? '\n' + line.error.replace(/^/gm, '       ') : ''}`);
  // A window that ends early must not look like a pass.
  const complete = lines.some(line => line.finished);
  if (!complete) console.log(`  ${installed ? 'The editor tests' : 'VSIX installation'} did not finish (${late ? 'time limit' : 'exit ' + status}).`);
  return complete && tests.length > 0 && !failed.length && status === 0;
}

function clean() {
  for (const child of running) endTree(child);
  for (const name of new Set(batches.flat().map(group))) if (!stopService(name)) {
    console.error(name + ': nowsync could not be stopped.');
    process.exitCode = 1;
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clean();
    process.exit(1);
  });
}

let passed = false;
try {
  const build = spawnSync('go', ['build', '-p', '2', '-o', bin, './cmd/nowsync'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, NOWSYNC_ROOT: join(base, 'build'), GOPROXY: 'off', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' },
  });
  if (build.status !== 0) throw new Error('nowsync was not built: ' + (build.error?.code ?? build.status));
  passed = true;
  for (const batch of batches) {
    const results = await Promise.all(batch.map(scenario));
    if (!results.every(Boolean)) passed = false;
  }
} finally {
  clean();
}
if (!passed) process.exitCode = 1;
