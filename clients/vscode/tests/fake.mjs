// A small stand-in for the vscode module and for the `nowsync connect` child process.
// Every message in both directions is checked against contracts/v1/schema.json.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validReply, validRequest } from '../../browser/tests/contract.mjs';

const require = createRequire(import.meta.url);
const entry = require.resolve('../dist/extension.js');
const dist = entry.slice(0, -'extension.js'.length);

export const origin = 'https://acmedev.service-now.com';
export const recordId = '1'.repeat(32);
export const user = { id: '2'.repeat(32), name: 'Dev Example' };
export const scope = { id: 'global', name: 'Global' };
export const updateSet = { id: '3'.repeat(32), name: 'Greeting work', state: 'in progress' };
export const root = '/ws';
export const greeting = root + '/acmedev/global/sys_script_include/Greeting.script.js';
export const other = root + '/acmedev/global/sys_script_include/Other.script.js';

export const openRequest = (path = greeting, more = {}) => ({
  openId: '1', handle: '1', path, origin, table: 'sys_script_include', recordId, field: 'script',
  name: 'Greeting', revision: '7', localChanges: false, production: false, ...more,
});
export const job = (more = {}) => ({
  jobId: '5', state: 'staged', origin, table: 'sys_script_include', recordId, field: 'script', name: 'Greeting', path: greeting,
  baseRevision: '7', createdAt: '2026-01-02T03:04:05Z', updatedAt: '2026-01-02T03:04:06Z', problems: [], user, scope, updateSet, ...more,
});
export const refuse = outcome => { throw Object.assign(new Error(outcome), { outcome }); };

export async function until(condition) {
  // Nothing here waits for real time, so a bounded number of turns is enough.
  for (let turn = 0; !condition(); turn++) {
    assert.ok(turn < 10000, 'the expected state was never reached: ' + condition);
    await new Promise(setImmediate);
  }
}

class Uri {
  constructor(scheme, path, query = '') { Object.assign(this, { scheme, path, query }); }
  static file(path) { return new Uri('file', path); }
  static parse(text) { const [, scheme, path, query] = text.match(/^([a-z]+):([^?]*)(?:\?(.*))?$/); return Object.defineProperty(new Uri(scheme, path, query && decodeURIComponent(query)), 'toString', { value: () => text }); }
  static from(parts) { return new Uri(parts.scheme, parts.path, parts.query); }
  static joinPath(base, ...parts) { return new Uri(base.scheme, [base.path, ...parts].join('/'), base.query); }
  get fsPath() { return this.path; }
  toString() { return this.scheme + ':' + this.path + (this.query ? '?' + this.query : ''); }
}
class Emitter {
  listeners = new Set();
  event = listener => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
  fire(value) { for (const listener of [...this.listeners]) listener(value); }
  dispose() { this.listeners.clear(); }
}
class TreeItem { constructor(label, collapsibleState) { Object.assign(this, { label, collapsibleState }); } }
class Range { constructor(line, from, toLine, to) { Object.assign(this, { line, from, toLine, to }); } }
class DocumentLink { constructor(range, target) { Object.assign(this, { range, target }); } }
class ThemeIcon { constructor(id) { this.id = id; } }
class TabInputText { constructor(uri) { this.uri = uri; } }
class TabInputTextDiff { constructor(original, modified) { Object.assign(this, { original, modified }); } }

// One nowsync process. `answers` maps a method to its result, or to a function that makes or refuses it.
class Service extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  sent = [];
  replies = new Map();
  serial = 0;
  killed = false;

  constructor(answers) {
    super();
    this.answers = answers;
    this.stdin = Object.assign(new EventEmitter(), { write: line => { void this.receive(JSON.parse(line)); return true; } });
  }
  kill() { this.killed = true; }
  exit() { this.emit('exit', 0); }
  say(message) { this.stdout.emit('data', Buffer.from(JSON.stringify(message) + '\n')); }
  calls(method) { return this.sent.filter(m => m.method === method).map(m => m.params); }

  // A request from the service to the editor.
  ask(method, params) {
    const id = 's' + ++this.serial;
    const message = { jsonrpc: '2.0', id, method, params };
    assert.ok(validRequest(message), 'the fake service sent an invalid ' + method);
    return new Promise(resolve => {
      this.replies.set(id, reply => { assert.ok(validReply(reply, method), 'invalid reply to ' + method); resolve(reply); });
      this.say(message);
    });
  }

  async receive(message) {
    if (!message.method) { this.replies.get(message.id)?.(message); return; }
    this.sent.push(message);
    const reply = { jsonrpc: '2.0', id: message.id };
    if (!validRequest(message)) this.invalid = message.method;
    try {
      const answer = this.answers[message.method] ?? (() => refuse('unsupported'));
      reply.result = structuredClone(typeof answer === 'function' ? await answer(message.params, this) : answer);
    } catch (error) {
      reply.error = { code: -32000, message: error.outcome ?? 'internal_error', data: { outcome: error.outcome ?? 'internal_error' } };
    }
    if (!validReply(reply, message.method)) this.invalid = 'the reply to ' + message.method;
    // The real process answers on a later turn.
    setImmediate(() => { if (!this.killed) this.say(reply); });
  }
}

