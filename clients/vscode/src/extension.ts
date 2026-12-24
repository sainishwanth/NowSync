import * as vscode from 'vscode';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { editorHandlers, greet, type OpenRequest } from './client';
import { binaryPath, refreshAction, statusText, workspaceOverrode } from './decisions';
import { Peer } from './rpc';

const tracked = new Map<string, OpenRequest>();
let peer: Peer | undefined;
let child: ChildProcessWithoutNullStreams | undefined;
let root = '';
let connected = false;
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

async function start() {
  peer?.close();
  child?.kill();
  connected = false;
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
  proc.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-400); });
  proc.on('error', e => missing(program, e));
  proc.on('exit', () => { connected = false; peer?.close(); paint(); });
  const link = new Peer(line => proc.stdin.write(line), editorHandlers({
    open: request => open(request),
    state: path => {
      const doc = vscode.workspace.textDocuments.find(item => same(item.uri.fsPath, path));
      return { open: doc != null, unsaved: doc?.isDirty === true };
    },
  }));
  proc.stdout.on('data', (chunk: Buffer) => link.feed(chunk.toString()));
  peer = link;
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const hello = await greet(link, folder);
  root = hello.root;
  connected = true;
  vscode.commands.executeCommand('setContext', 'nowsync.connected', true);
  paint();
  if (stderr.trim()) void vscode.window.showWarningMessage('NowSync: ' + stderr.trim().split('\n').pop());
}

function missing(program: string, error: unknown) {
  connected = false;
  paint();
  void vscode.window.showErrorMessage(`NowSync cannot start ${program}.`, 'Open settings').then(choice => {
    if (choice) void vscode.commands.executeCommand('workbench.action.openSettings', 'nowsync.binary');
  });
  return Promise.reject(error);
}

async function open(request: OpenRequest): Promise<{ opened: boolean }> {
  const uri = vscode.Uri.file(request.path);
  const existing = vscode.workspace.textDocuments.find(doc => same(doc.uri.fsPath, request.path));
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
  const record = [...tracked.values()].find(item => same(item.path, doc.uri.fsPath));
  if (record && result.revision) record.revision = result.revision;
  if (refreshAction(doc.isDirty, result.state) === 'reload') await vscode.commands.executeCommand('workbench.action.files.revert');
  else if (doc.isDirty) void vscode.window.showWarningMessage('NowSync kept your unsaved changes.');
  paint();
}

async function compare() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || !peer) return;
  const result = await peer.request('field.diff', { path: doc.uri.fsPath }, 20000) as { base: string; remote: string };
  const base = await vscode.workspace.openTextDocument({ content: result.base });
  const remote = await vscode.workspace.openTextDocument({ content: result.remote });
  await vscode.commands.executeCommand('vscode.diff', base.uri, remote.uri, 'Instance base ↔ remote');
}

async function info() {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || !peer) return;
  const result = await peer.request('workspace.resolve', { path: doc.uri.fsPath }, 5000) as { origin: string; name: string; table: string; field: string; revision: string };
  void vscode.window.showInformationMessage(`${result.origin}  ${result.name}  ${result.table}.${result.field}  revision ${result.revision}`);
}

function paint() {
  const doc = vscode.window.activeTextEditor?.document;
  const record = doc && [...tracked.values()].find(item => same(item.path, doc.uri.fsPath));
  bar.text = statusText({ connected, production: record?.production === true, dirty: doc?.isDirty === true && !!record, origin: record?.origin });
}

function show(error: unknown) {
  const outcome = error && typeof error === 'object' && 'outcome' in error ? String((error as { outcome: string }).outcome) : 'failed';
  void vscode.window.showErrorMessage('NowSync: ' + outcome);
}

function same(a: string, b: string) {
  return a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase();
}
