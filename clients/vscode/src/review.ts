// The review of the current update set. It only reads. An entry can be opened as a file.
import * as vscode from 'vscode';
import type { EntryTarget, ReviewEntry, ReviewScope, Resolved, SetReview } from './contract';
import { reloadPath, sameFile } from './decisions';
import { explain, inLine, noSets, outcomeOf } from './messages';
import { activeFile, busy, say, wait, type Session } from './session';
import type { Link } from './versions';

// Where the general words speak of a field.
const words: Record<string, string> = {
  field_unavailable: noSets,
  set_unknown: 'There is no current update set, the instance does not show it, or it could not be read just now. Try again, choose one in ServiceNow if there is none, and check your roles. Reading update sets usually needs an administrator role.',
  too_large: 'The update set is too large for a review: it has more than 10,000 entries or more than 8 MiB of text. Open it in ServiceNow.',
  account_ambiguous: 'Two browsers are signed in to this instance with different accounts. Disconnect the instance in one of them.',
};

export async function review(session: Session) {
  const doc = activeFile();
  if (!doc) return;
  const { origin } = await session.ask<Resolved>('workspace.resolve', { path: doc.uri.fsPath }, wait.quick);
  let result;
  try {
    result = await busy('NowSync: reading the update set', () => session.ask<SetReview>('review.list', { origin }, wait.report));
  } catch (error) {
    const outcome = outcomeOf(error);
    return void say({ level: 'error', text: 'NowSync: ' + (words[outcome] ?? explain(outcome)) });
  }
  const { text, links } = page(result);
  await session.versions.show('update-set-review.txt', text, links);
}

// Runs from a link in the review.
export async function openEntry(session: Session, target: EntryTarget, current = () => true) {
  const { origin, table, recordId, fields, name } = target;
  const field = fields.length === 1 ? fields[0] : await vscode.window.showQuickPick(fields, { title: 'Open which field?' });
  if (!field) return;
  // The service only writes the file. Asking it for VS Code could open the file in another window.
  const result = await session.ask<{ path: string; revision: string; state: string; production: boolean }>(
    'field.open', { origin, table, recordId, field, preferredEditor: 'none' }, wait.read);
  if (!current()) return;
  const { path, revision, production, state } = result;
  await session.open({ path, origin, table, recordId, field, name, revision, production, localChanges: state === 'local_changes' });
  // A file that was open already keeps its old text, until the editor reads it again. The user may be elsewhere by now.
  const doc = vscode.window.activeTextEditor?.document;
  if (doc?.uri.scheme === 'file' && sameFile(doc.uri.fsPath, path) && reloadPath(path, doc.isDirty, state)) await session.reload(doc);
  await session.settle(path);
  if (state === 'local_changes') void say({ level: 'warning', text: 'NowSync kept your text in this file. Run "NowSync: Compare with instance" to see the difference.' });
}

const or = (text: string | undefined, what: string) => text === undefined ? `[${what} not shown]` : inLine(text) || `[${what} empty]`;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const application = (scope?: ReviewScope) => 'application ' + (scope ? inLine(scope.name || scope.id) : '[not shown]');
const changed = ({ updatedBy, updatedOn }: { updatedBy?: string; updatedOn?: string }) =>
  updatedBy || updatedOn ? `, changed${updatedBy ? ' by ' + inLine(updatedBy) : ''}${updatedOn ? ` on ${updatedOn} UTC` : ''}` : '';

function page({ origin, user, updateSet, entries, hidden, attention, overlaps }: SetReview): { text: string; links: Link[] } {
  const links: Link[] = [];
  const lines = [
    `Update set: ${or(updateSet.name, 'name')} (${or(updateSet.state, 'state')}), ${application(updateSet.scope)}`,
    `Instance:   ${origin}, read as ${user.name}`,
    `Entries:    ${entries.length}; hidden from you: ${hidden}`,
    '',
  ];
  const item = (text: string) => lines.push('  - ' + text);
  if (entries.length || attention.length) lines.push('Things to look at');
  for (const point of attention) item(inLine(point.text));
  if (!entries.length) {
    if (attention.length) lines.push('');
    lines.push(hidden ? `The instance counts ${count(hidden, 'entry', 'entries')}, but it shows none of them to you. Check your roles. Reading update sets usually needs an administrator role.`
      : 'The instance reports no entries in this update set.', '');
    return { text: lines.join('\n'), links };
  }
  if (!attention.length) item('None of the checks found something. They read this list, not the records, so this does not show that the set is safe.');

  lines.push('', 'Possible overlaps: the same name in another update set in progress');
  // A review can have thousands of entries, so they are gone through once.
  const groups = new Map<string, ReviewEntry[]>(), targets = new Map<string, string>();
  for (const entry of entries) {
    const type = or(entry.type, 'type'), group = groups.get(type);
    if (group) group.push(entry); else groups.set(type, [entry]);
    if (entry.name && entry.targetName && !targets.has(entry.name)) targets.set(entry.name, entry.targetName);
  }
  for (const found of overlaps.found) {
    item(`${or(targets.get(found.name), 'target')} (${inLine(found.name)}): in ${or(found.updateSet.name, 'name')}, ${application(found.updateSet.scope)}${changed(found)}`);
  }
  if (!overlaps.found.length && overlaps.checked) item(`None found for the ${count(overlaps.checked, 'name', 'names')} checked, as far as the instance shows you.`);
  for (const note of overlaps.notes) item(inLine(note));

  for (const [type, group] of groups) {
    lines.push('', `${type} (${group.length})`);
    for (const entry of group) {
      const start = `  ${or(entry.action, 'action')} `, target = or(entry.targetName, 'target');
      const open = opening(origin, entry);
      if (open) links.push({ line: lines.length, from: start.length, to: start.length + target.length, command: 'nowsync.openEntry', argument: open });
      lines.push(`${start}${target} (${or(entry.name, 'name')})${changed(entry)}`
        + (entry.scope && entry.scope.id !== updateSet.scope?.id ? ', ' + application(entry.scope) : '')
        + (entry.replaceOnUpgrade ? ', replace on upgrade' : ''));
    }
  }
  return { text: [...lines, ''].join('\n'), links };
}

function opening(origin: string, { table, recordId, fields, targetName }: ReviewEntry): EntryTarget | undefined {
  return table && recordId && fields.length ? { origin, table, recordId, fields, name: targetName || recordId } : undefined;
}
