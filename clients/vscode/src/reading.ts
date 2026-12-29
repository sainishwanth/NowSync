// Commands that only read: saved versions and the current update set.
import * as vscode from 'vscode';
import type { HistoryEntry, Report, Resolved } from './contract';
import { noSets, outcomeOf } from './messages';
import { activeFile, busy, say, wait, type Session } from './session';

const sources = { replaced: 'replaced by a newer version', server: 'found on the instance', local: 'your text' };

export async function history(session: Session) {
  const doc = activeFile();
  if (!doc) return;
  const path = doc.uri.fsPath;
  const { entries } = await session.ask<{ entries: HistoryEntry[] }>('history.list', { path }, wait.local);
  if (!entries.length) return void say({ level: 'info', text: 'This file has no saved versions yet.' });
  const items = entries.map(entry => ({
    label: entry.savedAt.replace('T', ' ').replace('Z', ' UTC'),
    description: `revision ${entry.revision}, ${sources[entry.source]}`,
    id: entry.id,
  }));
  const chosen = await vscode.window.showQuickPick(items, { title: 'Saved versions of this file', placeHolder: 'Opens read-only' });
  if (!chosen) return;
  const { text } = await session.ask<{ text: string }>('history.read', { path, id: chosen.id }, wait.local);
  await session.versions.show(path, text);
}

export async function report(session: Session) {
  const doc = activeFile();
  if (!doc) return;
  const { origin } = await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick);
  let result;
  try {
    result = await busy('NowSync: reading the update set', () => session.ask<Report>('report.updates', { origin }, wait.report));
  } catch (error) {
    if (outcomeOf(error) !== 'field_unavailable') throw error;
    return void say({ level: 'error', text: 'NowSync: ' + noSets });
  }
  await session.versions.show('update-set.txt', listing(result));
}

function listing({ origin, user, updateSet, records, hidden, unnamed }: Report): string {
  const width = Math.max(0, ...records.map(record => record.table.length));
  return [
    `Instance:   ${origin}`,
    `User:       ${user.name}`,
    `Update set: ${updateSet.name} (${updateSet.state})`,
    '',
    ...records.map(record => `${record.table.padEnd(width)}  ${record.recordId}  ${record.name ?? ''}`.trimEnd()),
    ...(records.length ? [] : ['No records.']),
    ...(hidden ? ['', `${hidden} more that the instance does not show to you.`] : []),
    ...(unnamed ? ['', `${unnamed} more that name no single record, such as dictionary entries.`] : []),
    '',
  ].join('\n');
}
