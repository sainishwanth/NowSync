// What the user reads. No editor types here, and never script text.
import type { Job, Review } from './contract';

const scriptHint = ' One possible cause: the instance refused the script with HTTP 403, because even an admin may need the snc_required_script_writer_permission role.';

const words: Record<string, string> = {
  // The service refused or could not finish a request.
  disconnected: 'NowSync is not connected. Run "NowSync: Reconnect".',
  unsupported: 'The running nowsync program does not support this. Update it, run "nowsync stop" and reconnect.',
  incompatible_major: 'The nowsync program and this extension do not fit together. Update both.',
  provider_unavailable: 'No browser is connected to this instance (open it in your browser and connect it with the NowSync extension), or an update set switch or an earlier push is not finished; wait two minutes or open the NowSync popup to check.',
  provider_disconnected: 'The browser disconnected during the request. Try again.',
  provider_outdated: 'The NowSync extension in the browser is too old for this. Update it.',
  account_ambiguous: 'Two browsers are signed in to this instance with different accounts. Open the field from the one you want to use.',
  not_signed_in: 'The browser is not signed in to this instance.',
  tab_unavailable: 'The browser has no usable tab for this instance.',
  instance_unavailable: 'The instance did not answer the browser.',
  timeout: 'No answer in time. Try again.',
  too_large: 'The text is too large to transfer.',
  invalid_reply: 'The browser returned something else than was asked for. Update the extension and nowsync.',
  busy: 'Too many operations are running. Try again in a moment.',
  unsupported_field: 'NowSync does not handle this table and field, or the record\'s class is hidden or does not match the table.',
  field_unavailable: 'The field cannot be read: it is missing, or your account may not see it.',
  not_in_workspace: 'This file does not belong to a ServiceNow record. Open the field with NowSync first.',
  file_unavailable: 'The file cannot be read or written, or it changed meanwhile.',
  invalid_config: 'The NowSync settings file is not valid. Run "nowsync config list".',
  history_not_found: 'This saved version no longer exists.',
  job_not_found: 'This job no longer exists.',
  queue_full: 'The queue is full. Export any edits you need, then run "nowsync job discard" on unwanted held, conflict, rejected or abandoned jobs.',
  wrong_state: 'The job is already in another state.',
  no_conflict: 'The instance still has the text that this file is based on.',
  unsaved_edits: 'An editor has unsaved text in this file. Save it first.',
  internal_error: 'The NowSync service failed. Run "nowsync doctor".',
  // Why a push was stopped, or what its evidence lacks.
  push_disabled: 'Push is turned off for this instance.',
  production: 'The production check blocked this push. Only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again.',
  field_read_only: 'NowSync only reads this field.',
  provider_read_only: 'The NowSync extension in the browser cannot push. Update it.',
  identity_changed: 'The signed-in user changed.',
  scope_unknown: 'The application scope is not known.',
  wrong_scope: 'The record belongs to another application scope than the current one.',
  set_unknown: 'There is no current update set, the instance does not show it, or it could not be read just now. Choose one in ServiceNow if there is none, and try again.',
  set_scope_unknown: 'NowSync cannot read which application the current update set belongs to. Check the application of the set and your access to it in ServiceNow, then push again. If the read only failed just now, pushing again is enough.',
  set_changed: 'The current update set changed.',
  set_closed: 'The current update set is not in progress.',
  default_set_unknown: 'Cannot tell whether this is the default update set. Check the browser extension version and read access.',
  list_changed: 'Entries were added or removed while the update set was read, so nothing is shown. Wait until nobody changes it and try again.',
  no_text: 'This job no longer holds its text.',
  not_sent: 'The update did not leave this computer.',
  default_set: 'The current update set is the Default set.',
  stale_base: 'The record changed on the instance, or an earlier push can still arrive.',
  no_change: 'The instance already has this text.',
  approval_expired: 'The review expired.',
  unresolved_push: 'An earlier push of this record has no known result. Check it in the job queue first.',
  update_rejected: 'NowSync\'s last check stopped this push and nothing was sent. The record, user, scope or update set may no longer match the review. Push again to get a new one.',
  capture_unknown: 'The entry in the update set could not be confirmed.',
  delivery_unknown: 'The instance did not confirm the update.' + scriptHint,
  overlap_possible: 'Somebody else may have changed the record at the same time.',
};

export function explain(outcome: string): string {
  return words[outcome] ?? `The request failed (${outcome}).`;
}

// For a report or a review, where the refusal is not about a field.
export const noSets = 'Your account may not read update sets on this instance. This usually needs an administrator role.';

