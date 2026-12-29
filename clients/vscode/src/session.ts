import * as vscode from 'vscode';
import type { OpenRequest } from './client';
import { explain, outcomeOf, type Message } from './messages';
import type { Versions } from './versions';

// How long the client waits. The service has its own, shorter deadlines for every step.
export const wait = { quick: 5000, local: 10000, read: 40000, commit: 180000, report: 600000 };

// What the commands need from the extension.
export type Session = {
  // Rejects with an outcome, also when there is no connection or the service is too old.
  ask<T>(method: string, params: unknown, ms: number): Promise<T>;
  // Another value after every reconnect, undefined without a connection.
  connection(): object | undefined;
  record(path: string): OpenRequest | undefined;
  // Shows a file of the workspace in this window and remembers its record.
  open(request: OpenRequest): Promise<unknown>;
  // Asks the service again how the file compares with its base.
  settle(path: string): Promise<void>;
  reload(doc: vscode.TextDocument): Promise<void>;
  versions: Versions;
};

export function say(message: Message, ...buttons: string[]): Thenable<string | undefined> {
  const show = { info: vscode.window.showInformationMessage, warning: vscode.window.showWarningMessage, error: vscode.window.showErrorMessage }[message.level];
  return show(message.text, ...buttons);
}

export function fail(error: unknown) {
  void say({ level: 'error', text: 'NowSync: ' + explain(outcomeOf(error)) });
}

export function busy<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task);
}

export function activeFile(): vscode.TextDocument | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  if (doc?.uri.scheme === 'file') return doc;
  void say({ level: 'warning', text: 'Open a file from NowSync first.' });
  return undefined;
}
