// A browser that is signed in to a fictional instance. It talks to the real service through the native host.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
const origin = 'https://acmedev.service-now.com';
const table = 'sys_script_include';
const user = { id: '2'.repeat(32), name: 'Dev Example' };
const scope = { id: 'global', name: 'global' };
const identity = { origin, production: false, user, scope, updateSet: { id: '3'.repeat(32), name: 'Greeting work', state: 'in progress', isDefault: false } };
const changed = { updatedOn: '2026-01-02 03:04:05', updatedBy: 'dev.example' };

class Browser {
  records = new Map(); // recordId to { name, revision, text, entries }
  seen = []; // every request of the service
  problems = [];
  waiting = new Map();
  serial = 0;
  input = Buffer.alloc(0);

  static async connect(bin) {
    const browser = new Browser();
    browser.contract = await import('../../../browser/tests/contract.mjs');
    browser.child = spawn(bin, [`chrome-extension://${extensionId}/`, '--parent-window=0'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    browser.child.stdin.on('error', () => {});
    browser.child.stdout.on('data', chunk => browser.feed(chunk));
    browser.ended = new Promise(resolve => {
      const end = () => {
        for (const { no } of browser.waiting.values()) no(new Error('the native host ended'));
        browser.waiting.clear();
        resolve();
      };
      browser.child.on('error', end);
      browser.child.on('exit', end);
    });
    const wanted = ['provider.register', 'provider.identity', 'provider.read', 'provider.update', 'provider.capture', 'provider.find', 'field.open'];
    try {
      await browser.ask('session.hello', { major: 1, minor: 1, kind: 'browser', clientId: 'fake', wanted: wanted.map(name => ({ name, version: 1 })) });
      await browser.ask('provider.register', identity);
      return browser;
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  close() {
    this.child.kill();
    return this.ended;
  }

  ask(method, params) {
    const id = ++this.serial;
    return new Promise((yes, no) => {
      this.waiting.set(id, { method, yes, no });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  // As a click on "Open in VS Code" for a saved record.
  open(recordId) {
    return this.ask('field.open', { origin, table, recordId, field: 'script', preferredEditor: 'vscode' });
  }

  calls(method) { return this.seen.filter(item => item.method === method).map(item => item.params); }

  // Native messages have their length in front, in the byte order of the computer.
  send(message) {
    const body = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    this.child.stdin.write(Buffer.concat([head, body]));
  }

  feed(chunk) {
    this.input = Buffer.concat([this.input, chunk]);
    while (this.input.length >= 4 && this.input.length >= 4 + this.input.readUInt32LE()) {
      const end = 4 + this.input.readUInt32LE();
      const message = JSON.parse(this.input.subarray(4, end));
      this.input = this.input.subarray(end);
      if (message.method) this.answer(message);
      else this.settle(message);
    }
  }

  settle(message) {
    const { method, yes, no } = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (!this.contract.validReply(message, method)) this.problems.push('the reply to ' + method);
    if (message.error) no(new Error(`${method}: ${message.error.data?.outcome}`));
    else yes(message.result);
  }

  answer(message) {
    if (!this.contract.validRequest(message)) this.problems.push(message.method);
    this.seen.push(message);
    const reply = { jsonrpc: '2.0', id: message.id, result: this[message.method](message.params) };
    if (!this.contract.validReply(reply, message.method)) this.problems.push('our reply to ' + message.method);
    this.send(reply);
  }

  'provider.identity'() { return identity; }

  'provider.read'({ recordId }) {
    const { name, revision, text } = this.records.get(recordId);
    return { origin, table, recordId, userId: user.id, name, revision, scope, fields: [{ field: 'script', access: 'present', text }] };
  }

  // Only Script Includes have records here. One table is refused, as for a user without admin.
  'provider.find'({ text }) {
    const matches = [...this.records].filter(([, record]) => record.name.toLowerCase().includes(text.toLowerCase()))
      .map(([recordId, { name }]) => ({ table, recordId, kind: 'Script Include', name, scope: 'global' }));
    return { origin, userId: user.id, matches, searched: [table], denied: ['sp_widget'], missing: [], more: [], hidden: [], unsearched: [] };
  }

  'provider.update'({ recordId, text, updateSetId }) {
    const record = this.records.get(recordId);
    Object.assign(record, {
      text, revision: String(Number(record.revision) + 1),
      entries: [{ id: '5'.repeat(32), updateSetId, revision: '1', ...changed }],
    });
    return { origin, table, recordId, revision: record.revision, ...changed };
  }

  'provider.capture'({ recordId }) {
    return { origin, table, recordId, entries: this.records.get(recordId).entries ?? [] };
  }

  check() { assert.deepEqual(this.problems, [], 'a message did not match the contract'); }
}

module.exports = { Browser, extensionId, origin };
