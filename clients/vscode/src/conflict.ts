import * as vscode from 'vscode';
import type { Difference } from './contract';
import type { Message } from './messages';
import { activeFile, busy, fail, say, wait, type Session } from './session';

const resolveButton = 'Resolve conflict';

// Offers to go on with the conflict of this file. Nobody waits for the answer,
// because a notification can stay open for as long as the user ignores it.
export function offerResolve(session: Session, message: Message, doc: vscode.TextDocument) {
  void say(message, resolveButton).then(async choice => {
    if (choice === resolveButton) await resolve(session, doc);
  }).then(undefined, fail);
}

export async function resolveActive(session: Session) {
  const doc = activeFile();
  if (doc) await resolve(session, doc);
}

async function resolve(session: Session, doc: vscode.TextDocument) {
  const path = doc.uri.fsPath;
  // The service compares the saved file, so unsaved text would be missing from the choice.
  const unsaved = () => {
    if (doc.isDirty) void say({ level: 'warning', text: 'Save the file first, then resolve the conflict. Nothing was changed.' });
    return doc.isDirty;
  };
  if (unsaved()) return;
  const { base, local, remote, revision, remoteRevision } =
    await busy('NowSync: reading the instance', () => session.ask<Difference>('field.diff', { path }, wait.read));
  if (revision === remoteRevision && base === remote) {
    return void say({ level: 'info', text: 'The instance still has the text that this file is based on. There is no conflict. If a push you gave up still blocks this file, run "nowsync conflict <file> --keep local" in a terminal.' });
  }
  await session.versions.diff(path, `base (revision ${revision}) ↔ your file`, base, local);
  await session.versions.diff(path, `base (revision ${revision}) ↔ instance (revision ${remoteRevision})`, base, remote);
  await session.versions.diff(path, `your file ↔ instance (revision ${remoteRevision})`, local, remote);

  const mine = { label: 'Keep my text', detail: 'The file stays as it is. It is then based on the new revision and can be pushed.', keep: 'local' };
  const theirs = { label: 'Keep the instance text', detail: 'Replaces the file. Your text moves to the history of this file.', keep: 'remote' };
  const later = { label: 'Decide later', detail: 'Changes nothing.', keep: '' };
  const choice = await vscode.window.showQuickPick([later, mine, theirs], { title: 'Resolve the conflict', ignoreFocusOut: true });
  if (!choice?.keep) return void say({ level: 'info', text: 'Nothing was changed. The conflict is still open.' });
  if (unsaved()) return;

  // The service refuses this if the file or the instance no longer has the text shown above.
  await busy('NowSync: resolving the conflict', () => session.ask('conflict.resolve', { path, keep: choice.keep, remoteRevision }, wait.read));
  if (choice.keep === 'remote') {
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(path), { preview: false });
    await session.reload(editor.document);
    void say({ level: 'info', text: 'The file now has the instance text. Your text is in the history of this file.' });
  } else {
    void say({ level: 'info', text: 'Kept your text. It has not been pushed.' });
  }
  await session.settle(path);
}
