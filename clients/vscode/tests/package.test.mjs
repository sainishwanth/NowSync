import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the package holds only the files that it needs', t => {
  const client = fileURLToPath(new URL('../', import.meta.url));
  const folder = mkdtempSync(join(tmpdir(), 'ns-'));
  t.after(() => rmSync(folder, { recursive: true }));
  for (const name of ['package.json', 'README.md', 'LICENSE', 'dist', 'media', 'src']) cpSync(join(client, name), join(folder, name), { recursive: true });
  for (const name of ['.env.local', 'AGENTS.md', 'notes.txt', 'dist/client.js.map', 'media/AGENTS.md']) writeFileSync(join(folder, name), 'private');
  const vsce = join(client, 'node_modules', '@vscode', 'vsce', 'vsce');
  const listed = execFileSync(process.execPath, [vsce, 'ls', '--no-dependencies'], { cwd: folder, encoding: 'utf8' }).trim().split(/\r?\n/);
  const programs = readdirSync(join(client, 'dist')).filter(name => name.endsWith('.js')).map(name => 'dist/' + name);
  assert.ok(programs.includes('dist/extension.js'));
  assert.deepEqual(listed.sort(), ['LICENSE', 'README.md', 'media/nowsync.svg', 'package.json', ...programs].sort());
});
