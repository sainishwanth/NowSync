const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { readFileSync, symlinkSync } = require('node:fs');
const { basename, dirname, join, relative } = require('node:path');
const { promisify } = require('node:util');
const vscode = require('vscode');
const { Browser, extensionId, origin } = require('./browser.js');
const { Screen, until } = require('./screen.js');

const bin = process.env.NOWSYNC_TEST_BINARY;
const rows = '.pane-body .monaco-list-row';
const picks = '.quick-input-widget .monaco-list-row';
const nowsync = async (...args) => (await promisify(execFile)(bin, args, { timeout: 20000 })).stdout;
const run = name => vscode.commands.executeCommand('nowsync.' + name);
const active = () => vscode.window.activeTextEditor?.document;
const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs);

let browser;
let screen;
let records = 0;

const status = text => until('status ' + text, async () => await screen.status() === 'NowSync: ' + text);
const fileStatus = (dirty = false) => until('active record context', async () => {
  const text = await screen.status();
  return /^NowSync: acmedev · global · Greeting work · \d+[sm] ago/.test(text) && text.endsWith(' (differs)') === dirty;
});
// VS Code does not pop up a message that follows several others at once, but lists it.
const note = text => until('notification ' + text, async () => {
  if ((await screen.notes()).some(item => item.includes(text))) return true;
  await vscode.commands.executeCommand('notifications.showList');
  return false;
});

// Every test has a record of its own, so none depends on what another one left.
async function open(name, text) {
  const id = (++records).toString(16).padStart(32, '1');
  const record = { name, revision: '7', text };
  browser.records.set(id, record);
  const reply = await browser.open(id);
  assert.equal(reply.route, 'delivered');
  await until('the projected file', () => active() && relative(active().uri.fsPath, reply.path) === '');
  return { id, record, path: reply.path, reply, doc: active() };
}

// Puts text in front of the first line and leaves it unsaved.
async function type(doc, text) {
  const editor = await vscode.window.showTextDocument(doc);
  assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), text)));
  assert.equal(doc.isDirty, true);
}

async function edited(name) {
  const file = await open(name, 'old');
  await type(file.doc, 'mine ');
  await file.doc.save();
  return file;
}

// Starts a push and waits for its question. The command only ends after the answer.
async function push() {
  await vscode.commands.executeCommand('notifications.clearAll');
  const running = run('push');
  await until('the review', async () => (await screen.rows()).some(row => row.startsWith('Push to ')) && await screen.picking());
  return { running };
}

exports.start = async () => {
  await nowsync('host', 'install', '--browser', 'chrome', '--extension-id', extensionId);
  await nowsync('push', 'enable', origin, '--yes');
  screen = await Screen.connect(process.env.NOWSYNC_TEST_USER);
  browser = await Browser.connect(bin);
};

exports.stop = async () => {
  screen?.close();
  await browser?.close();
  browser?.check();
};

