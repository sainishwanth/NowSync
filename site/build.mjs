// Builds the website into site/dist. The guides come from the Markdown files of the repository, so there is one copy to edit.
import {copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname, join, posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Marked} from 'marked';

const site = fileURLToPath(new URL('./', import.meta.url)), repo = join(site, '..'), dist = join(site, 'dist');
const version = readFileSync(join(repo, 'packaging/VERSION'), 'utf8').trim();
const github = 'https://github.com/sainishwanth/NowSync';
const values = {version, github, releases: github + '/releases'};

const docs = [
  {out: 'docs/user-guide.html', from: 'docs/USER_GUIDE.md', nav: 'User guide', description: 'Install NowSync, connect an instance, edit a script and push it.'},
  {out: 'docs/vscode.html', from: 'clients/vscode/README.md', nav: 'VS Code', description: 'Set up and use NowSync in VS Code.'},
  {out: 'docs/neovim.html', from: 'clients/neovim/README.md', nav: 'Neovim', description: 'Set up and use NowSync in Neovim.'},
  {out: 'docs/emacs.html', from: 'clients/emacs/README.md', nav: 'Emacs', description: 'Set up and use NowSync in Emacs.'},
  {out: 'docs/cli.html', from: 'cmd/nowsync/README.md', nav: 'Command line', description: 'The nowsync command, its settings and exit codes.'},
  {out: 'docs/troubleshooting.html', from: 'docs/TROUBLESHOOTING.md', nav: 'Troubleshooting', description: 'What to do when NowSync reports a problem.'},
  {out: 'docs/privacy.html', from: 'docs/PRIVACY.md', nav: 'Privacy', description: 'What NowSync reads, stores and sends.'},
];

