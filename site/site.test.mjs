import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const dist = fileURLToPath(new URL('dist/', import.meta.url));
const files = readdirSync(dist, {recursive: true}).filter(name => statSync(join(dist, name)).isFile());
const pages = files.filter(name => name.endsWith('.html'));
const read = name => readFileSync(join(dist, name), 'utf8');

test('has the expected pages', () => {
  for (const name of ['index.html', 'features.html', 'download.html', '404.html', 'docs/index.html', 'docs/user-guide.html', 'docs/troubleshooting.html',
    'docs/neovim.html', 'docs/vscode.html', 'docs/cli.html', 'docs/privacy.html']) assert.ok(pages.includes(name), name);
});

test('every local link, anchor, picture, style and font exists', () => {
  for (const page of pages) {
    for (const [, target] of read(page).matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^(https:|mailto:)/.test(target)) continue;
      assert.ok(!target.startsWith('/'), `${page}: ${target} breaks below a sub-path`);
      const [path, anchor] = target.split('#');
      const file = path ? resolve(dist, dirname(page), path) : join(dist, page);
      assert.ok(existsSync(file) && statSync(file).isFile(), `${page}: ${target}`);
      if (anchor) assert.ok(readFileSync(file, 'utf8').includes(`id="${anchor}"`), `${page}: ${target}`);
    }
  }
  for (const [, target] of read('style.css').matchAll(/url\(([^)]+)\)/g)) assert.ok(existsSync(join(dist, target)), target);
});

test('loads nothing from another site', () => {
  for (const page of pages) assert.doesNotMatch(read(page), /<(?:script|img|link|iframe)[^>]+(?:src|href)="https?:/, page);
  assert.doesNotMatch(read('style.css'), /https?:/);
});

test('each page has one h1, a title, a description and described pictures', () => {
  for (const page of pages) {
    const html = read(page);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, page);
    assert.match(html, /<title>[^<]+<\/title>/, page);
    assert.match(html, /<meta name="description" content="[^"]+">/, page);
    for (const [image] of html.matchAll(/<img[^>]*>/g)) assert.match(image, / alt="[^"]*"/, page);
    assert.doesNotMatch(html, /\{\{/, page + ' has an unfilled value');
  }
});

test('names no real instance or home folder', () => {
  for (const page of pages) assert.doesNotMatch(read(page), /dev\d{6}\.service-now|\/home\/(?!dev\/)\w|irmdev/, page);
});
