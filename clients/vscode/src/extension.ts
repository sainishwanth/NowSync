import { relative, isAbsolute, sep } from 'path';
import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { editorHandlers, greet, type OpenRequest } from './client';
import { describe, lastKnown, type EditorContext } from './context';
import { offerResolve, resolveActive } from './conflict';
import type { Difference, EntryTarget, Resolved } from './contract';
import { binaryPath, fileState, realFile, reloadPath, sameFile, workspaceOverrode } from './decisions';
import { outcomeOf, plain } from './messages';
import { findProgram } from './program';
import { push, reconcile } from './push';
import { history, report } from './reading';
import { find } from './find';
import { openEntry, review } from './review';
import { Peer } from './rpc';
import { activeFile, fail, say, wait, type Session } from './session';
import { FilesTree, JobsTree, type JobNode } from './trees';
import { Versions } from './versions';

// By the path that the service named, with the real path at that time.
const tracked = new Map<string, { request: OpenRequest; real: string | undefined }>();
// Origins that a browser last called production. Only a connected browser can take that back.
const production = new Set<string>();
function reported(origin: string, flag: boolean) {
  if (flag) production.add(origin); else production.delete(origin);
}
const versions = new Versions();
// The peer exists from the start of the process, the link only after the greeting.
let current: Peer | undefined;
let link: { peer: Peer; enabled: Set<string> } | undefined;
let child: ChildProcessWithoutNullStreams | undefined;
let root = '';
let generation = 0;
const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

const session: Session = {
  async ask<T>(method: string, params: unknown, ms: number) {
    if (!link) throw Object.assign(new Error('disconnected'), { outcome: 'disconnected' });
    if (!link.enabled.has(method)) throw Object.assign(new Error('unsupported'), { outcome: 'unsupported' });
    return await link.peer.request(method, params, ms) as T;
  },
  connection: () => link,
  record,
  open,
  async settle(path) {
    const known = record(path);
    if (known) {
      const now = await session.ask<Resolved>('workspace.resolve', { path }, wait.quick);
      known.revision = now.revision;
      known.localChanges = now.state !== 'synced';
    }
    paint();
  },
  reload,
  versions,
};
const files = new FilesTree(() => link ? root : '');
const jobs = new JobsTree(session);

export function activate(context: vscode.ExtensionContext) {
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage('NowSync stays off in an untrusted workspace.');
    return;
  }
  bar.show();
  paint();
  const command = (name: string, run: (node?: JobNode) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand('nowsync.' + name, async node => { try { await run(node); } catch (e) { fail(e); } }));
  context.subscriptions.push(bar, ...versions.register(),
    vscode.window.registerTreeDataProvider('nowsync.files', files), vscode.window.registerTreeDataProvider('nowsync.jobs', jobs));
  command('refresh', refresh);
  command('compare', compare);
  command('actions', actions);
  const clock = setInterval(() => { if (snapshot?.value.connected) paint(); }, 1000);
  context.subscriptions.push({ dispose: () => clearInterval(clock) });
  command('push', () => push(session));
  command('conflict', () => resolveActive(session));
  command('history', () => history(session));
  command('report', () => report(session));
  command('find', () => find(session));
  command('review', () => review(session));
  // Not in the command list: only the links of a review run it.
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.openEntry', async (target: EntryTarget) => { try { await openEntry(session, target); } catch (e) { fail(e); } }));
  command('reconcile', node => reconcile(session, node && 'job' in node ? node.job : undefined));
  command('refreshViews', () => { files.refresh(); jobs.refresh(); });
  command('info', info);
  command('openBrowser', () => recordAction('browser'));
  command('copyLink', () => recordAction('link'));
  command('copySysId', () => recordAction('id'));
  command('reconnect', start);
  command('workspace', () => root && vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), { forceNewWindow: false }));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(resolveActiveFile));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document.uri.scheme === 'file' && record(event.document.uri.fsPath)) paint();
  }));
  // Saving, Save All and autosave all end here. They only change what the status bar says.
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => {
    const saved = record(doc.uri.fsPath);
    if (saved) saved.localChanges = true;
    paint();
  }));
  void start().catch(fail);
}

export function deactivate() {
  generation++;
  current?.close();
  child?.kill();
}

function record(path: string): OpenRequest | undefined {
  const named = tracked.get(path);
  if (named || !tracked.size) return named?.request;
  // Runs while the user types, so the disk is asked about this one path only.
  const real = realFile(path);
  return real === undefined ? undefined : [...tracked.values()].find(item => item.real === real)?.request;
}

