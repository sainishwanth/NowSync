// Downloads the files of the GitHub release for the download page. Needs gh, signed in.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const version = readFileSync(new URL('../packaging/VERSION', import.meta.url), 'utf8').trim();
execFileSync('gh', ['release', 'download', 'v' + version, '--clobber', '--dir', fileURLToPath(new URL('release/' + version, import.meta.url))], {stdio: 'inherit'});
