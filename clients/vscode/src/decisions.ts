// Decisions that do not need the editor. The extension applies them.

export function binaryPath(inspected: { globalValue?: unknown; workspaceValue?: unknown; defaultValue?: unknown }): string {
  const global = typeof inspected.globalValue === 'string' && inspected.globalValue ? inspected.globalValue : undefined;
  const fallback = typeof inspected.defaultValue === 'string' && inspected.defaultValue ? inspected.defaultValue : 'nowsync';
  return global ?? fallback;
}

export function workspaceOverrode(inspected: { globalValue?: unknown; workspaceValue?: unknown }): boolean {
  return typeof inspected.workspaceValue === 'string' && inspected.workspaceValue !== '' && inspected.workspaceValue !== inspected.globalValue;
}

// A dirty buffer is never reloaded. The file on disk is also left as it is.
export function refreshAction(dirty: boolean, state: string): 'keep' | 'reload' {
  if (dirty) return 'keep';
  return state === 'updated' || state === 'created' ? 'reload' : 'keep';
}

export function reloadPath(path: string, dirty: boolean, state: string): string | undefined {
  return refreshAction(dirty, state) === 'reload' ? path : undefined;
}

export function statusText(s: { connected: boolean; production: boolean; dirty: boolean; origin?: string }): string {
  if (!s.connected) return 'NowSync: not connected';
  const where = s.origin ?? 'connected';
  const marks = [s.production ? 'production, read-only' : '', s.dirty ? 'differs from instance' : ''].filter(Boolean);
  return 'NowSync: ' + where + (marks.length ? ' (' + marks.join(', ') + ')' : '');
}

// Saving under another name must not keep the record. The bytes of the new file are the editor's.
export function sameFile(tracked: string, saved: string): boolean {
  return tracked.replaceAll('\\', '/').toLowerCase() === saved.replaceAll('\\', '/').toLowerCase();
}
