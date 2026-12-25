import { accessSync, constants, statSync } from 'fs';

// What the search needs to know about this computer. The tests pass their own.
export type Computer = { platform: string; path?: string; pathext?: string; executable?: (path: string) => boolean };

// The file to run for a configured program, or undefined when there is none. A path is
// taken as configured. A bare name is looked up in the absolute folders of PATH only:
// Windows itself also finds a program in the current folder, which may hold files of
// somebody else.
export function findProgram(name: string, computer: Computer = { platform: process.platform, path: process.env.PATH, pathext: process.env.PATHEXT }): string | undefined {
  const windows = computer.platform === 'win32';
  const executable = computer.executable ?? (path => canRun(path, windows));
  if ((windows ? /[\\/]/ : /\//).test(name)) return name;
  let names = [name];
  if (windows) {
    const extensions = (computer.pathext || '.com;.exe;.bat;.cmd').toLowerCase().split(';').filter(Boolean);
    const own = /\.[^.]*$/.exec(name.toLowerCase())?.[0];
    if (!own || !extensions.includes(own)) names = extensions.map(extension => name + extension);
  }
  for (let folder of (computer.path ?? '').split(windows ? ';' : ':')) {
    if (windows) folder = folder.replaceAll('"', '').replaceAll('/', '\\');
    // A drive or a share. "\bin" and "C:bin" depend on the current folder.
    if (!(windows ? /^([a-z]:\\|\\\\[^\\])/i : /^\//).test(folder)) continue;
    folder = folder.replace(windows ? /\\+$/ : /\/+$/, '');
    for (const file of names) {
      const path = folder + (windows ? '\\' : '/') + file;
      if (executable(path)) return path;
    }
  }
  return undefined;
}

function canRun(path: string, windows: boolean): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!windows) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
