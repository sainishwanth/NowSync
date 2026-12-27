// Takes the pictures of the website from the real program, extension and editors, with the fictional
// instance of the browser tests. It contacts no ServiceNow instance and uses its own NOWSYNC_ROOT.
//   node site/shots.mjs
// Needs Go, tmux and Neovim, npm ci and a build in clients/browser, and BROWSER_PATH.
// With DISPLAY, NOWSYNC_TEST_CODE (a VS Code program) and clients/vscode/nowsync.vsix it also takes the VS Code picture.
import {createRequire} from 'node:module';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile, spawnSync} from 'node:child_process';
import {Instance, ids, origin, token} from '../clients/browser/tests/instance.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const {chromium, _electron} = createRequire(join(repo, 'clients/browser/package.json'))('playwright-core');
const out = join(repo, 'site/images');
const root = mkdtempSync('/tmp/ns-'), bin = join(root, 'nowsync'), profile = join(root, 'profile'), extension = join(root, 'extension');
const extensionId = 'fkkjlbnipecgbggiglbjmjhidjjemmgp';
const env = {...process.env, NOWSYNC_ROOT: root};
const {DISPLAY, WAYLAND_DISPLAY, ...hidden} = env;
const version = readFileSync(join(repo, 'packaging/VERSION'), 'utf8').trim();

const saved = `var GreetingService = Class.create();
GreetingService.prototype = {
  initialize: function (locale) {
    this.locale = locale || 'en';
  },

  welcome: function (user) {
    return 'Hello ' + user.getDisplayName();
  },

  type: 'GreetingService'
};
`;
const edited = saved.replace(`    return 'Hello ' + user.getDisplayName();`, `    if (!user) return gs.getMessage('Hello');
    return gs.getMessage('Hello {0}', [user.getDisplayName()]);`);

const pause = ms => new Promise(done => setTimeout(done, ms));
async function until(check, what) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await pause(100);
  }
  throw Error('Timed out: ' + what);
}
function run(program, args, options = {}) {
  const r = spawnSync(program, args, {env, encoding: 'utf8', timeout: 60000, ...options});
  if (r.status !== 0 && !options.any) throw Error(`${program} ${args.join(' ')}: ${r.stderr || r.error || r.status}`);
  return r.stdout ?? '';
}

// The colours of a terminal, as tmux reports them, to HTML.
const basic = ['#26384a', '#f08a7a', '#5fe3bd', '#ffd08a', '#7fb7f0', '#c9a6f0', '#6fd3e6', '#dce7f1', '#5f768d', '#ff9f90', '#7ff0cf', '#ffdfa8', '#9ccbff', '#dcc0ff', '#93e4f3', '#ffffff'];
function indexed(n) {
  if (n < 16) return basic[n];
  if (n > 231) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const step = v => v ? 55 + v * 40 : 0;
  n -= 16;
  return `rgb(${step(Math.floor(n / 36))},${step(Math.floor(n / 6) % 6)},${step(n % 6)})`;
}
const escape = text => text.replace(/[&<>]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]);
function html(ansi) {
  let style = {};
  return ansi.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').split(/(\x1b\[[\d;:]*m)/).map(part => {
    const codes = part.match(/^\x1b\[([\d;:]*)m$/);
    if (!codes) {
      if (!part) return '';
      let {fg = 'var(--fg)', bg = 'transparent', bold, italic, under, inverse} = style;
      if (inverse) [fg, bg] = [bg === 'transparent' ? 'var(--bg)' : bg, fg];
      return `<span style="color:${fg};background:${bg}${bold ? ';font-weight:700' : ''}${italic ? ';font-style:italic' : ''}${under ? ';text-decoration:underline' : ''}">${escape(part)}</span>`;
    }
    const c = codes[1].split(/[;:]/).map(Number);
    for (let i = 0; i < c.length; i++) {
      const n = c[i];
      if (n === 0) style = {};
      else if (n === 1) style.bold = true;
      else if (n === 3) style.italic = true;
      else if (n === 4) style.under = true;
      else if (n === 7) style.inverse = true;
      else if (n === 22) style.bold = false;
      else if (n === 23) style.italic = false;
      else if (n === 24) style.under = false;
      else if (n === 27) style.inverse = false;
      else if (n === 39) delete style.fg;
      else if (n === 49) delete style.bg;
      else if (n === 38 || n === 48) {
        const colour = c[i + 1] === 5 ? indexed(c[i + 2]) : `rgb(${c.slice(i + 2, i + 5)})`;
        style[n === 38 ? 'fg' : 'bg'] = colour;
        i += c[i + 1] === 5 ? 2 : 4;
      } else if (n >= 30 && n < 38) style.fg = basic[n - 30];
      else if (n >= 40 && n < 48) style.bg = basic[n - 40];
      else if (n >= 90 && n < 98) style.fg = basic[n - 82];
      else if (n >= 100 && n < 108) style.bg = basic[n - 92];
    }
    return '';
  }).join('');
}