exports.tests = {
  async 'activates by itself and connects'() {
    assert.equal(vscode.version, require('../../package.json').engines.vscode.slice(1));
    assert.equal(vscode.workspace.isTrusted, true);
    await until('activation', () => vscode.extensions.getExtension('nowsync.nowsync-vscode').isActive);
    await status('connected');
  },

  async 'opens a file from the service'() {
    const { reply, path, doc } = await open('Open', '// 字\r\ntwo');
    assert.equal(reply.route, 'delivered');
    assert.equal(relative(doc.uri.fsPath, path), '');
    assert.equal(doc.getText(), '// 字\r\ntwo');
    assert.equal(doc.languageId, 'javascript');
    assert.equal(doc.isDirty, false);
    assert.equal(readFileSync(path, 'utf8'), '// 字\r\ntwo');
    await fileStatus();
  },

  async 'a refresh reloads a file without unsaved text'() {
    const { record, path, doc } = await open('Clean', 'old');
    Object.assign(record, { revision: '8', text: '// 字\r\nnew' });
    await run('refresh');
    assert.equal(doc.getText(), '// 字\r\nnew');
    assert.equal(doc.isDirty, false);
    assert.equal(readFileSync(path, 'utf8'), '// 字\r\nnew');
  },

  async 'a refresh never reloads a file with unsaved text'() {
    const { record, path, doc } = await open('Dirty', 'old');
    await type(doc, 'mine ');
    Object.assign(record, { revision: '8', text: 'new' });
    await run('refresh');
    await note('kept your unsaved changes');
    // The same from outside the editor.
    await assert.rejects(nowsync('refresh', path, '--json'), error => {
      if (error.code !== 1) return false;
      const result = JSON.parse(error.stdout);
      return result.state === 'local_changes' && result.cause === 'unsaved';
    });
    assert.equal(doc.getText(), 'mine old');
    assert.equal(doc.isDirty, true);
    assert.equal(readFileSync(path, 'utf8'), 'old');
    await fileStatus(true);
    await doc.save();
  },

  async 'unsaved text of a file opened through a link is kept'() {
    // Links need a permission on Windows.
    if (process.platform === 'win32') return;
    const { record, path } = await open('Linked', 'old');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const link = join(dirname(process.env.NOWSYNC_TEST_USER), 'link');
    symlinkSync(dirname(path), link);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(join(link, basename(path))));
    await type(doc, 'mine ');
    await fileStatus(true);
    Object.assign(record, { revision: '8', text: 'new' });
    await assert.rejects(nowsync('refresh', path, '--json'), error => error.code === 1 && JSON.parse(error.stdout).cause === 'unsaved');
    assert.equal(doc.getText(), 'mine old');
    assert.equal(readFileSync(path, 'utf8'), 'old');
    await doc.save();
  },

  async 'compared texts close without asking to be saved'() {
    const { record } = await edited('Compared');
    Object.assign(record, { revision: '8', text: 'new' });
    await run('compare');
    const compared = await until('a diff tab', () => tab()?.input instanceof vscode.TabInputTextDiff && tab());
    assert.ok(compared.input instanceof vscode.TabInputTextDiff);
    const shown = [compared.input.original, compared.input.modified]
      .map(uri => vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString()));
    assert.deepEqual(shown.map(doc => doc.getText()), ['mine old', 'new']);
    // Typing into them does not make them unsaved either.
    await vscode.commands.executeCommand('type', { text: 'typed' });
    assert.deepEqual(shown.map(doc => [doc.getText(), doc.isDirty]), [['mine old', false], ['new', false]]);
    assert.equal(tab().isDirty, false);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await until('the closed tab', () => !tabs().some(item => item.input instanceof vscode.TabInputTextDiff));
    assert.deepEqual(await screen.dialogs(), []);
  },

  async 'finds a script by name and opens it in this window'() {
    const id = 'f'.repeat(32);
    browser.records.set(id, { name: 'FindMe $(alert) Util', revision: '3', text: 'found' });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('notifications.clearAll');
    const running = run('find');
    await until('the search box', () => screen.picking());
    await screen.send('Input.insertText', { text: 'findme' });
    assert.equal(browser.calls('provider.find').length, 0, 'typing alone must not search');
    await screen.press('Enter', 13);
    await until('the match', async () => (await screen.rows()).some(row => row.startsWith('FindMe <U+0024>(alert) Util')) && await screen.picking());
    await screen.press('Enter', 13);
    await running;
    assert.equal(active().getText(), 'found');
    assert.match(active().uri.fsPath, /sys_script_include/);
    await note('sp_widget');
    assert.deepEqual(browser.calls('provider.find'), [{ origin, text: 'findme' }]);
    await vscode.commands.executeCommand('notifications.clearAll');
  },

  async 'both trees show what the service has'() {
    const { path } = await open('Listed', 'old');
    await vscode.commands.executeCommand('workbench.view.extension.nowsync');
    for (const folder of ['acmedev', 'global', 'sys_script_include']) await screen.click(rows, folder);
    await until('the file in the tree', async () => (await screen.texts(rows)).includes('Listed.script.js'));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await screen.click(rows, 'Listed.script.js');
    await until('the file from the tree', () => active() && relative(active().uri.fsPath, path) === '');

    // A cancelled push stays in the list. The file has its text, so the service may end the job.
    await type(active(), 'mine ');
    await active().save();
    const { running } = await push();
    await screen.press('Escape', 27);
    await running;
    // The name and the state are separate elements, without a space between them.
    const job = await until('the job', async () => (await screen.texts(rows)).find(text => /^Listed ?(held|discarded), sys_script_include\.script$/.test(text)));
    await screen.click(rows, job);
    await until('its details', async () => (await screen.texts(rows)).includes('Update set: Greeting work (in progress)'));
  },

  async 'a cancelled push sends nothing'() {
    const { doc } = await edited('Cancelled');
    for (const cancel of [() => screen.press('Escape', 27), () => screen.click(picks, 'Cancel')]) {
      await vscode.window.showTextDocument(doc);
      const { running } = await push();
      await cancel();
      await running;
      await note('Push cancelled');
      assert.deepEqual(browser.calls('provider.update'), []);
    }
  },

  async 'a confirmed push sends the saved text exactly once'() {
    const { id, record, doc } = await edited('Confirmed');
    const { running } = await push();
    const shown = (await screen.rows()).join('\n');
    for (const part of [origin, 'Confirmed', 'Dev Example', 'Greeting work', 'Revision: 7']) assert.ok(shown.includes(part), part);
    await screen.click(picks, 'Push to ' + origin);
    await running;
    await note('Verified');
    const sent = () => browser.calls('provider.update').map(call => [call.recordId, call.text, call.revision]);
    assert.deepEqual(sent(), [[id, 'mine old', '7']]);
    assert.equal(record.text, 'mine old');
    // Neither a new connection nor a second push sends it again.
    await run('reconnect');
    await vscode.window.showTextDocument(doc);
    await fileStatus();
    await run('push');
    await note('no changes to push');
    assert.equal(sent().length, 1);
  },

  async 'a push after another field of the record changed says so'() {
    const { id, record } = await edited('Moved');
    record.revision = '9';
    const { running } = await push();
    const line = 'The record changed: revision 7, now 9. This field on the instance matches your base exactly.';
    assert.ok((await screen.rows()).some(row => row.includes(line)), 'the line');
    await screen.click(picks, 'Push to ' + origin);
    await running;
    await note('Verified');
    assert.deepEqual(browser.calls('provider.update').filter(call => call.recordId === id).map(call => [call.text, call.revision]), [['mine old', '9']]);
  },

  async 'Save As creates an untracked copy that cannot be pushed'() {
    const { doc, path, record } = await open('Original', 'old');
    await fileStatus();
    const copy = join(dirname(path), 'Copy.script.js');
    const jobs = await nowsync('jobs', '--json');
    const updates = browser.calls('provider.update').length;
    await type(doc, 'copy ');
    const saving = vscode.commands.executeCommand('workbench.action.files.saveAs');
    // The simple file dialog is a QuickInput. Keep its platform-specific directory.
    await until('Save As filename', () => screen.page(filename => {
      const input = document.activeElement;
      if (!(input instanceof HTMLInputElement) || !input.closest('.quick-input-widget') ||
          !input.value.endsWith(filename)) return false;
      input.setSelectionRange(input.value.length - filename.length, input.value.length);
      return true;
    }, basename(path)));
    await screen.send('Input.insertText', { text: 'Copy.script.js' });
    await screen.press('Enter', 13);
    await saving;
    await until('saved copy', () => active() && relative(active().uri.fsPath, copy) === '' && !active().isDirty);
    assert.ok(readFileSync(copy, 'utf8') === 'copy old');
    assert.ok(readFileSync(path, 'utf8') === 'old');
    await status('connected');
    for (const command of ['info', 'push']) {
      await vscode.commands.executeCommand('notifications.clearAll');
      await until('cleared notifications', async () => !(await screen.notes()).length);
      await run(command);
      await note('does not belong to a ServiceNow record');
    }
    assert.ok(await nowsync('jobs', '--json') === jobs);
    assert.equal(browser.calls('provider.update').length, updates);
    assert.ok(record.text === 'old');
    await vscode.window.showTextDocument(vscode.Uri.file(path));
    await fileStatus();
  },

  async 'Save All sends nothing'() {
    const files = [await open('First', 'old'), await open('Second', 'old')];
    const jobs = await nowsync('jobs', '--json');
    const before = browser.seen.length;
    for (const { doc } of files) await type(doc, 'mine ');
    await vscode.commands.executeCommand('workbench.action.files.saveAll');
    for (const { doc, path } of files) {
      assert.equal(doc.isDirty, false);
      assert.equal(readFileSync(path, 'utf8'), 'mine old');
    }
    // This question passes the same connection, so anything that saving sent has arrived before it.
    await run('info');
    await note('Second');
    assert.equal(browser.seen.length, before);
    assert.equal(await nowsync('jobs', '--json'), jobs);
  },

  async 'reconnects after the service was stopped'() {
    const { doc } = await open('Again', 'old');
    await nowsync('stop');
    await browser.ended;
    await status('not connected');
    await type(doc, 'mine ');
    await run('reconnect');
    await status('acmedev · browser not connected (differs)');
    assert.equal(doc.getText(), 'mine old');
    await doc.save();
    browser.check();
    browser = await Browser.connect(bin);
    const { path, reply } = await open('After', 'text');
    assert.equal(reply.route, 'delivered');
    assert.equal(relative(active().uri.fsPath, path), '');
  },
};
