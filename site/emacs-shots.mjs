// Takes the pictures of the Emacs slider: a real browser window with the popup, then the real Emacs, with the
// fictional instance of the browser tests. It contacts no ServiceNow instance and uses its own NOWSYNC_ROOT.
// With WIDE=1 it takes a wider picture of the browser as well, and that run spoils the first slide.
//   BROWSER_DISPLAY=:97 EMACS_DISPLAY=:96 BROWSER_PATH=... node site/emacs-shots.mjs
// Both are X displays of 2400x1600 without a window manager, such as Xvfb. Needs Go, Emacs, ImageMagick and a build
// in clients/browser. Convert the PNG files to WebP afterwards.
import {createRequire} from 'node:module';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, spawnSync} from 'node:child_process';
import {Instance, ids, origin} from '../clients/browser/tests/instance.mjs';
import {added, form, name as record, prepare, removed, updateSet} from './example.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const {chromium} = createRequire(join(repo, 'clients/browser/package.json'))('playwright-core');
const out = join(repo, 'site/images');
const root = mkdtempSync('/tmp/ns-'), bin = join(root, 'nowsync'), profile = join(root, 'profile'), extension = join(root, 'extension');
const extensionId = 'fkkjlbnipecgbggiglbjmjhidjjemmgp';
const {WAYLAND_DISPLAY, XAUTHORITY, ...rest} = process.env;
const env = {...rest, NOWSYNC_ROOT: root, XDG_SESSION_TYPE: 'x11'};
// A folder with a tidy name, because the popup and the editors show it.
const workspace = process.env.NOWSYNC_SHOT_WORKSPACE || join(root, 'workspace');
const version = readFileSync(join(repo, 'packaging/VERSION'), 'utf8').trim();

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

const picture = (display, name, size) => run('import', ['-display', display, '-window', 'root', '-crop', size + '+0+0', '+repage', join(out, name)]);
// The browser is photographed at twice its size, Emacs at 1400x1060: the same proportions for the slider.
const wide = Boolean(process.env.WIDE);

let context, emacs;
try {
  mkdirSync(out, {recursive: true});
  run('go', ['build', '-ldflags', '-X main.version=' + version, '-o', bin, './cmd/nowsync'], {cwd: repo, timeout: 300000});
  for (const name of ['chrome', 'chromium', 'brave']) run(bin, ['host', 'install', '--browser', name, '--extension-id', extensionId], {stdio: 'ignore'});
  cpSync(join(root, 'browsers/chromium/NativeMessagingHosts/com.nowsync.host.json'), join(profile, 'NativeMessagingHosts/com.nowsync.host.json'));

  const remote = prepare(() => new Instance());
  if (process.env.NOWSYNC_SHOT_WORKSPACE) run(bin, ['config', 'set', 'workspace', workspace]);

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
      '--window-position=0,0', wide ? '--window-size=1200,760' : '--window-size=900,681', '--host-resolver-rules=MAP * ~NOTFOUND']});
  const cdp = await context.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked', {path: extension});
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.fulfill({contentType: 'text/html', body: form});
    const {status, body, type} = remote.reply(url.pathname + url.search, request.headers()['x-usertoken'] ?? '', request.method(), request.postData());
    return route.fulfill({status, body, contentType: type});
  });

  const home = join(root, 'home'), server = join(root, 'server');
  mkdirSync(home);
  emacs = spawn('emacs', ['-Q', '--eval', `(progn
    (load-theme 'modus-vivendi-tinted t) (tool-bar-mode -1) (menu-bar-mode -1) (scroll-bar-mode -1) (blink-cursor-mode -1) (global-display-line-numbers-mode 1)
    (set-face-attribute 'default nil :family "JetBrainsMono Nerd Font" :height 175)
    (setq inhibit-startup-screen t suggest-key-bindings nil extended-command-suggest-shorter nil inhibit-startup-echo-area-message user-login-name initial-scratch-message nil ring-bell-function 'ignore frame-resize-pixelwise t server-name ${JSON.stringify(server)} split-width-threshold nil)
    (add-to-list 'load-path ${JSON.stringify(join(repo, 'clients/emacs'))}) (require 'nowsync) (setq nowsync-command (list ${JSON.stringify(bin)}))
    (set-frame-position nil 0 0) (set-frame-size nil 1400 1060 t) (server-start) (nowsync-mode 1))`],
  {env: {...env, HOME: home, GDK_BACKEND: 'x11', DISPLAY: process.env.EMACS_DISPLAY}, stdio: 'ignore'});
  const lisp = code => run('emacsclient', ['-s', server, '--eval', code], {any: true}).trim();
  const keys = text => lisp(`(progn (setq unread-command-events (append unread-command-events (listify-key-sequence (kbd ${JSON.stringify(text)})))) nil)`);
  await until(() => lisp('nowsync--state') === 'connected', 'Emacs');
  lisp('(progn (set-frame-size nil 1400 1060 t) nil)');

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
  await until(() => evaluate(`document.querySelector('#context').textContent.includes('${updateSet}') && !document.querySelector('#actions').hidden`), 'connected');
  const choose = editor => evaluate(`(()=>{const e=document.querySelector('#editor');e.value='${editor}';e.onchange()})()`);
  if (wide) {
    await choose('vscode');
    await evaluate('document.activeElement.blur()');
    await pause(700);
    picture(process.env.BROWSER_DISPLAY, 'browser.png', '2400x1520');
  }
  await choose('emacs');
  await pause(300);
  await evaluate(`document.querySelector('#open').click()`);
  await until(() => evaluate(`document.querySelector('#feedback').textContent.includes('Opened in Emacs')`), 'opened');
  await evaluate('document.activeElement.blur()');
  await pause(700);
  picture(process.env.BROWSER_DISPLAY, 'emacs-1-browser.png', '1800x1362');

  run(bin, ['push', 'enable', origin, '--yes']);
  const show = async name => { await pause(900); picture(process.env.EMACS_DISPLAY, name, '1400x1060'); };
  await until(() => lisp('(buffer-name (window-buffer))').includes(record), 'the script');
  lisp('(message nil)');
  await show('emacs-2-open.png');
  lisp(`(with-current-buffer "${record}.script.js" (goto-char (point-min)) (search-forward ${JSON.stringify(removed)}) (replace-match ${JSON.stringify(added)} t t) nil)`);
  keys('C-x C-s');
  await until(() => lisp(`(with-current-buffer "${record}.script.js" nowsync--file-state)`).includes('modified'), 'saved');
  await show('emacs-3-edit.png');
  keys('M-x nowsync-push RET');
  await until(() => lisp('(buffer-name (window-buffer))').includes('NowSync push'), 'review');
  keys('C-x 1'); // The whole diff fits then.
  await show('emacs-4-review.png');
  keys('RET yes RET');
  await until(() => lisp(`(with-current-buffer "${record}.script.js" nowsync--file-state)`).includes('synced'), 'verified');
  lisp(`(let ((said (current-message))) (switch-to-buffer "${record}.script.js") (delete-other-windows) (set-window-start nil (point-min)) (message "%s" said) nil)`);
  await show('emacs-5-verified.png');
} finally {
  await context?.close();
  emacs?.kill();
  spawnSync(bin, ['stop'], {env, stdio: 'ignore', timeout: 10000});
  rmSync(root, {recursive: true, force: true});
}