function setting() {
  const inspected = vscode.workspace.getConfiguration().inspect<string>('nowsync.binary') ?? {};
  if (workspaceOverrode(inspected)) {
    void vscode.window.showWarningMessage('NowSync ignored a workspace setting for the program path. Set nowsync.binary for this computer.');
  }
  return binaryPath(inspected);
}

function connected(next: typeof link) {
  link = next;
  selection++;
  snapshot = undefined;
  if (next) void resolveActiveFile();
  void vscode.commands.executeCommand('setContext', 'nowsync.connected', next != null);
  paint();
  files.refresh();
  jobs.refresh();
}

async function start() {
  const mine = ++generation;
  current?.close();
  child?.kill();
  connected(undefined);
  const name = setting();
  const program = findProgram(name);
  if (!program) return missing(`${name} was not found in PATH. Set nowsync.binary to the full path of the program.`);
  const failed = `NowSync cannot start ${program}.`;
  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(program, ['connect'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    return missing(failed);
  }
  child = proc;
  let stderr = '';
  let started = true;
  const decode = new StringDecoder('utf8');
  const peer = new Peer(line => proc.stdin.write(line), editorHandlers({
    open: request => open(request),
    state: path => fileState(openFiles().map(doc => ({ path: doc.uri.fsPath, dirty: doc.isDirty })), path),
    // The list is read again, so a missed or repeated event does no harm.
    jobChanged: () => jobs.refresh(),
    contextChanged: origin => {
      if (mine === generation && selected()?.origin === origin) void readContext(origin);
    },
  }));
  current = peer;
  // An 'error' event without a listener would stop the whole extension host.
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-400); });
  proc.stdout.on('data', (chunk: Buffer) => peer.feed(decode.write(chunk)));
  proc.on('error', () => {
    started = false;
    peer.close();
    if (mine === generation) missing(failed);
  });
  proc.on('exit', () => {
    peer.close();
    if (mine === generation) connected(undefined);
  });
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  let hello;
  try {
    hello = await greet(peer, folder);
  } catch (error) {
    peer.close();
    proc.kill();
    // A newer start, or the program that could not run, has its own message.
    if (mine !== generation || !started) return;
    throw error;
  }
  if (mine !== generation) return;
  // Files stay known while the connection is away, but only for the same workspace.
  if (root !== hello.root) tracked.clear();
  root = hello.root;
  connected({ peer, enabled: hello.enabled });
  if (stderr.trim()) void vscode.window.showWarningMessage('NowSync: ' + stderr.trim().split('\n').pop());
}

function missing(text: string) {
  connected(undefined);
  void vscode.window.showErrorMessage(text, 'Open settings').then(choice => {
    if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'nowsync.binary');
  });
}

function openFiles(): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file');
}

async function open(request: OpenRequest): Promise<{ opened: boolean }> {
  // A file can be open under several paths. The one with unsaved text comes first.
  const existing = openFiles().filter(doc => sameFile(doc.uri.fsPath, request.path));
  const doc = existing.find(doc => doc.isDirty) ?? existing[0] ?? await vscode.workspace.openTextDocument(vscode.Uri.file(request.path));
  await vscode.window.showTextDocument(doc, { preview: false });
  tracked.set(request.path, { request, real: realFile(request.path) });
  reported(request.origin, request.production);
  if (selected() === request) void readContext(request.origin);
  files.refresh();
  return { opened: true };
}

async function refresh() {
  const doc = activeFile();
  if (!doc) return;
  const result = await session.ask<{ state: string; revision: string; remoteChanged: boolean }>('field.refresh', { path: doc.uri.fsPath }, wait.read);
  const known = record(doc.uri.fsPath);
  if (known) {
    known.revision = result.revision;
    known.localChanges = result.state === 'local_changes';
  }
  if (reloadPath(doc.uri.fsPath, doc.isDirty, result.state)) await reload(doc);
  paint();
  if (doc.isDirty) void say({ level: 'warning', text: 'NowSync kept your unsaved changes.' });
  else if (result.state === 'local_changes' && result.remoteChanged) {
    offerResolve(session, { level: 'warning', text: 'NowSync kept your text. The instance has a newer version.' }, doc);
  }
}

async function reload(doc: vscode.TextDocument) {
  // Revert only this document, and only while it is still the active one.
  // applyEdit would mark it unsaved. files.revert follows the active editor,
  // so it is not used when the user has moved to another file.
  if (doc.isDirty) return;
  const active = vscode.window.activeTextEditor?.document;
  if (active?.uri.toString() !== doc.uri.toString() || active.isDirty) return;
  await vscode.commands.executeCommand('workbench.action.files.revert');
}