const socket = join(root, 'tmux');
const tmux = (...args) => run('tmux', ['-S', socket, '-f', '/dev/null', ...args]);
const type = (...keys) => tmux('send-keys', '-t', 'shot', ...keys);
const screen = () => tmux('capture-pane', '-t', 'shot', '-p');
const see = text => until(() => screen().includes(text), `"${text}" in\n${screen()}`);
async function terminal(browser, name, lines) {
  let text = tmux('capture-pane', '-t', 'shot', '-e', '-p', '-N').replace(/\n$/, '');
  if (lines) text = text.split('\n').slice(0, lines).join('\n');
  const page = await browser.newPage({deviceScaleFactor: 2});
  await page.setContent(`<style>:root{--bg:#0c1521;--fg:#dce7f1}body{margin:0;background:var(--bg)}
    pre{display:inline-block;margin:0;padding:18px 20px;background:var(--bg);color:var(--fg);font:14px/1.45 "JetBrainsMono Nerd Font","JetBrains Mono",monospace}</style><pre>${html(text)}</pre>`);
  await page.locator('pre').screenshot({path: join(out, name)});
  await page.close();
}

let context, plain;
try {
  mkdirSync(out, {recursive: true});
  run('go', ['build', '-ldflags', '-X main.version=' + version, '-o', bin, './cmd/nowsync'], {cwd: repo, timeout: 300000});
  for (const name of ['chrome', 'chromium', 'brave']) run(bin, ['host', 'install', '--browser', name, '--extension-id', extensionId], {stdio: 'ignore'});
  cpSync(join(root, 'browsers/chromium/NativeMessagingHosts/com.nowsync.host.json'), join(profile, 'NativeMessagingHosts/com.nowsync.host.json'));

  Object.assign(ids, {record: '9b41c07e47d2311068e5a1f3f26d43aa', user: '3f7a20d5872211103c51ea070cbb35c1', set: 'c84d6b1a47123110a9f0b5e2f26d4307', scope: '51e0f9c287a631107b21cb7e0ebb35f6'});
  const remote = new Instance();
  Object.assign(remote.record, {name: 'GreetingService', script: saved});
  remote.tables.sys_update_xml = [];
  const reply = remote.reply.bind(remote);
  remote.reply = (path, credential, method, body) => {
    const answer = reply(path, credential, method, body);
    if (method === 'PATCH' && answer.status === 200) remote.tables.sys_update_xml = [{sys_id: '6'.repeat(32), update_set: ids.set,
      name: 'sys_script_include_' + ids.record, target_name: 'GreetingService', sys_mod_count: '1', sys_updated_on: '2026-01-02 03:05:06', sys_updated_by: 'dev.example'}];
    return answer;
  };

  cpSync(join(repo, 'clients/browser/dist'), extension, {recursive: true});
  const manifestPath = join(extension, 'manifest.json'), manifest = JSON.parse(readFileSync(manifestPath));
  manifest.host_permissions = [origin + '/*'];
  delete manifest.optional_host_permissions;
  writeFileSync(manifestPath, JSON.stringify(manifest));
  context = await chromium.launchPersistentContext(profile, {headless: true, channel: 'chromium', executablePath: process.env.BROWSER_PATH, colorScheme: 'dark',
    env: {...hidden, HOME: root, XDG_CONFIG_HOME: join(root, 'browsers'), CHROME_CONFIG_HOME: join(root, 'browsers')},
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--force-dark-mode', '--force-device-scale-factor=2', '--window-size=1400,1400', '--host-resolver-rules=MAP * ~NOTFOUND']});
  plain = await chromium.launch({headless: true, executablePath: process.env.BROWSER_PATH});
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path: extension});
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const {status, body, type} = remote.reply(url.pathname + url.search, request.headers()['x-usertoken'] ?? '', request.method(), request.postData());
      return route.fulfill({status, body, contentType: type});
    }
    return route.fulfill({contentType: 'text/html', body: `<script>window.g_ck="${token}"</script>`});
  });
  const tab = context.pages()[0];
  await tab.goto(`${origin}/sys_script_include.do?sys_id=${ids.record}`);
  const {targetInfos} = await cdp.send('Target.getTargets', {filter: [{type: 'tab'}]});
  await cdp.send('Extensions.triggerAction', {id, targetId: targetInfos.find(t => t.type === 'tab').targetId});
  const popup = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(t => t.url === `chrome-extension://${id}/popup.html`), 'popup');
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId: popup.targetId, flatten: false});
  let seq = 0;
  const send = (method, params) => new Promise((resolve, reject) => {
    const call = ++seq;
    const listener = event => {
      const message = JSON.parse(event.message);
      if (event.sessionId !== sessionId || message.id !== call) return;
      cdp.off('Target.receivedMessageFromTarget', listener);
      if (message.error) reject(Error(message.error.message)); else resolve(message.result);
    };
    cdp.on('Target.receivedMessageFromTarget', listener);
    cdp.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({id: call, method, params})}).catch(reject);
  });
  const evaluate = async expression => (await send('Runtime.evaluate', {expression, returnByValue: true, userGesture: true})).result.value;
  await until(() => evaluate(`document.querySelector('#connect')?.textContent==='Connect' && !document.querySelector('#connection').hidden`), 'connect button');
  await evaluate(`document.querySelector('#connect').click()`);
  await until(() => evaluate(`document.querySelector('#context').textContent.includes('Greeting work') && !document.querySelector('#actions').hidden`), 'connected');
  await evaluate('document.activeElement.blur()');
  await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'dark'}]});
  await pause(300);
  writeFileSync(join(out, 'popup.png'), Buffer.from((await send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true,
    clip: {x: 0, y: 0, width: 380, height: Math.min(600, await evaluate('document.documentElement.scrollHeight')), scale: 1}})).data, 'base64'));

  // Not spawnSync: this process answers for the instance while the command waits.
  await new Promise(done => execFile(bin, ['open', origin, ids.record], {env, timeout: 20000}, done));
  const file = join(root, 'workspace/acmedev/x_acme_app/sys_script_include/GreetingService.script.js');
  if (!existsSync(file)) throw Error('the script was not opened');
  writeFileSync(file, edited);
  run(bin, ['push', 'enable', origin, '--yes']);

  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'init.lua'), `vim.opt.runtimepath:prepend(${JSON.stringify(join(repo, 'clients/neovim'))})
vim.o.termguicolors, vim.o.number, vim.o.swapfile, vim.o.shadafile, vim.o.laststatus = true, true, false, 'NONE', 2
vim.o.background = 'dark'
require('nowsync_client').setup({ cmd = { ${JSON.stringify(bin)} } })
`);
  tmux('new-session', '-d', '-s', 'shot', '-x', '104', '-y', '30', '-c', join(root, 'workspace'), 'env', 'PS1=$ ', `PATH=${root}:${process.env.PATH}`, 'HOME=' + home, 'bash', '--norc', '--noprofile');
  tmux('set', '-g', 'status', 'off');
  tmux('set', '-g', 'escape-time', '0');
  await see('$');
  type(`clear; nvim -u ${home}/init.lua ${file}`, 'Enter');
  await see('GreetingService');
  await pause(1500);
  type(':NowSyncLocal push', 'Enter');
  await see('Hello {0}');
  await pause(1500);
  await terminal(plain, 'neovim.png');
  type(':qa!', 'Enter');
  await see('$');

  type('clear', 'Enter');
  await pause(300);
  type('nowsync push acmedev/x_acme_app/sys_script_include/GreetingService.script.js', 'Enter');
  await until(() => /\[y\/N\]|\(y\/N\)/i.test(screen()), 'question');
  type('y', 'Enter');
  await until(() => /Capture/i.test(screen().split(/y\/N/i).at(-1)), 'result');
  await pause(500);
  const used = screen().trimEnd().split('\n').length;
  await terminal(plain, 'push.png', used);
  console.log(screen());

  if (process.env.NOWSYNC_TEST_CODE && DISPLAY) {
    writeFileSync(file, edited.replace("'Hello {0}'", "'Welcome back, {0}'"));
    const user = join(root, 'code'), extensions = join(root, 'code-extensions');
    mkdirSync(join(user, 'User'), {recursive: true});
    writeFileSync(join(user, 'User/settings.json'), JSON.stringify({
      'nowsync.binary': bin, 'security.workspace.trust.enabled': false, 'window.dialogStyle': 'custom', 'workbench.startupEditor': 'none',
      'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
      'editor.fontFamily': 'JetBrainsMono Nerd Font', 'editor.fontSize': 14, 'editor.minimap.enabled': false, 'window.titleBarStyle': 'custom',
      'chat.disableAIFeatures': true, 'chat.commandCenter.enabled': false, 'workbench.secondarySideBar.defaultVisibility': 'hidden',
    }));
    const clean = Object.fromEntries(Object.entries({...env, HOME: home}).filter(([key]) => !/^(XDG_.*_(HOME|DIR)|VSCODE_.*|ELECTRON_.*|WAYLAND_DISPLAY|XDG_SESSION_TYPE)$/.test(key)));
    const folders = ['--user-data-dir=' + user, '--extensions-dir=' + extensions];
    const code = process.env.NOWSYNC_TEST_CODE;
    run(join(code, '../bin/code'), [...folders, '--install-extension', join(repo, 'clients/vscode/nowsync.vsix')], {env: clean});
    const app = await _electron.launch({executablePath: code, env: clean, args: [join(root, 'workspace'), file, ...folders, '--no-sandbox', '--disable-gpu', '--ozone-platform=x11', '--force-device-scale-factor=2', '--disable-updates',
      '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--disable-experiments', '--use-inmemory-secretstorage', '--password-store=basic', '--host-resolver-rules=MAP * ~NOTFOUND']});
    try {
      const window = await app.firstWindow();
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setBounds({x: 0, y: 0, width: 1240, height: 700}));
      await window.waitForSelector('.monaco-editor .view-line');
      await pause(4000);
      const command = async name => {
        await window.keyboard.press('F1');
        await window.keyboard.type(name);
        await pause(700);
        await window.keyboard.press('Enter');
      };
      await window.locator('.activitybar [aria-label*="NowSync"]').first().click();
      await pause(1500);
      for (const name of ['acmedev', 'x_acme_app', 'sys_script_include']) {
        const row = window.locator('.sidebar .monaco-list-row', {hasText: name}).first();
        if (await row.getAttribute('aria-expanded') === 'false') await row.click();
        await pause(500);
      }
      await window.locator('.monaco-editor .view-lines').first().click();
      await command('NowSync: Push saved file');
      await pause(4000);
      await window.screenshot({path: join(out, 'vscode.png')});
    } finally { await app.close(); }
  }
} finally {
  await context?.close();
  await plain?.close();
  spawnSync('tmux', ['-S', socket, 'kill-server']);
  spawnSync(bin, ['stop'], {env, stdio: 'ignore', timeout: 10000});
  rmSync(root, {recursive: true, force: true});
}
