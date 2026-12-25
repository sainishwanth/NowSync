import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { editorHandlers, greet, type OpenRequest } from './client';
import { offerResolve, resolveActive } from './conflict';
import type { Difference, Resolved } from './contract';
import { binaryPath, reloadPath, sameFile, statusText, workspaceOverrode } from './decisions';
import { plain } from './messages';
import { push, reconcile } from './push';
import { history, report } from './reading';
import { Peer } from './rpc';
import { activeFile, fail, say, wait, type Session } from './session';
import { FilesTree, JobsTree, type JobNode } from './trees';
import { Versions } from './versions';

const tracked = new Map<string, OpenRequest>();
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
  command('push', () => push(session));
  command('conflict', () => resolveActive(session));
  command('history', () => history(session));
  command('report', () => report(session));
  command('reconcile', node => reconcile(session, node && 'job' in node ? node.job : undefined));
  command('refreshViews', () => { files.refresh(); jobs.refresh(); });
  command('info', info);
  command('reconnect', start);
  command('workspace', () => root && vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), { forceNewWindow: false }));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => paint()));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
    if (record(event.document.uri.fsPath)) paint();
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
  return [...tracked.values()].find(item => sameFile(item.path, path));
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
  const program = setting();
  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(program, ['connect'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    return missing(program);
  }
  child = proc;
  let stderr = '';
  let started = true;
  const decode = new StringDecoder('utf8');
  const peer = new Peer(line => proc.stdin.write(line), editorHandlers({
    open: request => open(request),
    state: path => {
      const doc = vscode.workspace.textDocuments.find(item => item.uri.scheme === 'file' && sameFile(item.uri.fsPath, path));
      return { open: doc != null, unsaved: doc?.isDirty === true };
    },
    // The list is read again, so a missed or repeated event does no harm.
    jobChanged: () => jobs.refresh(),
  }));
  current = peer;
  // An 'error' event without a listener would stop the whole extension host.
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-400); });
  proc.stdout.on('data', (chunk: Buffer) => peer.feed(decode.write(chunk)));
  proc.on('error', () => {
    started = false;
    peer.close();
    if (mine === generation) missing(program);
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
  root = hello.root;
  connected({ peer, enabled: hello.enabled });
  if (stderr.trim()) void vscode.window.showWarningMessage('NowSync: ' + stderr.trim().split('\n').pop());
}

function missing(program: string) {
  connected(undefined);
  void vscode.window.showErrorMessage(`NowSync cannot start ${program}.`, 'Open settings').then(choice => {
    if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'nowsync.binary');
  });
}

async function open(request: OpenRequest): Promise<{ opened: boolean }> {
  const existing = vscode.workspace.textDocuments.find(doc => doc.uri.scheme === 'file' && sameFile(doc.uri.fsPath, request.path));
  const doc = existing ?? await vscode.workspace.openTextDocument(vscode.Uri.file(request.path));
  await vscode.window.showTextDocument(doc, { preview: false });
  tracked.set(request.path, request);
  paint();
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
  if (!active || !sameFile(active.uri.fsPath, doc.uri.fsPath) || active.isDirty) return;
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

function paint() {
  const doc = vscode.window.activeTextEditor?.document;
  const known = doc?.uri.scheme === 'file' ? record(doc.uri.fsPath) : undefined;
  bar.text = statusText({ connected: link != null, production: known?.production === true, dirty: !!known && (doc!.isDirty || known.localChanges), origin: known?.origin });
}