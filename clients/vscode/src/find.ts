import * as vscode from 'vscode';
import type { Resolved } from './contract';
import { inLine, outcomeOf } from './messages';
import { openEntry } from './review';
import { fail, wait, type Session } from './session';

type Match = {
  table: string; recordId: string; kind: string; name?: string; scope?: string;
  fields: { field: string; writable: boolean }[];
};
type Page = { matches: Match[]; denied: string[]; missing: string[]; more: string[]; hidden: string[]; unsearched: string[] };
const advice: Record<string, string> = {
  account_ambiguous: 'Two browsers are signed in with different accounts. Disconnect the instance in one of them.',
  identity_changed: 'The signed-in user changed. Try again.',
  search_replaced: 'Another search was started.',
};

// Quick picks otherwise interpret $(...) as icons.
const label = (text: string) => inLine(text).replaceAll('$(', '<U+0024>(');
// An account without admin rights can be refused by most tables.
const short = (tables: string[]) => tables.length > 3 ? `${tables[0]}, ${tables[1]} and ${tables.length - 2} more` : tables.join(', ');
let generation = 0;

export async function find(session: Session) {
  const run = ++generation, link = session.connection();
  const current = () => generation === run && link === session.connection();
  const doc = vscode.window.activeTextEditor?.document;
  try {
    const { origins } = await session.ask<{ origins: string[] }>('script.origins', {}, wait.quick);
    if (!current()) return;
    if (!origins.length) {
      void vscode.window.showWarningMessage('NowSync: Open the instance in your browser and click Connect in the NowSync extension.');
      return;
    }
    let origin: string | undefined;
    if (doc?.uri.scheme === 'file') {
      try {
        origin = (await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick)).origin;
      } catch (error) {
        if (outcomeOf(error) !== 'not_in_workspace') throw error;
      }
    }
    if (!current()) return;
    if (origin && !origins.includes(origin)) {
      void vscode.window.showWarningMessage(`NowSync: Open ${new URL(origin).host} in your browser and click Connect in the NowSync extension.`);
      return;
    }
    origin ??= origins.length === 1 ? origins[0] : await vscode.window.showQuickPick(origins, { title: 'NowSync: Find script on which instance?' });
    if (!origin || !current()) return;
    const title = `NowSync: Find script on ${new URL(origin).host}`;
    const text = (await vscode.window.showInputBox({ title, prompt: 'Part of the script name. Press Enter to search.',
      validateInput: value => /^[\p{L}\p{M}\p{Nd} _.-]{2,80}$/u.test(value.trim()) ? undefined : 'Use 2–80 letters, digits, spaces, dots, underscores or hyphens.' }))?.trim();
    if (!current() || !text) return;
    const page = await vscode.window.withProgress({ title, location: vscode.ProgressLocation.Notification, cancellable: true }, async (_, token) => {
      token?.onCancellationRequested(() => { if (current()) generation++; });
      return session.ask<Page>('script.find', { origin, text }, wait.read);
    });
    if (!current()) return;
    const notes = [];
    if (page.denied.length) notes.push('Your account cannot read: ' + short(page.denied));
    if (page.missing.length) notes.push('Not on this instance: ' + short(page.missing));
    if (page.more.length) notes.push('More matches exist, use a longer text: ' + short(page.more));
    if (page.hidden.length) notes.push('Some matching scripts are hidden from your account: ' + short(page.hidden));
    if (page.unsearched.length) notes.push('Not searched: ' + short(page.unsearched));
    if (notes.length) void vscode.window.showWarningMessage('NowSync: ' + notes.join('. '));
    if (!page.matches.length) {
      if (!notes.length) void vscode.window.showInformationMessage('NowSync: None that your account can see.');
      return;
    }
    const pick = await vscode.window.showQuickPick(page.matches.map(row => ({ row, label: label(row.name || row.recordId),
      description: `${label(row.kind)} · ${label(row.scope || 'scope not shown')}`, detail: row.recordId })), { title, matchOnDescription: true });
    if (!pick || !current()) return;
    const { table, recordId, fields } = pick.row;
    let selected = fields;
    if (fields.length > 1) {
      const options = fields.map(f => ({ label: f.field, description: f.writable ? '' : 'Open only', fields: [f] }));
      if (table === 'sp_widget') options.push({ label: 'All fields', description: '', fields });
      const choice = await vscode.window.showQuickPick(options, { title: 'Open which field?' });
      if (!choice) return;
      selected = choice.fields;
    }
    const failed: string[] = [];
    for (const { field } of selected) {
      if (!current()) return;
      try {
        await openEntry(session, { origin, table, recordId, name: pick.label, fields: [field] }, current);
      } catch (error) {
        if (selected.length === 1 || outcomeOf(error) !== 'field_unavailable') throw error;
        failed.push(field);
      }
    }
    if (current() && failed.length) void vscode.window.showWarningMessage('NowSync: Could not open: ' + failed.join(', '));
  } catch (error) {
    if (generation !== run) return;
    if (link !== session.connection()) {
      void vscode.window.showErrorMessage('NowSync: Connection lost during Find script. Reconnect and try again.');
      return;
    }
    const message = advice[outcomeOf(error)];
    if (message) void vscode.window.showWarningMessage('NowSync: ' + message);
    else fail(error);
  }
}
