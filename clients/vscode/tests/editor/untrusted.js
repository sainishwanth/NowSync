const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { channel } = require('node:diagnostics_channel');
const { contributes } = require('../../package.json');
const vscode = require('vscode');
const { Screen, until } = require('./screen.js');
const launches = channel('child_process');
// The channel can publish before spawnargs is populated.
const children = [];
const count = ({ process: child }) => children.push(child);
const starts = () => children.filter(child => child.spawnfile === process.env.NOWSYNC_TEST_BINARY ||
  /(^|[\\/])nowsync(\.exe)?$/i.test(child.spawnfile)).length;

exports.checkInactive = async (api, attempts) => {
  assert.equal(attempts(), 0);
  for (const { command } of contributes.commands) {
    await assert.rejects(async () => api.commands.executeCommand(command));
  }
  assert.equal(attempts(), 0);
};

let screen;

exports.start = async () => { launches.subscribe(count); screen = await Screen.connect(process.env.NOWSYNC_TEST_USER); };
exports.stop = async () => { launches.unsubscribe(count); screen?.close(); };

exports.tests = {
  async 'an untrusted workspace starts nothing'() {
    assert.equal(vscode.workspace.isTrusted, false);
    // The window says so, which is also the sign that it has started completely.
    await until('restricted mode', async () => (await screen.texts('.statusbar-item')).some(text => text.includes('Restricted Mode')), 40000);
    // VS Code does not even offer the extension, so no later event can activate it.
    assert.equal(vscode.extensions.getExtension('nowsync.nowsync-vscode'), undefined);
    assert.ok(!(await vscode.commands.getCommands()).some(name => name.startsWith('nowsync.')));
    await exports.checkInactive(vscode, starts);
    // Restricted Mode hides the VSIX. Exercise the built entry point independently
    // with the same real workspace so the manifest cannot mask a missing guard.
    const extension = require('../../dist/extension.js');
    const context = { subscriptions: [] };
    try {
      extension.activate(context);
      assert.equal(context.subscriptions.length, 0);
      await exports.checkInactive(vscode, starts);
      assert.ok(!(await vscode.commands.getCommands()).some(name => name.startsWith('nowsync.')));
    } finally {
      extension.deactivate();
      for (const item of context.subscriptions) item.dispose();
    }
    assert.equal(await screen.status(), undefined);
    // Any nowsync process creates this folder first.
    assert.equal(existsSync(process.env.NOWSYNC_ROOT), false);
  },
};
