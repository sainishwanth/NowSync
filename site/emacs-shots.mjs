// Takes the pictures of the Emacs slider: a real browser window with the popup, then the real Emacs, with the
// fictional instance of the browser tests. It contacts no ServiceNow instance and uses its own NOWSYNC_ROOT.
//   BROWSER_DISPLAY=:97 EMACS_DISPLAY=:96 BROWSER_PATH=... node site/emacs-shots.mjs
// Both are X displays of 1800x1400 without a window manager, such as Xvfb. Needs Go, Emacs, ImageMagick and a build
// in clients/browser. Convert the PNG files to WebP afterwards.
import {createRequire} from 'node:module';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';
import {Instance, ids, origin, token} from '../clients/browser/tests/instance.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const {chromium} = createRequire(join(repo, 'clients/browser/package.json'))('playwright-core');
const out = join(repo, 'site/images');
const root = mkdtempSync('/tmp/ns-'), bin = join(root, 'nowsync'), profile = join(root, 'profile'), extension = join(root, 'extension');
const extensionId = 'fkkjlbnipecgbggiglbjmjhidjjemmgp';
const {WAYLAND_DISPLAY, XAUTHORITY, ...rest} = process.env;
const env = {...rest, NOWSYNC_ROOT: root, XDG_SESSION_TYPE: 'x11'};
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

const picture = (display, name) => run('import', ['-display', display, '-window', 'root', join(out, name)]);
const page = `<!doctype html><title>GreetingService | Script Include</title><style>
  body{margin:0;font:15px/1.5 system-ui;background:#f4f6f8;color:#1d2b3a} header{background:#fff;border-bottom:1px solid #ccd5dd;padding:14px 26px;font-size:19px;font-weight:600}
  main{padding:20px 26px;display:grid;gap:14px;width:470px} label{display:grid;gap:4px;font-size:13px;color:#4a5b6b} input,textarea{font:14px system-ui;padding:8px;border:1px solid #b6c2cd;border-radius:4px;background:#fff;color:#1d2b3a}
  textarea{height:290px;font:12.5px/1.55 "JetBrainsMono Nerd Font",monospace;resize:none}</style>
  <header>Script Include: GreetingService</header><main><label>Name<input value="GreetingService"></label><label>Application<input value="Acme App"></label>
  <label>Script<textarea>${saved}</textarea></label></main><script>window.g_ck="${token}"</script>`;

let context, emacs;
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
  writeFileSync(join(profile, 'Local State'), JSON.stringify({brave: {p3a: {enabled: false, notice_acknowledged: true}}}));
  context = await chromium.launchPersistentContext(profile, {headless: false, channel: 'chromium', executablePath: process.env.BROWSER_PATH, viewport: null,
    env: {...env, DISPLAY: process.env.BROWSER_DISPLAY, HOME: root, XDG_CONFIG_HOME: join(root, 'browsers'), CHROME_CONFIG_HOME: join(root, 'browsers')},
    ignoreDefaultArgs: ['--disable-extensions', '--enable-automation'],
    args: ['--enable-unsafe-extension-debugging', '--disable-background-networking', '--test-type', '--ozone-platform=x11', '--force-device-scale-factor=2',
      '--window-position=0,0', '--window-size=900,700', '--host-resolver-rules=MAP * ~NOTFOUND']});
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path: extension});
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.fulfill({contentType: 'text/html', body: page});
    const {status, body, type} = remote.reply(url.pathname + url.search, request.headers()['x-usertoken'] ?? '', request.method(), request.postData());
    return route.fulfill({status, body, contentType: type});
  });

  const home = join(root, 'home'), server = join(root, 'server');
  mkdirSync(home);
  emacs = spawn('emacs', ['-Q', '--eval', `(progn
    (load-theme 'modus-vivendi t) (tool-bar-mode -1) (menu-bar-mode -1) (scroll-bar-mode -1) (blink-cursor-mode -1) (global-display-line-numbers-mode 1)
    (set-face-attribute 'default nil :family "JetBrainsMono Nerd Font" :height 195)
    (setq inhibit-startup-screen t suggest-key-bindings nil extended-command-suggest-shorter nil inhibit-startup-echo-area-message user-login-name initial-scratch-message nil ring-bell-function 'ignore frame-resize-pixelwise t server-name ${JSON.stringify(server)} split-width-threshold nil)
    (add-to-list 'load-path ${JSON.stringify(join(repo, 'clients/emacs'))}) (require 'nowsync) (setq nowsync-command (list ${JSON.stringify(bin)}))
    (set-frame-position nil 0 0) (set-frame-size nil 1800 1400 t) (server-start) (nowsync-mode 1))`],
  {env: {...env, HOME: home, GDK_BACKEND: 'x11', DISPLAY: process.env.EMACS_DISPLAY}, stdio: 'ignore'});
  const lisp = code => run('emacsclient', ['-s', server, '--eval', code], {any: true}).trim();
  const keys = text => lisp(`(progn (setq unread-command-events (append unread-command-events (listify-key-sequence (kbd ${JSON.stringify(text)})))) nil)`);
  await until(() => lisp('nowsync--state') === 'connected', 'Emacs');
  lisp('(progn (set-frame-size nil 1800 1400 t) nil)');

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
  await evaluate(`(()=>{const e=document.querySelector('#editor');e.value='emacs';e.onchange()})()`);
  await pause(300);
  await evaluate(`document.querySelector('#open').click()`);
  await until(() => evaluate(`document.querySelector('#feedback').textContent.includes('Opened in Emacs')`), 'opened');
  await evaluate('document.activeElement.blur()');
  await pause(700);
  picture(process.env.BROWSER_DISPLAY, 'emacs-1-browser.png');

  run(bin, ['push', 'enable', origin, '--yes']);
  const show = async name => { await pause(900); picture(process.env.EMACS_DISPLAY, name); };
  await until(() => lisp('(buffer-name (window-buffer))').includes('GreetingService'), 'the script');
  lisp('(message nil)');
  await show('emacs-2-open.png');
  lisp(`(with-current-buffer "GreetingService.script.js" (goto-char (point-min)) (search-forward "return 'Hello '") (delete-region (line-beginning-position) (line-end-position))
    (insert ${JSON.stringify(edited.split('\n').slice(7, 9).join('\n'))}) nil)`);
  keys('C-x C-s');
  await until(() => lisp('(with-current-buffer "GreetingService.script.js" nowsync--file-state)').includes('modified'), 'saved');
  await show('emacs-3-edit.png');
  keys('M-x nowsync-push RET');
  await until(() => lisp('(buffer-name (window-buffer))').includes('NowSync push'), 'review');
  await show('emacs-4-review.png');
  keys('RET yes RET');
  await until(() => lisp('(with-current-buffer "GreetingService.script.js" nowsync--file-state)').includes('synced'), 'verified');
  await show('emacs-5-verified.png');
} finally {
  await context?.close();
  emacs?.kill();
  spawnSync(bin, ['stop'], {env, stdio: 'ignore', timeout: 10000});
  rmSync(root, {recursive: true, force: true});
}