const greets = {
  'session.hello': params => ({ major: 1, minor: 1, enabled: params.wanted, disabled: [] }),
  'editor.register': { sessionId: 'e1', workspaceRoot: root, cursor: 0 },
  'job.list': { jobs: [] },
};

let current;
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? current.api : load.call(this, request, ...rest);
};
const realSpawn = childProcess.spawn;

// The only program in PATH. It is looked up, but a Service runs in its place.
const bin = mkdtempSync(join(tmpdir(), 'ns-'));
export const installed = join(bin, process.platform === 'win32' ? 'nowsync.exe' : 'nowsync');
writeFileSync(installed, '', { mode: 0o755 });
process.on('exit', () => rmSync(bin, { recursive: true, force: true }));

export async function launch(t, { answers = {}, files = {}, folders = {}, trusted = true, setting = {}, connect = true, path = bin } = {}) {
  const services = [];
  const world = {
    // What is on disk. A document keeps its own text until it is reverted.
    files: { [greeting]: 'local text', [other]: 'other text', ...files },
    answers: { ...greets, ...answers },
    messages: [], ran: [], tabs: [], documents: [], spawned: [], contexts: {}, trees: {}, bar: undefined,
    // Scripted choices, used in order. An unexpected question fails the test.
    picks: [], buttons: {},
    services, get service() { return services.at(-1); },
  };
  const commands = new Map(), providers = new Map();
  const events = Object.fromEntries(['active', 'change', 'save', 'close', 'tabs'].map(name => [name, new Emitter()]));

  const message = kind => async (text, ...rest) => {
    const buttons = rest.filter(item => typeof item === 'string');
    world.messages.push({ kind, text, buttons });
    // A notification that nobody looks at stays open.
    if (buttons.some(button => world.buttons[button] === 'ignored')) return new Promise(() => {});
    return buttons.find(button => world.buttons[button]);
  };
  const read = async uri => {
    if (uri.scheme === 'file') {
      if (!(uri.path in world.files)) throw new Error('no such file');
      return world.files[uri.path];
    }
    return providers.get(uri.scheme).provideTextDocumentContent(uri);
  };
  const openDocument = async target => {
    if (!(target instanceof Uri)) {
      // As in the editor: content without a file is an unsaved document.
      const doc = { uri: new Uri('untitled', 'Untitled-' + world.documents.length), isDirty: true, isUntitled: true, text: target.content, getText() { return this.text; } };
      world.documents.push(doc);
      return doc;
    }
    const open = world.documents.find(doc => doc.uri.toString() === target.toString());
    if (open) return open;
    const doc = { uri: target, isDirty: false, isUntitled: false, text: await read(target), getText() { return this.text; } };
    world.documents.push(doc);
    return doc;
  };
  const show = async target => {
    const doc = target instanceof Uri ? await openDocument(target) : target;
    api.window.activeTextEditor = { document: doc };
    events.active.fire(api.window.activeTextEditor);
    return api.window.activeTextEditor;
  };
  const addTab = input => { const tab = { input }; world.tabs.push(tab); return tab; };
  const builtin = {
    setContext: (key, value) => { world.contexts[key] = value; },
    'workbench.action.files.revert': async () => {
      const doc = api.window.activeTextEditor.document;
      Object.assign(doc, { text: await read(doc.uri), isDirty: false });
    },
    'vscode.diff': async (left, right, title) => {
      const [a, b] = [await openDocument(left), await openDocument(right)];
      addTab(new TabInputTextDiff(left, right));
      world.diffs.push({ title, left: a.text, right: b.text });
      await show(b);
    },
    'vscode.openFolder': () => {}, 'workbench.action.openSettings': () => {},
  };
  world.diffs = [];

  const api = {
    env: {
      clipboard: { writeText: async value => { world.clipboard = value; } },
      openExternal: async uri => { world.external = uri.toString(); return true; },
    },
    ThemeColor: class { constructor(id) { this.id = id; } },
    Uri, Range, DocumentLink, EventEmitter: Emitter, TreeItem, ThemeIcon, TabInputText, TabInputTextDiff,
    StatusBarAlignment: { Left: 1 }, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 }, ProgressLocation: { Notification: 15 },
    window: {
      activeTextEditor: undefined,
      createStatusBarItem: () => (world.bar = { text: '', show() {}, dispose() {} }),
      showInformationMessage: message('info'), showWarningMessage: message('warning'), showErrorMessage: message('error'),
      showTextDocument: async target => {
        const editor = await show(target);
        addTab(new TabInputText(editor.document.uri));
        return editor;
      },
      showQuickPick: async (items, options) => {
        assert.ok(world.picks.length, 'an unexpected choice was offered');
        return world.picks.shift()(await items, options);
      },
      withProgress: (_options, task) => task({ report() {} }),
      registerTreeDataProvider: (id, provider) => { world.trees[id] = provider; return { dispose() {} }; },
      onDidChangeActiveTextEditor: events.active.event,
      tabGroups: { onDidChangeTabs: events.tabs.event, get all() { return [{ tabs: world.tabs }]; } },
    },
    workspace: {
      isTrusted: trusted,
      workspaceFolders: undefined,
      get textDocuments() { return world.documents; },
      getConfiguration: () => ({ inspect: () => ({ defaultValue: 'nowsync', ...setting }) }),
      openTextDocument: openDocument,
      registerTextDocumentContentProvider: (scheme, provider) => { providers.set(scheme, provider); return { dispose: () => providers.delete(scheme) }; },
      onDidChangeTextDocument: events.change.event, onDidSaveTextDocument: events.save.event,
      fs: {
        readDirectory: async uri => {
          world.listed.push(uri.path);
          if (!folders[uri.path]) throw new Error('FileNotFound');
          return folders[uri.path];
        },
      },
    },
    languages: {
      registerDocumentLinkProvider: (selector, provider) => { world.linkers.push({ selector, provider }); return { dispose() {} }; },
    },
    commands: {
      registerCommand: (name, run) => { commands.set(name, run); return { dispose: () => commands.delete(name) }; },
      executeCommand: async (name, ...args) => {
        world.ran.push(name);
        const run = commands.get(name) ?? builtin[name];
        assert.ok(run, 'unknown command ' + name);
        return run(...args);
      },
    },
  };
  world.listed = [];
  world.linkers = [];
  Object.assign(world, {
    api, commands, providers,
    run: (name, ...args) => api.commands.executeCommand(name, ...args),
    open: path => show(Uri.file(path)),
    // The links that the editor would underline in a document, with the text under each.
    links(document) {
      const providers = world.linkers.filter(item => item.selector.scheme === document.uri.scheme);
      return providers.flatMap(item => item.provider.provideDocumentLinks(document)).map(({ range, target }) =>
        ({ text: document.text.split('\n')[range.line].slice(range.from, range.to), target }));
    },
    // Follows a link as the editor does: the query of a command link holds its arguments.
    follow({ target }) {
      assert.equal(target.scheme, 'command');
      return api.commands.executeCommand(target.path, ...JSON.parse(target.query));
    },
    type(path, text) {
      const doc = world.documents.find(item => item.uri.path === path);
      Object.assign(doc, { text, isDirty: true });
      events.change.fire({ document: doc });
    },
    save(path) {
      const doc = world.documents.find(item => item.uri.path === path);
      world.files[path] = doc.text;
      doc.isDirty = false;
      events.save.fire(doc);
    },
    closeTabs() { const closed = world.tabs.splice(0); events.tabs.fire({ opened: [], changed: [], closed }); },
    said: kind => world.messages.filter(item => !kind || item.kind === kind).map(item => item.text),
  });

  current = world;
  const realPath = process.env.PATH;
  process.env.PATH = path;
  childProcess.spawn = (program, args, options) => {
    world.spawned.push({ program, args, options });
    const service = new Service(world.answers);
    services.push(service);
    return service;
  };
  for (const file of Object.keys(require.cache)) if (file.startsWith(dist)) delete require.cache[file];
  const extension = require(entry);
  const context = { subscriptions: [] };
  t.after(() => {
    extension.deactivate();
    for (const item of context.subscriptions) item.dispose();
    childProcess.spawn = realSpawn;
    process.env.PATH = realPath;
    for (const service of services) assert.equal(service.invalid, undefined, 'a message did not match the contract');
  });
  extension.activate(context);
  if (connect && trusted) await until(() => world.contexts['nowsync.connected'] === true);
  return world;
}
