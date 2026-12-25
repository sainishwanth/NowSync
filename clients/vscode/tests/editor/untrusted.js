const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const vscode = require('vscode');
const { Screen, until } = require('./screen.js');

let screen;

exports.start = async () => { screen = await Screen.connect(process.env.NOWSYNC_TEST_USER); };
exports.stop = async () => screen?.close();

exports.tests = {
  async 'an untrusted workspace starts nothing'() {
    assert.equal(vscode.workspace.isTrusted, false);
    // The window says so, which is also the sign that it has started completely.
    await until('restricted mode', async () => (await screen.texts('.statusbar-item')).some(text => text.includes('Restricted Mode')), 40000);
    // VS Code does not even offer the extension, so no later event can activate it.
    assert.equal(vscode.extensions.getExtension('nowsync.nowsync-vscode'), undefined);
    assert.ok(!(await vscode.commands.getCommands()).some(name => name.startsWith('nowsync.')));
    await assert.rejects(async () => vscode.commands.executeCommand('nowsync.reconnect'));
    assert.equal(await screen.status(), undefined);
    // Any nowsync process creates this folder first.
    assert.equal(existsSync(process.env.NOWSYNC_ROOT), false);
  },
};