// The repository is private, so the site carries the files of the release itself: npm run release-files gets them.
const release = join(site, 'release', version), checksums = new Map();
for (const line of readFileSync(join(release, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [sum, name] = line.split(/\s+\*?/);
  if (createHash('sha256').update(readFileSync(join(release, name))).digest('hex') !== sum) throw Error(`${name} does not match SHA256SUMS`);
  checksums.set(name, sum);
}
function file(ending) {
  const name = `nowsync-${version}-${ending}`;
  if (!checksums.has(name)) throw Error(`SHA256SUMS does not list ${name}`);
  const bytes = statSync(join(release, name)).size;
  return `<td><a href="files/${name}" download>${name}</a></td><td>${bytes > 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.ceil(bytes / 1e3) + ' kB'}</td>`;
}

const fill = text => text.replace(/\{\{file ([\w.-]+)\}\}/g, (all, ending) => file(ending)).replace(/\{\{(\w+)\}\}/g, (all, name) => values[name] ?? all);
const plain = html => html.replace(/<[^>]+>/g, '');

function layout({out, title, description, body, section, kind = ''}) {
  const up = '../'.repeat(out.split('/').length - 1);
  const link = (href, label, name) => `<a href="${up}${href}"${section === name ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="theme-color" content="#56e2bd">
<link rel="icon" href="${up}images/icon.png">
<link rel="preload" href="${up}fonts/schibsted-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${up}style.css">
</head>
<body class="${kind}">
<a class="skip" href="#main">Skip to content</a>
<header class="top"><div class="wrap">
<a class="brand" href="${up}index.html"><img src="${up}images/icon.png" width="28" height="28" alt="">NowSync</a>
<nav aria-label="Main">${link('features.html', 'Features', 'features')}${link('docs/index.html', 'Docs', 'docs')}${link('download.html', 'Download', 'download')}</nav>
</div></header>
<main id="main">
${body}
</main>
<footer><div class="wrap">
<p>NowSync ${version} is a beta. It is an independent tool and is not affiliated with ServiceNow.</p>
<nav aria-label="Footer"><a href="${up}docs/privacy.html">Privacy</a><a href="${up}docs/troubleshooting.html">Troubleshooting</a><a href="${up}download.html">Download</a></nav>
</div></footer>
</body>
</html>
`;
}

function markdown({from, out}) {
  const used = new Map(), headings = [];
  const marked = new Marked({
    renderer: {
      heading({tokens, depth}) {
        const inner = this.parser.parseInline(tokens);
        const text = plain(inner);
        const base = text.toLowerCase().replace(/&[a-z#\d]+;/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
        const seen = used.get(base) ?? 0;
        used.set(base, seen + 1);
        const id = seen ? `${base}-${seen}` : base;
        headings.push({id, text, depth});
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      table(token) {
        const row = (cells, tag) => '<tr>' + cells.map(cell => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join('') + '</tr>';
        return `<div class="scroll" tabindex="0" role="region" aria-label="Table"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map(cells => row(cells, 'td')).join('')}</tbody></table></div>\n`;
      },
      link({href, tokens}) {
        const text = this.parser.parseInline(tokens);
        if (href === values.releases) return `<a href="../download.html">the download page</a>`;
        if (href.startsWith(github)) return text;
        if (/^(https?:|mailto:|#)/.test(href)) return `<a href="${href}">${text}</a>`;
        const [path, anchor] = href.split('#');
        const target = posix.normalize(posix.join(dirname(from), path));
        const page = docs.find(doc => doc.from === target);
        if (!page) return text; // The repository is private.
        const to = posix.relative(dirname(out), page.out);
        return `<a href="${to}${anchor ? '#' + anchor : ''}">${text}</a>`;
      },
    },
  });
  return {html: marked.parse(readFileSync(join(repo, from), 'utf8')), headings};
}

const sidebar = (out, headings = []) => `<nav class="side" aria-label="Documentation">
<ul>${[{out: 'docs/index.html', nav: 'Quick start'}, ...docs].map(doc => {
    const here = doc.out === out;
    const inside = here ? headings.filter(h => h.depth === 2) : [];
    return `<li><a href="${posix.relative('docs', doc.out)}"${here ? ' aria-current="page"' : ''}>${doc.nav}</a>${inside.length
      ? `<ul>${inside.map(h => `<li><a href="#${h.id}">${h.text}</a></li>`).join('')}</ul>` : ''}</li>`;
  }).join('')}</ul></nav>`;

function write(name, text) {
  mkdirSync(dirname(join(dist, name)), {recursive: true});
  writeFileSync(join(dist, name), text);
}

rmSync(dist, {recursive: true, force: true});
mkdirSync(join(dist, 'fonts'), {recursive: true});
cpSync(join(site, 'images'), join(dist, 'images'), {recursive: true});
copyFileSync(join(repo, 'clients/browser/public/icon128.png'), join(dist, 'images/icon.png'));
for (const name of ['style.css', 'demo.js', 'terminal.js', 'slider.js']) copyFileSync(join(site, name), join(dist, name));
mkdirSync(join(dist, 'files'));
copyFileSync(join(repo, 'LICENSE'), join(dist, 'files/LICENSE.txt'));
for (const name of [...checksums.keys(), 'SHA256SUMS']) copyFileSync(join(release, name), join(dist, 'files', name));
for (const font of ['schibsted-grotesk', 'jetbrains-mono']) {
  const from = join(site, 'node_modules/@fontsource-variable', font);
  copyFileSync(join(from, `files/${font}-latin-wght-normal.woff2`), join(dist, `fonts/${font}.woff2`));
  copyFileSync(join(from, 'LICENSE'), join(dist, `fonts/${font}-LICENSE.txt`));
}

// A page starts with "title:", "description:" and optional lines, then an empty line and its HTML.
for (const name of readdirSync(join(site, 'pages'), {recursive: true}).filter(name => name.endsWith('.html'))) {
  const out = name.replaceAll('\\', '/');
  const [, head, body] = fill(readFileSync(join(site, 'pages', name), 'utf8')).match(/^([\s\S]*?)\n\n([\s\S]*)$/);
  const page = Object.fromEntries(head.split('\n').map(line => line.split(/: (.*)/).slice(0, 2)));
  const inDocs = out.startsWith('docs/');
  write(out, layout({...page, out, body: inDocs ? `<div class="wrap docs">${sidebar(out)}<article>${body}</article></div>` : body}));
}
for (const doc of docs) {
  const {html, headings} = markdown(doc);
  const contents = `<details class="contents"><summary>On this page</summary><ul>${headings.filter(h => h.depth === 2).map(h => `<li><a href="#${h.id}">${h.text}</a></li>`).join('')}</ul></details>`;
  write(doc.out, layout({out: doc.out, title: `${doc.nav} · NowSync docs`, description: doc.description, section: 'docs',
    body: `<div class="wrap docs">${sidebar(doc.out, headings)}<article>${html.replace(/(<h1[^>]*>).*?<\/h1>/, (all, open) => open + doc.nav + '</h1>' + contents)}</article></div>`}));
}
console.log('Built site/dist');
