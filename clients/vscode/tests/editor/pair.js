const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { join, relative } = require('node:path');
const vscode = require('vscode');
const { Browser, extensionId } = require('./browser.js');
const { Screen, until } = require('./screen.js');

const { NOWSYNC_TEST_BINARY: bin, NOWSYNC_TEST_SHARED: shared, NOWSYNC_TEST_WINDOW: role } = process.env;
const primary = role === 'primary';
const other = primary ? 'secondary' : 'primary';
let browser;
let screen;

// Each milestone has one writer. Only publish complete values to the other host.
function publish(name, value = true) {
  const path = join(shared, name);
  writeFileSync(path + '.tmp', JSON.stringify(value));
  renameSync(path + '.tmp', path);
}

async function receive(name) {
  const path = join(shared, name);
  await until(name, () => existsSync(path), 30000);
  return JSON.parse(readFileSync(path, 'utf8'));
}

exports.start = async () => {
  screen = await Screen.connect(process.env.NOWSYNC_TEST_USER);
  await until('registered window', async () => await screen.status() === 'NowSync: connected');
  if (primary) {
    await promisify(execFile)(bin, ['host', 'install', '--browser', 'chrome', '--extension-id', extensionId], { timeout: 20000 });
    browser = await Browser.connect(bin);
  }
  publish(role + '-ready', vscode.workspace.workspaceFolders[0].uri.fsPath);
};

exports.stop = async () => {
  screen?.close();
  await browser?.close();
  browser?.check();
};

exports.tests = {
  async 'one open reaches one window and the other cannot refresh over its edit'() {
    assert.equal(await receive(other + '-ready'), vscode.workspace.workspaceFolders[0].uri.fsPath);
    const id = '1'.repeat(32);
    const record = { name: 'Shared', revision: '7', text: 'old' };
    if (primary) {
      browser.records.set(id, record);
      const reply = await browser.open(id);
      assert.equal(reply.route, 'delivered');
      publish('delivered', reply.path);
    }
    const path = await receive('delivered');
    const matches = uri => uri?.scheme === 'file' && relative(uri.fsPath, path) === '';
    const active = () => vscode.window.activeTextEditor?.document;
    // Delivery acknowledges showTextDocument. Neither host opens anything by
    // hand until both have reported what that single browser click did.
    const received = matches(active()?.uri);
    publish(role + '-opened', received);
    assert.notEqual(await receive(other + '-opened'), received);
    if (!received) {
      assert.ok(!vscode.workspace.textDocuments.some(doc => matches(doc.uri)));
      await vscode.window.showTextDocument(vscode.Uri.file(path), { preview: false });
    }
    const doc = active();
    assert.ok(matches(doc.uri) && doc.getText() === 'old' && !doc.isDirty);
    if (received) {
      const editor = vscode.window.activeTextEditor;
      assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'mine ')));
      assert.ok(doc.isDirty);
    }
    publish(role + '-loaded');
    await receive(other + '-loaded');
    const reads = browser?.calls('provider.read').length;
    if (primary) {
      Object.assign(record, { revision: '8', text: 'new' });
      publish('changed');
    }
    await receive('changed');
    if (!received) {
      await vscode.commands.executeCommand('nowsync.refresh');
      assert.ok(!doc.isDirty && doc.getText() === 'old');
      // This window shows the context of a file that it opened by itself, too.
      await until('the context of the file', async () => /^NowSync: acmedev · global · Greeting work · \d+[sm] ago/.test(await screen.status()));
      publish('refreshed');
    }
    await receive('refreshed');
    assert.ok(readFileSync(path, 'utf8') === 'old');
    if (received) assert.ok(doc.isDirty && doc.getText() === 'mine old');
    publish(role + '-preserved');
    await receive(other + '-preserved');
    if (primary) {
      assert.ok(browser.calls('provider.read').length > reads);
      const reply = await browser.open(id);
      assert.equal(reply.state, 'local_changes');
      assert.equal(reply.cause, 'unsaved');
      assert.equal(reply.remoteChanged, true);
      publish('reopened');
    }
    await receive('reopened');
    assert.ok(readFileSync(path, 'utf8') === 'old');
    if (received) assert.ok(active() === doc && doc.isDirty && doc.getText() === 'mine old');
    publish(role + '-checked');
    await receive(other + '-checked');
    if (received) await vscode.commands.executeCommand('workbench.action.files.revert');
  },
};
