import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { editorHandlers, greet, type OpenRequest } from './client';
import { binaryPath, reloadPath, sameFile, statusText, workspaceOverrode } from './decisions';
import { Peer } from './rpc';

const tracked = new Map<string, OpenRequest>();
let peer: Peer | undefined;
let child: ChildProcessWithoutNullStreams | undefined;
let root = '';
let connected = false;
let generation = 0;
const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

export function activate(context: vscode.ExtensionContext) {
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage('NowSync stays off in an untrusted workspace.');
    return;
  }
  bar.show();
  paint();
  context.subscriptions.push(bar);
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.refresh', () => refresh().catch(show)));
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.compare', () => compare().catch(show)));
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.info', () => info().catch(show)));
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.reconnect', () => start().catch(show)));
  context.subscriptions.push(vscode.commands.registerCommand('nowsync.workspace', () => {
    if (root) void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), { forceNewWindow: false });
  }));
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => paint()));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
    if ([...tracked.values()].some(item => sameFile(item.path, event.document.uri.fsPath))) paint();
  }));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => {
    const record = [...tracked.values()].find(item => sameFile(item.path, doc.uri.fsPath));
    if (record) record.localChanges = true;
    paint();
  }));
  void start().catch(show);
}

export function deactivate() {
  peer?.close();
  child?.kill();
}

function setting() {
  const inspected = vscode.workspace.getConfiguration().inspect<string>('nowsync.binary') ?? {};
  if (workspaceOverrode(inspected)) {
    void vscode.window.showWarningMessage('NowSync ignored a workspace setting for the program path. Set nowsync.binary for this computer.');
  }
  return binaryPath(inspected);
}

function mark(on: boolean) {
  connected = on;
  void vscode.commands.executeCommand('setContext', 'nowsync.connected', on);
}

async function start() {
  const mine = ++generation;
  peer?.close();
  child?.kill();
  mark(false);
  paint();
  const program = setting();
  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(program, ['connect'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    return missing(program, e);
  }
  child = proc;
  let stderr = '';
  const decode = new StringDecoder('utf8');
  proc.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-400); });
  proc.on('error', e => { if (mine === generation) void missing(program, e); });
  proc.on('exit', () => {
    if (mine !== generation) return;
    mark(false);
    peer?.close();
    paint();
  });
  const link = new Peer(line => proc.stdin.write(line), editorHandlers({
    open: request => open(request),
    state: path => {
      const doc = vscode.workspace.textDocuments.find(item => sameFile(item.uri.fsPath, path));
      return { open: doc != null, unsaved: doc?.isDirty === true };
    },
  }));
  proc.stdout.on('data', (chunk: Buffer) => link.feed(decode.write(chunk)));
  peer = link;
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const hello = await greet(link, folder);
  if (mine !== generation) return;
  root = hello.root;
  mark(true);
  paint();
  if (stderr.trim()) void vscode.window.showWarningMessage('NowSync: ' + stderr.trim().split('\n').pop());
}

function missing(program: string, error: unknown) {
  mark(false);
  paint();
  void vscode.window.showErrorMessage(`NowSync cannot start ${program}.`, 'Open settings').then(choice => {
    if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'nowsync.binary');
  });
  return Promise.reject(error);
}

async function open(request: OpenRequest): Promise<{ opened: boolean }> {
  const uri = vscode.Uri.file(request.path);
  const existing = vscode.workspace.textDocuments.find(doc => sameFile(doc.uri.fsPath, request.path));
  if (existing) await vscode.window.showTextDocument(existing, { preview: false });
  else {
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, { preview: false });
  }
  tracked.set(request.path, request);
  paint();
  return { opened: true };
}

async function refresh() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || !peer) return;
  const result = await peer.request('field.refresh', { path: doc.uri.fsPath }, 20000) as { state: string; revision?: string };
  const record = [...tracked.values()].find(item => sameFile(item.path, doc.uri.fsPath));
  if (record && result.revision) record.revision = result.revision;
  if (record) record.localChanges = result.state === 'local_changes';
  const path = reloadPath(doc.uri.fsPath, doc.isDirty, result.state);
  if (path) await reload(doc);
  else if (doc.isDirty) void vscode.window.showWarningMessage('NowSync kept your unsaved changes.');
  paint();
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
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || !peer) return;
  const result = await peer.request('field.diff', { path: doc.uri.fsPath }, 20000) as { local: string; remote: string };
  const local = await vscode.workspace.openTextDocument({ content: result.local });
  const remote = await vscode.workspace.openTextDocument({ content: result.remote });
  await vscode.commands.executeCommand('vscode.diff', local.uri, remote.uri, 'This file ↔ instance');
}

async function info() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || !peer) return;
  const result = await peer.request('workspace.resolve', { path: doc.uri.fsPath }, 5000) as { origin: string; name: string; table: string; field: string; revision: string };
  void vscode.window.showInformationMessage(`${result.origin}  ${result.name}  ${result.table}.${result.field}  revision ${result.revision}`);
}

function paint() {
  const doc = vscode.window.activeTextEditor?.document;
  const record = doc && [...tracked.values()].find(item => sameFile(item.path, doc.uri.fsPath));
  bar.text = statusText({ connected, production: record?.production === true, dirty: !!record && (doc.isDirty || record.localChanges), origin: record?.origin });
}

function show(error: unknown) {
  const outcome = error && typeof error === 'object' && 'outcome' in error ? String((error as { outcome: string }).outcome) : 'failed';
  void vscode.window.showErrorMessage('NowSync: ' + outcome);
}
