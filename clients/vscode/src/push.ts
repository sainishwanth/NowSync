import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { offerResolve } from './conflict';
import type { Job, PushStatus, Resolved, Review } from './contract';
import { explain, hiddenChanges, markedSince, markedText, markedTitle, movedText, movedTitle, outcomeOf, plain, receipt, unknown, type Message } from './messages';
import { activeFile, busy, say, wait, type Session } from './session';

const nothing = 'Nothing was sent.';
const warn = (text: string) => void say({ level: 'warning', text });

// With these answers the service has not started to send.
const unsent = new Set(['wrong_state', 'approval_expired', 'job_not_found', 'busy', 'invalid_params', 'unsupported']);

let open = false;

// Runs only from its command. Nothing that saves a file may lead here.
export async function push(session: Session) {
  if (open) return warn('Finish the open push review first.');
  open = true;
  try { await review(session); } finally { open = false; }
}

async function review(session: Session) {
  const doc = activeFile();
  if (!doc) return;
  const path = doc.uri.fsPath;
  const unsaved = () => {
    if (doc.isDirty) warn('Save the file before you push it. ' + nothing);
    return doc.isDirty;
  };
  if (unsaved()) return;
  const connection = session.connection();
  const file = await session.ask<Resolved>('workspace.resolve', { path }, wait.quick);
  if (file.state === 'synced') return void say({ level: 'info', text: 'This file has no changes to push.' });
  const { enabled } = await session.ask<PushStatus>('push.status', { origin: file.origin }, wait.quick);
  if (!enabled) return warn(`Push is turned off for ${file.origin}. To read about its limits and turn it on, run: nowsync push enable ${file.origin}`);
  if (unsaved()) return;

  // Without its text the service freezes the saved file. Later edits are not part of this job.
  const { jobId } = await session.ask<Job>('edit.stage', { path, intent: 'explicit', operationId: randomUUID() }, wait.local);
  let pending = true;
  let approved: Review | undefined;
  try {
    const result = await busy('NowSync: checking the push', () => session.ask<Review>('edit.review', { jobId }, wait.read));
    // A review with problems has already ended on the service.
    pending = result.reviewId != null;
    const since = markedSince(result);
    if (result.production && !since) return warn(`${explain('production')} ${nothing}`);
    const told = receipt(result.job);
    if (since) told.text += ' ' + markedText(since);
    if (result.preconditions.includes('stale_base')) return offerResolve(session, told, doc);
    if (!result.reviewId || result.preconditions.length) return void say(told);
    await session.versions.diff(path, `instance (revision ${result.remoteRevision}) ↔ push`, result.remote, result.local);
    if (!await confirmed(result)) return void say({ level: 'info', text: `Push cancelled. ${nothing}` });
    // The approval belongs to the connection that showed it.
    if (session.connection() !== connection) return warn(`The connection to NowSync changed during the review. ${nothing} Push again.`);
    pending = false;
    approved = result;
  } finally {
    if (pending) await cancel(session, jobId);
  }
  void say(await commit(session, approved));
  await session.settle(path);
}

// Reads what became of an unknown job. It never sends anything.
export async function reconcile(session: Session, job: Job | undefined) {
  if (job?.state !== 'unknown') return;
  const result = await busy('NowSync: checking the job', () => session.ask<Job>('job.reconcile', { jobId: job.jobId }, wait.commit));
  void say(receipt(result));
  if (result.path) await session.settle(result.path);
}

async function cancel(session: Session, jobId: string) {
  try {
    await session.ask('edit.cancel', { jobId }, wait.local);
  } catch (error) {
    // The service may have ended the job itself.
    if (outcomeOf(error) !== 'wrong_state') warn(`Job ${jobId} could not be cancelled. ${nothing} Its review expires by itself.`);
  }
}

// Sends the approved review once. Whatever happens, it is never sent again.
async function commit(session: Session, { job, reviewId }: Review): Promise<Message> {
  try {
    return receipt(await busy('NowSync: pushing', () => session.ask<Job>('edit.commit', { jobId: job.jobId, reviewId }, wait.commit)));
  } catch (error) {
    const outcome = outcomeOf(error);
    const text = unsent.has(outcome) ? `${nothing} ${explain(outcome)}` : unknown(job.jobId, plain(`${job.name ?? job.recordId} on ${job.origin}`));
    return { level: 'warning', text };
  }
}

// The list stays open beside the diff, which a modal question would block.
async function confirmed(review: Review): Promise<boolean> {
  const { job, updateSet } = review;
  const since = markedSince(review);
  const moved = movedText(review);
  const go = { label: `Push to ${job.origin}` };
  const stop = { label: 'Cancel' };
  const details = [
    `Instance: ${job.origin}`,
    `Record: ${job.name ?? job.recordId} (${job.table}.${job.field})`,
    `User: ${review.user.name}`,
    `Scope: ${review.scope?.name ?? 'unknown'}`,
    `Update set: ${updateSet ? `${updateSet.name} (${updateSet.state})` : 'unknown'}`,
    `Revision: ${review.remoteRevision}`,
    ...(moved ? [moved] : []),
    ...(since ? [markedText(since)] : []),
    ...hiddenChanges(review.remote, review.local),
  ].map(label => ({ label }));
  for (;;) {
    const chosen = await vscode.window.showQuickPick([...details, go, stop], {
      // Typing filters the rows. The title stays.
      title: ['Review this push', since && markedTitle(since), movedTitle(review)].filter(Boolean).join('. '), placeHolder: 'An edit made on the instance at the same moment can still be overwritten.', ignoreFocusOut: true,
    });
    // The details are only there to be read.
    if (!chosen || chosen === go || chosen === stop) return chosen === go;
  }
}