async function compare() {
  const doc = activeFile();
  if (!doc) return;
  const path = doc.uri.fsPath;
  const result = await session.ask<Difference>('field.diff', { path }, wait.read);
  await versions.diff(path, 'saved file ↔ instance', result.local, result.remote);
}

async function info() {
  const doc = activeFile();
  if (!doc) return;
  const result = await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick);
  void say({ level: 'info', text: plain(`${result.origin}  ${result.name}  ${result.table}.${result.field}  revision ${result.revision}`) });
}

async function recordAction(action: 'browser' | 'link' | 'id') {
  const doc = activeFile();
  if (!doc) return;
  const { origin, table, recordId } = await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick);
  if (!/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.service-now\.com$/.test(origin) ||
      !/^[a-z][a-z0-9_]{0,79}$/.test(table) || !/^[a-f0-9]{32}$/.test(recordId)) {
    return say({ level: 'error', text: 'Invalid record address.' });
  }
  const url = `${origin}/${encodeURIComponent(table)}.do?sys_id=${encodeURIComponent(recordId)}`;
  if (action === 'browser') {
    if (!await vscode.env.openExternal(vscode.Uri.parse(url))) void vscode.window.showErrorMessage('Could not open the browser.');
  } else {
    await vscode.env.clipboard.writeText(action === 'link' ? url : recordId);
  }
}

let selection = 0;
async function resolveActiveFile() {
  const turn = ++selection;
  snapshot = undefined;
  paint();
  const doc = vscode.window.activeTextEditor?.document;
  if (!link || !root || doc?.uri.scheme !== 'file') return;
  const base = realFile(root), real = realFile(doc.uri.fsPath);
  if (!base || !real) return;
  const child = relative(base, real);
  if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) return;
  const previous = record(doc.uri.fsPath);
  try {
    const result = await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick);
    if (turn !== selection || previous !== record(doc.uri.fsPath)) return;
    const request = { ...result, localChanges: result.state !== 'synced', production: production.has(result.origin) };
    tracked.set(result.path, { request, real });
    void readContext(result.origin);
  } catch (error) {
    // Unrelated files inside the workspace are normal. Any other failure says nothing about the file.
    if (outcomeOf(error) === 'not_in_workspace' && turn === selection && previous && previous === record(doc.uri.fsPath)) {
      tracked.delete(previous.path);
      paint();
    }
  }
}

function selected() {
  const doc = vscode.window.activeTextEditor?.document;
  return doc?.uri.scheme === 'file' ? record(doc.uri.fsPath) : undefined;
}

async function actions() {
  const doc = activeFile();
  if (!doc || !selected()) return;
  const choice = await vscode.window.showQuickPick([
    { label: 'Compare with instance', command: 'compare' },
    { label: 'Push saved file…', command: 'push' },
    { label: 'Open in browser', command: 'openBrowser' },
    { label: 'Copy link', command: 'copyLink' },
    { label: 'Copy sys_id', command: 'copySysId' },
  ], { title: 'NowSync' });
  if (choice && doc === vscode.window.activeTextEditor?.document) await vscode.commands.executeCommand('nowsync.' + choice.command);
}

let snapshot: { value: EditorContext; since: number } | undefined;
let reading = 0;
async function readContext(origin: string) {
  const ticket = ++reading, turn = selection;
  snapshot = undefined;
  paint();
  if (!link?.enabled.has('editor.context')) return;
  try {
    const value = await session.ask<EditorContext>('editor.context', { origin }, wait.quick);
    if (reading !== ticket || selection !== turn || value.origin !== origin || selected()?.origin !== origin) return;
    snapshot = { value, since: Date.now() };
    // Without a browser the service answers false, which means unknown.
    if (value.connected) reported(origin, value.production);
    paint();
  } catch {
    // The file and its actions still work if context is unavailable.
  }
}

function paint() {
  const known = selected();
  const last = !!known && production.has(known.origin);
  const dirty = !!known && (vscode.window.activeTextEditor!.document.isDirty || known.localChanges);
  bar.command = link && known ? 'nowsync.actions' : undefined;
  const view = link && known ? describe(known.origin, snapshot?.value.origin === known.origin ? snapshot.value : undefined,
    Date.now() - (snapshot?.since ?? 0), last) : undefined;
  bar.backgroundColor = (view ? view.warning : last) ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
  bar.tooltip = view?.tooltip;
  bar.text = 'NowSync: ' + (view ? view.text + (dirty ? ' (differs)' : '') :
    link ? 'connected' : 'not connected' + (last ? ` · ! ${lastKnown}` : ''));
}
