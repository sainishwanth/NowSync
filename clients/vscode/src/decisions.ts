// Decisions that do not need the editor. The extension applies them.
import { lstatSync, realpathSync } from 'fs';
import { posix, win32 } from 'path';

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
  const marks = [s.production ? 'treated as production when opened' : '', s.dirty ? 'differs from instance' : ''].filter(Boolean);
  return 'NowSync: ' + where + (marks.length ? ' (' + marks.join(', ') + ')' : '');
}

// How the disk is read. The tests pass their own.
export type Disk = { platform: string; realpath: (path: string) => string; lstat: (path: string) => unknown };
const local: Disk = { platform: process.platform, realpath: realpathSync.native, lstat: lstatSync };

// The real path behind links, in a form that can be compared, or undefined when it cannot
// be read. A file that does not exist yet is placed in its nearest existing folder.
export function realFile(path: string, disk: Disk = local): string | undefined {
  const { dirname, join, basename } = disk.platform === 'win32' ? win32 : posix;
  const missing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as { code?: string }).code ?? '');
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      const real = join(disk.realpath(at), ...rest);
      if (disk.platform === 'win32') return real.toLowerCase();
      return disk.platform === 'darwin' ? real.normalize('NFC').toLowerCase() : real;
    } catch (error) {
      if (!missing(error) || dirname(at) === at) return undefined;
    }
    // A link that leads nowhere exists itself, so its folder says nothing about its target.
    try { disk.lstat(at); return undefined; } catch (error) { if (!missing(error)) return undefined; }
    rest.unshift(basename(at));
  }
}

// Whether two paths name one file, or undefined when that cannot be told. Text comparison
// is not enough: the service names the real path, and the editor the one that was opened.
export function sameFile(a: string, b: string, disk: Disk = local): boolean | undefined {
  if (a === b) return true;
  const [x, y] = [realFile(a, disk), realFile(b, disk)];
  return x === undefined || y === undefined ? undefined : x === y;
}

// Says whether an open document has edits that a new version of the file would lose.
// Unsaved text that might belong to the file counts, because "nothing unsaved" lets the service go on.
export function fileState(docs: { path: string; dirty: boolean }[], path: string): { open: boolean; unsaved: boolean } {
  const found = docs.filter(doc => sameFile(doc.path, path) ?? doc.dirty);
  return { open: found.length > 0, unsaved: found.some(doc => doc.dirty) };
}