// When the user marked an instance that NowSync treats as production. Anything but a date is no mark.
export function markedSince({ production, notProductionSince: since }: Pick<Review, 'production' | 'notProductionSince'>): string | undefined {
  return production && typeof since === 'string' && /^\d{4}-\d\d-\d\d$/.test(since) ? since : undefined;
}

export function markedText(since: string): string {
  return `NowSync treats this instance as production. You marked it as not production on ${since}.`;
}

export function markedTitle(since: string): string {
  return `Treated as production, marked as not production on ${since}`;
}

// The instance names only the last change.
export function movedText({ recordMoved: moved, remoteRevision }: Pick<Review, 'recordMoved' | 'remoteRevision'>): string | undefined {
  if (!moved) return undefined;
  const last = (moved.updatedBy ? ` by ${moved.updatedBy}` : '') + (moved.updatedOn ? ` on ${moved.updatedOn} UTC` : '');
  return `The record changed: revision ${moved.fromRevision}, now ${remoteRevision}. This field on the instance matches your base exactly.`
    + (last ? ` Last change${last}.` : '');
}

export function movedTitle({ recordMoved: moved, remoteRevision }: Pick<Review, 'recordMoved' | 'remoteRevision'>): string | undefined {
  return moved && `Revision ${moved.fromRevision}, now ${remoteRevision}: this field matches your base`;
}

export function outcomeOf(error: unknown): string {
  return error && typeof error === 'object' && 'outcome' in error ? String(error.outcome) : 'failed';
}

// Notifications turn [text](target) into a link, and names come from the instance.
export function plain(text: string): string {
  return text.replaceAll('[', '(').replaceAll(']', ')');
}

// Shows control and other hidden characters by their code, also line breaks. So a name from the
// instance stays in its line, and nobody takes a part of it for a line of its own.
export function inLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);
}

export type Message = { level: 'info' | 'warning' | 'error'; text: string };

export function isVerified(job: Job): boolean {
  return job.state === 'verified' && job.value === 'matched' && job.capture === 'proven';
}

export function receipt(job: Job): Message {
  const what = plain(`${job.name ?? job.recordId} on ${job.origin}`);
  const why = job.problems.map(explain).join(' ');
  const say = (level: Message['level'], text: string) => ({ level, text: [text, why].filter(Boolean).join(' ') });
  if (isVerified(job)) return say('info', `Verified: ${what} has the text, and the update set has its entry.`);
  switch (job.state) {
    case 'verified':
    case 'saved':
      return say('warning', `Saved, capture not proven: ${what} has the text. Look for its entry in the update set.`);
    case 'abandoned':
      return say('warning', `Abandoned: ${what}. Delivery is unknown. The update may still arrive.`);
    case 'rejected':
      if (job.problems.some(problem => problem === 'not_sent' || problem === 'update_rejected')) return say('error', `Not sent: ${what}.`);
      return say('error', `Rejected: ${what} did not take the text.`);
    case 'held':
      return say('warning', `Held: ${what}. Nothing was sent.`);
    case 'conflict':
      return job.value === 'mismatch'
        ? say('warning', `Conflict: the text was sent, but ${what} now has another text.`)
        : say('warning', `Conflict: ${what}. Nothing was sent.`);
    case 'unknown':
      return say('warning', unknown(job.jobId, what));
  }
  return say('warning', `Not finished: ${what} (${job.state.replaceAll('_', ' ')}). See job ${job.jobId} in the queue.`);
}

// Changes that the diff of the editor hides. The words are those of the Neovim client.
export function hiddenChanges(instance: string, saved: string): string[] {
  if (instance === saved) return [];
  const [from, to] = [lineEnding(instance), lineEnding(saved)];
  const final = (text: string) => text.endsWith('\n') ? 'yes' : 'no [noeol]';
  const bare = (text: string) => text.replace(/\s/g, '');
  return [
    // With mixed endings on both sides, other lines may have changed theirs.
    ...(from && to && (from !== to || from === mixed) ? [`Line endings: instance ${from}, saved ${to}`] : []),
    ...(final(instance) !== final(saved) ? [`Final newline: instance ${final(instance)}, saved ${final(saved)}`] : []),
    ...(bare(instance) === bare(saved) ? ['Whitespace-only change'] : []),
  ];
}

const mixed = 'mixed CRLF and LF';

// Undefined for a text without a line break.
function lineEnding(text: string): string | undefined {
  const all = text.split('\n').length - 1;
  const long = text.split('\r\n').length - 1;
  if (!all) return undefined;
  return long === all ? 'CRLF' : long ? mixed : 'LF';
}

export function unknown(jobId: string, what: string): string {
  return `Unknown: it is not known whether ${what} took the text. Do not push again. Check job ${jobId} in the job queue.`;
}
