// A small imitation of Neovim with the NowSync plugin, for the website. Everything stays in this page: it contacts no instance.
// The messages are those of clients/neovim. The class has no DOM, so that demo.test.mjs can test it.

const origin = 'https://acmedev.service-now.com';
const named = {
  user: 'Dev Example (3f7a20d5872211103c51ea070cbb35c1)',
  scope: 'Acme App (51e0f9c287a631107b21cb7e0ebb35f6)',
  set: 'Greeting work (c84d6b1a47123110a9f0b5e2f26d4307)',
};
const start = 'acmedev/x_acme_app/sys_script_include/GreetingService.script.js';
const sources = [
  ['sys_script', 'Set greeting', '2d90b7c147d2311068e5a1f3f26d4311', 3, `(function executeRule(current, previous) {
  var service = new GreetingService();
  current.greeting = service.welcome(gs.getUser());
})(current, previous);`],
  ['sys_script_client', 'Show greeting', '71c3e58947d2311068e5a1f3f26d4352', 2, `function onLoad() {
  if (g_form.isNewRecord()) return;
  g_form.addInfoMessage(g_form.getValue('greeting'));
}`],
  ['sys_script_include', 'GreetingService', '9b41c07e47d2311068e5a1f3f26d43aa', 7, `var GreetingService = Class.create();
GreetingService.prototype = {
  initialize: function (locale) {
    this.locale = locale || 'en';
  },

  welcome: function (user) {
    return 'Hello ' + user.getDisplayName();
  },

  type: 'GreetingService'
};`],
];
const actions = ['conflict', 'diff', 'explorer', 'history', 'info', 'open', 'pull', 'push', 'queue', 'refresh', 'report', 'start', 'status', 'stop'];
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const wrap = (text, width) => text.split('\n').flatMap(line => line.match(new RegExp(`.{1,${width}}`, 'g')) ?? ['']);

/** Pairs the line numbers of two texts; null means that the line is missing on that side. */
export function compare(a, b) {
  const size = Array.from({length: a.length + 1}, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    size[i][j] = a[i] === b[j] ? size[i + 1][j + 1] + 1 : Math.max(size[i + 1][j], size[i][j + 1]);
  }
  const pairs = [];
  let i = 0, j = 0, left = [], right = [];
  const flush = () => {
    for (let k = 0; k < Math.max(left.length, right.length); k++) pairs.push([left[k] ?? null, right[k] ?? null]);
    left = []; right = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { flush(); pairs.push([i++, j++]); }
    else if (j === b.length || i < a.length && size[i + 1][j] >= size[i][j + 1]) left.push(i++);
    else right.push(j++);
  }
  flush();
  return pairs;
}

function highlight(line) {
  const parts = [];
  const words = /(\/\/.*)|('(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?)|\b(var|function|return|if|else|new|this|for|while|true|false|null)\b|\b(\d+)\b/g;
  let at = 0;
  for (const match of line.matchAll(words)) {
    if (match.index > at) parts.push([line.slice(at, match.index), '']);
    parts.push([match[0], match[1] ? 'comment' : match[2] ? 'string' : match[3] ? 'keyword' : 'number']);
    at = match.index + match[0].length;
  }
  parts.push([line.slice(at), '']);
  return parts;
}

/** Adds a style to the columns from..to of coloured parts. */
function mark(parts, from, to, name) {
  let at = 0;
  return parts.flatMap(([text, style]) => {
    const a = clamp(from - at, 0, text.length), b = clamp(to - at, a, text.length);
    at += text.length;
    return [[text.slice(0, a), style], [text.slice(a, b), `${style} ${name}`.trim()], [text.slice(b), style]].filter(([piece]) => piece);
  });
}

/** Cuts coloured parts to the columns from..from+width and fills the rest. */
function fit(parts, width, style = '', from = 0) {
  const out = [];
  let skip = from, room = width;
  for (const [text, own] of parts) {
    const piece = text.slice(skip, skip + room);
    skip = Math.max(0, skip - text.length);
    if (piece) out.push([piece, [style, own].filter(Boolean).join(' ')]);
    room -= piece.length;
  }
  if (room > 0) out.push([' '.repeat(room), style]);
  return out;
}

export class Demo {
  constructor(cols = 90, rows = 28) {
    this.size(cols, rows);
    this.reset();
  }

  size(cols, rows) { this.cols = cols; this.rows = rows; }

  reset() {
    this.files = {};
    for (const [table, name, id, revision, text] of sources) {
      const path = `acmedev/x_acme_app/${table}/${name}.script.js`;
      this.files[path] = {path, table, name, id, revision, now: revision, remote: text, base: text, disk: text, history: []};
    }
    Object.assign(this, {instance: {production: false, defaultSet: false}, jobs: [], captured: [], buffers: {}, views: [], mode: 'normal', message: '', warned: false, input: '', pending: '', count: '',
      register: {lines: [], whole: true}, back: 'normal', choice: null, question: null, log: [], shell: '', typed: [], recall: 0, connected: true});
    this.edit(start);
    this.say('Try i to edit, Esc, :w, then :NowSyncLocal push');
  }

  // The instance

  get path() { return start; }
  get set() { return this.instance.defaultSet ? 'Default (a1b7e09247123110a9f0b5e2f26d43c0)' : named.set; }
  /** The records in the current update set. */
  get entries() { return this.instance.defaultSet ? [] : this.captured; }
  /** Someone else saves the record: file.now and file.remote move on, the base of the file does not. */
  colleague(file = this.files[start]) {
    const text = file.remote.replace(/(\n *type:)/, '\n  // Edited by a colleague$1');
    file.remote = text === file.remote ? text + '\n// Edited by a colleague' : text;
    file.now++;
  }
  /** Why the service would refuse a push of this file now. */
  problems(file) {
    return [this.instance.production && 'the production check blocked this push. Only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again',
      this.instance.defaultSet && 'the current update set is Default. Choose another one in ServiceNow',
      this.stale(file) && 'the record on the instance has changed, maybe also this text. Run :NowSyncLocal conflict'].filter(Boolean);
  }
  stale(file) { return file.now !== file.revision; }

  get view() { return this.views.at(-1); }
  get buffer() { return this.view?.kind === 'file' ? this.buffers[this.view.path] : undefined; }
  get file() { return this.files[this.views.findLast(view => view.kind === 'file')?.path]; }

  say(text, warned = false) { this.message = text; this.warned = warned; }
  info(text) { this.say('NowSync: ' + text); }
  warn(text) { this.say('NowSync: ' + text, true); }

  edit(path) {
    this.buffers[path] ??= {path, lines: this.files[path].disk.split('\n'), row: 0, col: 0, top: 0, undo: [], redo: []};
    this.views = [{kind: 'file', path}];
    this.mode = 'normal';
  }
  modified(path) { return !!this.buffers[path] && this.buffers[path].lines.join('\n') !== this.files[path].disk; }
  state(file) { return this.modified(file.path) ? 'unsaved' : file.disk === file.base ? 'synced' : 'modified'; }

  key(key) {
    if (!this.view) return this.shellKey(key);
    if (this.choice) return this.choiceKey(key);
    if (this.mode === 'command' || this.mode === 'search') return this.lineKey(key);
    if (this.mode === 'insert') return this.insertKey(key);
    if (this.mode === 'visual') return this.visualKey(key);
    return this.normalKey(key);
  }

  // Editing

  remember() {
    const b = this.buffer;
    b.undo.push({lines: [...b.lines], row: b.row, col: b.col});
    b.redo = [];
  }
  travel(from, to) {
    const b = this.buffer, past = b[from].pop();
    if (!past) return this.say(from === 'undo' ? 'Already at oldest change' : 'Already at newest change');
    b[to].push({lines: b.lines, row: b.row, col: b.col});
    Object.assign(b, past);
  }

  move(key, times) {
    const b = this.buffer, line = () => b.lines[b.row];
    const kind = c => c === undefined || /\s/.test(c) ? 0 : /\w/.test(c) ? 1 : 2;
    for (let n = 0; n < times; n++) {
      if (b.col !== b.seen) b.want = b.col;
      const vertical = /^([jkG]|gg|Arrow(Down|Up))$/.test(key);
      if (key === 'h' || key === 'ArrowLeft') b.col--;
      else if (key === 'l' || key === 'ArrowRight') b.col++;
      else if (key === 'j' || key === 'ArrowDown') b.row++;
      else if (key === 'k' || key === 'ArrowUp') b.row--;
      else if (key === 'gg') b.row = 0;
      else if (key === 'G') b.row = b.lines.length - 1;
      else if (key === '0' || key === 'Home') b.col = 0;
      else if (key === '^') b.col = Math.max(0, line().search(/\S/));
      else if (key === '$' || key === 'End') b.col = line().length;
      else if (key === 'w') {
        const now = kind(line()[b.col]);
        while (b.col < line().length && kind(line()[b.col]) === now) b.col++;
        while (b.col < line().length && !kind(line()[b.col])) b.col++;
        if (b.col >= line().length && b.row < b.lines.length - 1) { b.row++; b.col = Math.max(0, line().search(/\S/)); }
      } else if (key === 'e') {
        b.col++;
        while (b.col < line().length && !kind(line()[b.col])) b.col++;
        const now = kind(line()[b.col]);
        while (kind(line()[b.col + 1]) === now && now) b.col++;
      } else if (key === 'b') {
        if (!line().slice(0, b.col).trim() && b.row) { b.row--; b.col = line().length; }
        b.col--;
        while (b.col > 0 && !kind(line()[b.col])) b.col--;
        while (b.col > 0 && kind(line()[b.col - 1]) === kind(line()[b.col])) b.col--;
      } else return false;
      // Up and down return to the wanted column after a shorter line; after $ they stay at the end.
      if (vertical) b.col = b.want; else b.want = key === '$' || key === 'End' ? Infinity : undefined;
      b.end = b.want === Infinity;
      this.settle();
      b.want ??= b.col;
      b.seen = b.col;
    }
    return true;
  }
  settle() {
    const b = this.buffer;
    if (!b) return;
    b.row = clamp(b.row, 0, b.lines.length - 1);
    b.col = clamp(b.col, 0, Math.max(0, b.lines[b.row].length - (this.mode === 'insert' || this.mode === 'visual' && b.end ? 0 : 1)));
  }

  normalKey(key) {
    if (key === ':' || key === '/') {
      this.mode = key === ':' ? 'command' : 'search';
      this.input = this.pending = this.count = '';
      this.back = 'normal';
      return this.say('');
    }
    if (key === 'Escape') { this.pending = this.count = ''; return; }
    if (!this.buffer) return this.pageKey(key);
    const b = this.buffer;
    if (/^[1-9]$/.test(key) || key === '0' && this.count) { this.count += key; return; }
    const counted = this.count, times = clamp(Number(counted) || 1, 1, 999);
    const command = this.pending + key;
    this.pending = '';
    if (/^([dcyg]|[dcy]i)$/.test(command)) { this.pending = command; return; }
    this.count = '';
    const insert = () => { this.mode = 'insert'; this.settle(); };
    if (command === 'v' || command === 'V') this.select(command === 'V');
    else if (/^[dcy]iw$/.test(command)) { this.select(false); this.word(); return this.visualKey(command[0]); }
    else if (command === 'gg' || command === 'G') { this.move(command, 1); if (counted) { b.row = times - 1; b.col = b.want; } }
    else if (command === 'i') { this.remember(); insert(); }
    else if (command === 'a') { this.remember(); this.mode = 'insert'; b.col++; }
    else if (command === 'I') { this.remember(); this.move('^', 1); insert(); }
    else if (command === 'A') { this.remember(); this.mode = 'insert'; b.col = Infinity; }
    else if (command === 'o' || command === 'O') {
      this.remember();
      const indent = b.lines[b.row].match(/^\s*/)[0];
      if (command === 'o') b.row++;
      b.lines.splice(b.row, 0, indent);
      b.col = indent.length;
      this.mode = 'insert';
    } else if (command === 'x' || command === 'Delete') {
      this.remember();
      const line = b.lines[b.row];
      this.register = {lines: [line.slice(b.col, b.col + times)], whole: false};
      b.lines[b.row] = line.slice(0, b.col) + line.slice(b.col + times);
    } else if (command === 'D' || command === 'C') {
      this.remember();
      b.lines[b.row] = b.lines[b.row].slice(0, b.col);
      if (command === 'C') this.mode = 'insert';
    } else if (command === 'dd' || command === 'yy' || command === 'cc') {
      this.register = {lines: b.lines.slice(b.row, b.row + times), whole: true};
      if (command !== 'yy') {
        this.remember();
        b.lines.splice(b.row, times, ...(command === 'cc' ? [''] : []));
        if (!b.lines.length) b.lines.push('');
        if (command === 'cc') this.mode = 'insert';
      }
    } else if (command === 'dw' || command === 'cw') {
      this.remember();
      const line = b.lines[b.row], rest = line.slice(b.col);
      const word = rest.match(command === 'cw' ? /^(\w+|[^\w\s]+|\s+)/ : /^(\w+|[^\w\s]+|)\s*/)?.[0] ?? '';
      this.register = {lines: [word], whole: false};
      b.lines[b.row] = line.slice(0, b.col) + rest.slice(word.length);
      if (command === 'cw') this.mode = 'insert';
    } else if (command === 'p' || command === 'P') {
      if (!this.register.lines.length) return;
      this.remember();
      this.paste(this.register, command === 'p');
    } else if (command === 'u') this.travel('undo', 'redo');
    else if (command === 'redo') this.travel('redo', 'undo');
    else if (command === 'n') this.search(this.last);
    else if (command === 'Enter') { b.row++; b.col = 0; }
    else if (!this.move(command, times)) return;
    this.settle();
  }

  paste({lines, whole}, after) {
    const b = this.buffer, line = b.lines[b.row];
    if (whole) {
      if (after) b.row++;
      b.lines.splice(b.row, 0, ...lines);
      b.col = 0;
      return;
    }
    const at = after && line ? b.col + 1 : b.col, text = lines.join('\n');
    b.lines.splice(b.row, 1, ...(line.slice(0, at) + text + line.slice(at)).split('\n'));
    b.col = lines.length > 1 ? at : at + text.length - 1;
  }

  // Visual mode: the selection goes from the anchor to the cursor

  select(whole) {
    const {row, col} = this.buffer;
    this.buffer.end = false;
    Object.assign(this, {mode: 'visual', whole, anchor: {row, col}});
    this.say('');
  }
  word() {
    const b = this.buffer, line = b.lines[b.row], kind = c => /\s/.test(c) ? 0 : /\w/.test(c) ? 1 : 2;
    if (!line) return;
    while (this.anchor.col > 0 && kind(line[this.anchor.col - 1]) === kind(line[b.col])) this.anchor.col--;
    while (b.col < line.length - 1 && kind(line[b.col + 1]) === kind(line[b.col])) b.col++;
  }
  selection() {
    const b = this.buffer, ends = [{...this.anchor}, {row: b.row, col: b.col}].sort((p, q) => p.row - q.row || p.col - q.col);
    return this.whole ? [{row: ends[0].row, col: 0}, {row: ends[1].row, col: Infinity}] : ends;
  }
  visualKey(key) {
    const b = this.buffer;
    if (key === 'Escape') { this.mode = 'normal'; this.pending = this.count = ''; return; }
    if (/^[1-9]$/.test(key) || key === '0' && this.count) { this.count += key; return; }
    const counted = this.count, times = clamp(Number(counted) || 1, 1, 999), command = this.pending + key;
    this.pending = '';
    if (command === 'g' || command === 'i') { this.pending = command; return; }
    this.count = '';
    const [from, to] = this.selection();
    if (command === 'v' || command === 'V') {
      if (this.whole === (command === 'V')) this.mode = 'normal'; else this.whole = !this.whole;
    } else if (command === 'o') {
      const {row, col} = b;
      Object.assign(b, this.anchor);
      this.anchor = {row, col};
    } else if (command === 'iw') this.word();
    else if (command === 'gg' || command === 'G') { this.move(command, 1); if (counted) { b.row = times - 1; b.col = b.want; } }
    else if (command === 'n') this.search(this.last);
    else if (command === '/') Object.assign(this, {mode: 'search', input: '', back: 'visual'});
    else if (command === ':') Object.assign(this, {mode: 'command', input: "'<,'>", back: 'normal', range: [from.row, to.row]});
    else if (this.operate(command, from, to)) return this.settle();
    else this.move(command, times);
    this.settle();
  }
  operate(command, from, to) {
    if (!(command === 'Delete' || /^[dxycspP><~uUJ]$/.test(command))) return false;
    const b = this.buffer, {whole} = this, old = this.register, column = b.end ? Infinity : b.col;
    const picked = b.lines.slice(from.row, to.row + 1);
    const head = whole ? '' : picked[0].slice(0, from.col), tail = whole ? '' : picked.at(-1).slice(to.col + 1);
    const text = picked.join('\n').slice(head.length, tail ? -tail.length : undefined);
    this.mode = 'normal';
    Object.assign(b, {row: from.row, col: from.col});
    if (command !== 'y') this.remember();
    const replace = lines => b.lines.splice(from.row, picked.length, ...lines);
    if (command === '>' || command === '<') replace(picked.map(line => command === '<' ? line.replace(/^ {1,2}/, '') : line && '  ' + line));
    else if (command === 'J') {
      const lines = picked.length > 1 ? picked : b.lines.slice(from.row, from.row + 2);
      b.lines.splice(from.row, lines.length, lines.reduce((all, line) => {
        b.col = all.length;
        return all + (line.trim() ? ' ' : '') + line.trimStart();
      }));
    }
    else if (/^[~uU]$/.test(command)) {
      const up = text.toUpperCase(), low = text.toLowerCase();
      const next = command === 'U' ? up : command === 'u' ? low : [...text].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join('');
      replace((head + next + tail).split('\n'));
    } else {
      // A selection past the last character, or on an empty line, includes the line break.
      const ends = !whole && to.col >= picked.at(-1).length && to.row < b.lines.length - 1;
      if (command !== 'P') this.register = {lines: (text + (ends ? '\n' : '')).split('\n'), whole};
      if (command === 'y') return true;
      const cut = () => {
        if (ends) picked.push(b.lines[to.row + 1]);
        replace([head + (ends ? picked.at(-1) : tail)]);
      };
      if (command === 'c' || command === 's') { if (whole) replace(['']); else cut(); this.mode = 'insert'; }
      else if (/p/i.test(command) && old.lines.length) {
        if (whole) replace(old.lines);
        else if (old.whole) { replace([head, ...old.lines, ...ends ? [] : [tail]]); Object.assign(b, {row: from.row + 1, col: 0}); }
        else { cut(); this.paste(old, false); }
      } else if (whole) { replace([]); b.col = column; }
      else cut();
      if (!b.lines.length) b.lines.push('');
    }
    return true;
  }

  insertKey(key) {
    const b = this.buffer, line = b.lines[b.row];
    if (key === 'Escape') {
      this.mode = 'normal';
      b.col--;
      const past = b.undo.at(-1);
      if (past?.lines.join('\n') === b.lines.join('\n')) b.undo.pop();
      this.say('');
    } else if (key === 'Enter') {
      const indent = line.match(/^\s*/)[0].slice(0, b.col);
      b.lines.splice(b.row, 1, line.slice(0, b.col), indent + line.slice(b.col));
      b.row++;
      b.col = indent.length;
    } else if (key === 'Backspace') {
      if (b.col) { b.lines[b.row] = line.slice(0, b.col - 1) + line.slice(b.col); b.col--; }
      else if (b.row) { b.col = b.lines[b.row - 1].length; b.lines.splice(b.row - 1, 2, b.lines[b.row - 1] + line); b.row--; }
    } else if (key === 'Delete') b.lines[b.row] = line.slice(0, b.col) + line.slice(b.col + 1);
    else if (key === 'Tab' || key.length === 1) {
      const text = key === 'Tab' ? '  ' : key;
      b.lines[b.row] = line.slice(0, b.col) + text + line.slice(b.col);
      b.col += text.length;
    } else if (/^(Arrow|Home|End)/.test(key)) this.move(key, 1);
    this.settle();
  }

  pageKey(key) {
    const view = this.view;
    const last = (view.kind === 'explorer' ? this.tree().length : view.lines.length) - 1;
    if (key === 'j' || key === 'ArrowDown') view.row++;
    else if (key === 'k' || key === 'ArrowUp') view.row--;
    else if (key === 'G') view.row = last;
    else if (key === 'g') view.row = 0;
    else if (key === 'Enter') view.enter?.();
    else if (view.kind === 'explorer' && 'dr'.includes(key)) {
      const node = this.tree()[view.row];
      if (node?.file) {
        this.edit(node.file.path);
        this.sync(key === 'd' ? 'diff' : 'refresh');
      }
    }
    view.row = clamp(view.row, 0, last);
  }

  // The command line

  lineKey(key) {
    if (key === 'Escape' || key === 'Backspace' && !this.input) this.mode = this.back;
    else if (key === 'Backspace') this.input = this.input.slice(0, -1);
    else if (key === 'Tab') this.complete();
    else if (key === 'Enter') {
      const {input, mode} = this;
      this.mode = this.back;
      if (mode === 'search') this.search(input); else this.command(input);
    } else if (key.length === 1) this.input += key;
  }
  complete() {
    const [, before, word] = this.input.match(/^(.*?)([^ ]*)$/);
    const open = this.input.match(/^NowSyncLocal open (.*)$/);
    const from = open ? Object.keys(this.files) : before === '' ? ['NowSyncLocal'] : before === 'NowSyncLocal ' ? actions : [];
    const found = from.filter(name => name.startsWith(open ? open[1] : word));
    if (!found.length) return;
    let shared = found[0];
    while (!found.every(name => name.startsWith(shared))) shared = shared.slice(0, -1);
    this.input = (open ? 'NowSyncLocal open ' : before) + shared + (from[0] === 'NowSyncLocal' ? ' ' : '');
    if (found.length > 1) this.say(found.join('  '));
  }
  search(word) {
    const b = this.buffer;
    if (!b || !word) return;
    this.last = word;
    for (let n = 0; n <= b.lines.length; n++) {
      const row = (b.row + n) % b.lines.length;
      const col = b.lines[row].indexOf(word, n ? 0 : b.col + 1);
      if (col >= 0) { b.row = row; b.col = col; return this.say('/' + word); }
    }
    this.say('E486: Pattern not found: ' + word, true);
  }

  command(input) {
    const ranged = input.startsWith("'<,'>") && this.range;
    const text = input.trim().replace(/^:+/, '').replace(ranged ? /^'<,'>/ : /^$/, '').trim();
    this.say(':' + text);
    if (!text) return this.say('');
    const change = text.match(/^(%?)s\/((?:[^/\\]|\\.)+)\/((?:[^/\\]|\\.)*)(?:\/(g?))?$/);
    if (change && this.buffer) return this.substitute(change, ranged);
    if (ranged) return this.say('E481: No range allowed', true);
    if (/^\d+$/.test(text) && this.buffer) { this.buffer.row = text - 1; this.buffer.col = 0; return this.settle(); }
    const [name, ...words] = text.split(/\s+/);
    if (/^(w|wa|write|update)!?$/.test(name)) return this.write();
    if (/^(wq|x|wqa|xa)!?$/.test(name)) { if (this.write()) this.quit(false, name.length > 2 || name === 'xa'); return; }
    if (/^(q|quit|close|clo|tabclose|tabc|qa|qall)!?$/.test(name)) return this.quit(name.endsWith('!'), name.startsWith('qa'));
    if (/^(e|edit)!?$/.test(name) && this.buffer) {
      if (words.length) return this.open(words.join(' '));
      if (!name.endsWith('!') && this.modified(this.view.path)) return this.say('E37: No write since last change (add ! to override)', true);
      delete this.buffers[this.view.path];
      return this.edit(this.view.path);
    }
    if (/^h(elp)?$/.test(name)) return this.page('help', help);
    if (name === 'NowSyncLocal') return this.sync(words[0] ?? '', words.slice(1).join(' '));
    this.say('E492: Not an editor command: ' + text, true);
  }
  substitute([, all, from, to, many], range) {
    const b = this.buffer, [first, last] = range || [b.row, b.row];
    if (range) Object.assign(b, {row: first, col: 0});
    let pattern;
    try { pattern = new RegExp(from, many ? 'g' : ''); } catch { return this.say('E486: Pattern not found: ' + from, true); }
    const lines = b.lines.map((line, row) => all || row >= first && row <= last ? line.replace(pattern, () => to) : line);
    if (lines.join('\n') === b.lines.join('\n')) return this.say('E486: Pattern not found: ' + from, true);
    this.remember();
    b.row = lines.findLastIndex((line, row) => line !== b.lines[row]);
    b.col = 0;
    b.lines = lines;
    this.settle();
  }
  write() {
    const b = this.buffer;
    if (!b) { this.say("E45: 'readonly' option is set (add ! to override)", true); return false; }
    const file = this.files[b.path];
    file.disk = b.lines.join('\n');
    this.say(`"${b.path}" ${b.lines.length}L, ${file.disk.length + 1}B written`);
    return true;
  }
  quit(force, all) {
    if (this.views.length > 1 && !all) return this.close();
    const path = this.views[0].path;
    if (!force && this.modified(path)) return this.say('E37: No write since last change (add ! to override)', true);
    this.buffers = {};
    this.views = [];
    this.message = '';
    if (!this.log.length) this.log.push('Type help to see what works here.');
  }
  close() {
    const review = this.views.pop();
    if (review.kind === 'review' && review.push) this.jobs.pop();
    this.say('');
  }
  open(path) {
    if (!this.files[path]) return this.warn('Choose a workspace file with :NowSyncLocal open and Tab');
    this.edit(path);
    this.say(`"${path}"`);
  }

  // The plugin

  page(name, lines, more = {}) { this.views.push({kind: 'page', name, lines, row: 0, ...more}); }

  sync(action, rest = '') {
    if (!actions.includes(action)) return this.warn('Choose ' + actions.join(', '));
    if (action === 'explorer' || action === 'open' && !rest) {
      this.views.push({kind: 'explorer', row: 0, closed: new Set(), enter: () => this.enter()});
      this.view.row = this.tree().findIndex(node => node.file === this.file);
      return;
    }
    if (action === 'open') return this.open(rest);
    if (action === 'start') { this.connected = true; return this.info('connected'); }
    if (action === 'stop') { this.connected = false; return this.info('stopped'); }
    const file = this.file;
    if (action === 'status') return this.info(this.connected ? `connected 1.0 ~/NowSync ${this.state(file)}` : 'stopped');
    if (!this.connected) return this.warn('not connected. Run :NowSyncLocal start');
    if (action === 'queue') return this.queue();
    if (!this.buffer) return this.warn('Open a projected file first');
    if (action === 'info') return this.info(`${origin} ${file.name}  ${file.table}.script  ${file.id}  revision ${file.revision}  ${this.state(file) === 'synced' ? 'synced' : file.disk === file.base ? 'synced' : 'modified'}`);
    if (action === 'refresh') {
      if (this.modified(file.path)) return this.warn('unsaved changes were kept. Run :NowSyncLocal diff');
      if (this.stale(file) && file.disk === file.base) { this.take(file); return this.info('updated'); }
      return this.info(file.disk === file.base ? 'unchanged' : 'kept (local edits). Run :NowSyncLocal diff');
    }
    if (action === 'diff') return void this.views.push({kind: 'review', name: 'diff', row: 0, lines: [], sides: [['local', file.disk], ['remote', file.remote]]});
    if (action === 'conflict') return this.conflict(file);
    if (action === 'report') {
      const count = this.entries.length;
      return this.page('report', ['Instance    ' + origin, 'User        ' + named.user, 'Update set  ' + this.set + ', in progress', '',
        count + (count === 1 ? ' record' : ' records'), ...this.entries.map(f => `    ${f.table}  ${f.id}  ${f.name}`)]);
    }
    if (action === 'history') return this.history(file);
    if (action === 'pull') {
      return this.page('pull', ['Pull x_acme_app from ' + origin, '', ...Object.values(this.files).map(f => (f.disk === f.base ? 'opened  ' : 'kept    ') + f.path)]);
    }
    this.push(file);
  }

  push(file) {
    if (this.modified(file.path)) return this.warn('save the file first. Only saved text is pushed');
    if (file.disk === file.base) return this.info('nothing to push: the file is the same as its base');
    this.jobs.push({id: (this.jobs.at(-1)?.id ?? 0) + 1, file});
    const problems = this.problems(file);
    this.jobs.at(-1).result = !problems.length ? 'awaiting approval: the update was not sent yet' : `${this.stale(file) ? 'conflict' : 'held'}: the update was not sent`;
    this.views.push({kind: 'review', name: 'push', push: true, file, blocked: problems.length > 0, row: 0, sides: [['instance', file.remote], ['saved', file.disk]], enter: problems.length ? undefined : () => this.ask(file), lines: [
      `Push ${file.name} to ${origin}`, '',
      `Field       ${file.table}/${file.id}.script`,
      'User        ' + named.user,
      'Scope       ' + named.scope,
      'Update set  ' + this.set + ', in progress',
      'Instance    revision ' + file.now, '',
      ...problems.length ? ['This push is blocked. Nothing was sent.', ...problems.map(problem => '- ' + problem)] : ['Press Enter here to decide. Closing this review cancels it.']]});
  }
  ask(file) {
    this.choose(`Push this text to ${origin}?`, ['No, keep it local', 'Yes, push once'], answer => {
      if (answer !== 1) { this.close(); return this.info('push cancelled. The text stays in the file'); }
      this.views.pop();
      // The service checks everything again just before it sends.
      const problems = this.problems(file), job = this.jobs.at(-1);
      if (problems.length) {
        job.result = [`${this.stale(file) ? 'conflict' : 'held'}: the update was not sent`, ...problems].join('. ');
        return this.warn(job.result);
      }
      this.send(file);
      job.result = `verified: the instance has the text as revision ${file.revision}, and the update set Greeting work has captured it`;
      this.info(job.result);
    });
  }
  send(file) {
    file.history.unshift({text: file.remote, revision: file.revision, at: new Date().toISOString().slice(0, 19) + 'Z'});
    file.remote = file.base = file.disk;
    file.revision = ++file.now;
    if (!this.captured.includes(file)) this.captured.push(file);
  }
  /** The file gets the text of the instance. */
  take(file) {
    file.disk = file.base = file.remote;
    file.revision = file.now;
    const b = this.buffers[file.path];
    if (b) Object.assign(b, {lines: file.disk.split('\n'), row: Math.min(b.row, file.disk.split('\n').length - 1), col: 0, undo: [], redo: []});
  }
  conflict(file) {
    if (this.modified(file.path)) return this.warn('save the file first. Only saved text is compared');
    if (!this.stale(file)) return this.info('the instance still has the text that your file is based on. There is no conflict');
    this.views.push({kind: 'review', name: 'conflict', file, row: 0, sides: [['local', file.disk], ['remote', file.remote]], lines: [
      `The file is based on revision ${file.revision}. The instance has revision ${file.now}.`,
      'Press Enter here to decide. Closing this comparison changes nothing.'],
    enter: () => this.choose('Which text should the file have?', ['Decide later', 'Keep local: leave the file as it is, to push it later',
      'Keep remote: replace the file, and save the local text in the history'], answer => {
      if (answer < 1) return;
      this.views.pop();
      if (answer === 1) {
        file.base = file.remote;
        file.revision = file.now;
        return this.info(`kept the local text, now based on revision ${file.revision}. Run :NowSyncLocal push to send it`);
      }
      file.history.unshift({text: file.disk, revision: file.revision, at: new Date().toISOString().slice(0, 19) + 'Z', local: true});
      this.take(file);
      this.info('took the text of the instance. The local text is in :NowSyncLocal history');
    })});
  }

  /** The help page over the script. An open question ends without an answer. */
  help() {
    if (this.choice || this.view?.kind === 'review') { this.choice = null; this.close(); }
    if (!this.view) this.edit(start);
    this.mode = 'normal';
    this.command('help');
  }

  // The button beside the terminal: the next useful step from any state

  guide() {
    const {view} = this, all = Object.values(this.files), changed = file => this.modified(file.path) || file.disk !== file.base;
    // The file under review, the one in the editor, or another one with edits, so that a new start never drops text.
    const file = view?.file ?? [this.file, this.files[start], ...all].find(file => file && changed(file)) ?? this.files[start];
    const saved = file.disk !== file.base, done = all.some(file => file.history.some(entry => !entry.local));
    return {...this.advise(file, view, saved, done), file};
  }
  advise(file, view, saved, done) {
    if (view?.push && view.blocked) return this.stale(file) ? {label: 'Compare the two texts', say: 'Blocked. Nothing was sent, so nobody loses their work.', run: 'conflict'}
      : this.instance.production ? {label: 'Use a development instance', say: 'Blocked. NowSync treats this instance as production.', run: 'fix'}
      : {label: 'Choose another update set', say: 'Blocked. Default is never used.', run: 'fix'};
    if (view?.push) return {label: 'Approve and push', say: 'Check the user, update set and diff. Nothing has been sent yet.', run: 'approve'};
    if (view?.name === 'conflict') return {label: 'Keep my text', say: 'Your text on the left, theirs on the right. You decide.', run: 'keep'};
    if (this.modified(file.path)) return {label: 'Save the file', say: 'Changed in the editor only.', run: 'save'};
    if (saved) return {label: 'Review the push', say: `Saved on your computer. The instance still has revision ${file.now}.`, run: 'push'};
    if (done) return {label: 'Start again', say: 'Sent once, read back, and found in the update set.', run: 'reset'};
    return {label: 'Make an edit', say: this.stale(file) ? 'The record has changed on the instance. Your file has not.' : 'Type in the editor, or let the button do each step.', run: 'edit'};
  }
  step() {
    const {run, file} = this.guide();
    if (run === 'reset') return this.reset();
    if (run === 'approve' || run === 'keep') {
      if (!this.choice) this.view.enter();
      this.input = '';
      for (const key of ['2', 'Enter']) this.choiceKey(key);
      return;
    }
    if (run === 'fix') this.instance = {production: false, defaultSet: false};
    // Back to the script in normal mode, whatever is open. Its unsaved text stays.
    if (this.view?.push) this.close();
    Object.assign(this, {choice: null, question: null, shell: '', input: '', pending: '', count: '', mode: 'normal', connected: true});
    this.edit(file.path);
    this.settle();
    if (run === 'conflict') return this.conflict(file);
    if (run === 'fix' || run === 'push') return this.push(file);
    if (run === 'save') return this.command('w');
    const old = "return 'Hello ' + user.getDisplayName();", next = "return gs.getMessage('Hello {0}', [user.getDisplayName()]);";
    const {lines} = this.buffer, found = lines.findIndex(line => line.includes(old)), row = Math.max(0, found);
    this.remember();
    Object.assign(this.buffer, {row, col: 0});
    lines[row] = found < 0 ? lines[row] + ' // edited' : lines[row].replace(old, next);
    this.say(`Changed line ${row + 1}. Save it with :w`);
  }

  queue() {
    if (!this.jobs.length) return this.info('the queue is empty');
    this.page('queue', ['Press Enter on an unknown job to check it on the instance. This only reads.', '', ...this.jobs.toReversed().flatMap(job => [
      `Job ${job.id}: ${job.result}`,
      `    ${origin}  ${job.file.name}  ${job.file.table}.script`, ''])],
    {row: 2, enter: () => this.info('only a job with an unknown result can be checked')});
  }
  history(file) {
    if (!file.history.length) return this.info('this file has no saved versions');
    const label = entry => `${entry.at}, revision ${entry.revision}, ${entry.local ? 'local text' : 'replaced by a push'}`;
    this.choose('Show which version?', file.history.map(label), answer => {
      const entry = file.history[answer];
      if (entry) this.page('history', entry.text.split('\n'), {label: label(entry) + ' LF', code: true});
    });
  }
  choose(prompt, items, done) { this.choice = {prompt, items, done}; this.input = ''; this.say(''); }
  choiceKey(key) {
    if (key === 'Backspace') this.input = this.input.slice(0, -1);
    else if (/^[\dq]$/.test(key)) this.input += key;
    else if (key === 'Enter' || key === 'Escape') {
      const {done, items} = this.choice, picked = key === 'Enter' ? Number(this.input) - 1 : -1;
      this.choice = null;
      done(picked >= 0 && picked < items.length ? picked : -1);
    }
  }

  tree() {
    const rows = [], seen = new Set(), closed = this.view.closed;
    for (const file of Object.values(this.files)) {
      const parts = file.path.split('/');
      let hidden = false;
      parts.forEach((name, depth) => {
        const path = parts.slice(0, depth + 1).join('/'), folder = depth < 3;
        if (!hidden && !seen.has(path)) {
          seen.add(path);
          const sign = folder ? closed.has(path) ? '+ ' : '- ' : '  ';
          rows.push({path, file: folder ? null : file, text: '  '.repeat(depth) + sign + name + (folder ? '/' : '  ' + this.state(file))});
        }
        if (closed.has(path)) hidden = true;
      });
    }
    return rows;
  }
  enter() {
    const node = this.tree()[this.view.row], {closed} = this.view;
    if (node.file) return this.open(node.file.path);
    if (!closed.delete(node.path)) closed.add(node.path);
  }

  // The shell behind the editor

  shellKey(key) {
    if (key === 'Enter') {
      const line = this.shell;
      this.shell = '';
      if (this.question) {
        const {done, prompt} = this.question;
        this.question = null;
        this.log.push(prompt + line);
        return done(/^y(es)?$/i.test(line.trim()));
      }
      this.log.push('$ ' + line);
      if (line.trim()) this.typed.push(line);
      this.recall = this.typed.length;
      this.run(line.trim());
    } else if (key === 'Backspace') this.shell = this.shell.slice(0, -1);
    else if (key === 'Tab') {
      const [, before, word] = this.shell.match(/^(.*?)([^ ]*)$/);
      const found = Object.keys(this.files).filter(path => path.replaceAll(' ', '\\ ').startsWith(word));
      if (before && found.length) {
        let shared = found[0];
        while (!found.every(name => name.startsWith(shared))) shared = shared.slice(0, -1);
        this.shell = before + shared;
      }
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      this.recall = clamp(this.recall + (key === 'ArrowUp' ? -1 : 1), 0, this.typed.length);
      this.shell = this.typed[this.recall] ?? '';
    } else if (key === 'Escape') this.shell = '';
    else if (key.length === 1) this.shell += key;
    this.log = this.log.slice(-200);
  }
  run(line) {
    const [name, ...words] = line.split(/\s+/);
    const print = (...lines) => this.log.push(...lines);
    const path = text => text.replace(/^['"]|['"]$/g, '').replaceAll('\\ ', ' ').replace(/^(\.|~\/NowSync)\//, '');
    if (!name) return;
    if (name === 'clear') { this.log = []; return; }
    if (name === 'help') return print('nvim <file>            Edit a file', 'nowsync push <file>    Review and push a saved file', 'nowsync help           List the demo commands of nowsync', 'ls, cat <file>, clear  Tab completes file names');
    if (name === 'ls') return print(...Object.keys(this.files));
    if (/^(nvim|vim|vi)$/.test(name)) {
      const wanted = words.length ? path(words.join(' ')) : start;
      return this.files[wanted] ? (this.open(wanted)) : print(`The demo has no file ${wanted}. Try ls`);
    }
    if (name === 'cat') {
      const file = this.files[path(words.join(' '))];
      return file ? print(...file.disk.split('\n')) : print(`cat: ${words.join(' ')}: No such file or directory`);
    }
    if (name !== 'nowsync') return print(`bash: ${name}: command not found`);
    const [action, ...rest] = words, file = this.files[path(rest.join(' '))];
    if (action === 'push' && file) return this.shellPush(file, print);
    if (action === 'diff' && file) return print(...this.unified(file));
    if (action === 'push' || action === 'diff') return print(`Usage: nowsync ${action} <file>. Try ls`);
    if (action === 'open') { print('Opened in neovim'); return this.open(start); }
    if (action && action !== 'help') print(`The demo does not have nowsync ${action}.`);
    print('nowsync open           Open the Script Include in Neovim', 'nowsync diff <file>    Compare the instance with the file', 'nowsync push <file>    Review, then push after a yes');
  }
  unified(file) {
    const a = file.remote.split('\n'), b = file.disk.split('\n');
    const out = compare(a, b).flatMap(([i, j]) => i !== null && j !== null && a[i] === b[j] ? [' ' + a[i]]
      : [...i === null ? [] : ['-' + a[i]], ...j === null ? [] : ['+' + b[j]]]);
    return ['--- server ' + file.now, '+++ ' + file.path, ...out];
  }
  shellBlocked(file, print) {
    const {production, defaultSet} = this.instance, stale = this.stale(file), state = stale ? 'conflict' : 'held';
    const problems = [production && ['production', 'the production check blocked this push; only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again'],
      defaultSet && ['default_set', 'the current update set is the Default set of its scope; choose another one in ServiceNow and push again'],
      stale && ['stale_base', 'the record on the instance has changed, maybe also this text; compare with nowsync diff <file> and choose with nowsync conflict <file>']].filter(Boolean);
    if (!problems.length) return false;
    const job = {id: (this.jobs.at(-1)?.id ?? 0) + 1, file, result: state + ': the update was not sent'};
    this.jobs.push(job);
    print(`Job ${job.id} ${state} ${origin} ${file.table}.script ${problems.map(([code]) => code).join(', ')}`, 'Value: unknown', 'Capture: unknown', ...problems.map(all => all.join(': ')));
    return true;
  }
  shellPush(file, print) {
    if (file.disk === file.base) return print('Nothing to push: the file is the same as its base');
    print(`Checked push ${origin} ${file.table}/${file.id}.script`, 'revision ' + file.now, 'User: ' + named.user, 'Scope: ' + named.scope,
      'Update set: ' + this.set + ' in progress', 'Treat as production: ' + this.instance.production, ...this.unified(file));
    if (this.shellBlocked(file, print)) return;
    this.question = {prompt: 'Continue? [y/N] ', done: yes => {
      if (!yes) return print('Not pushed. The text stays in the file');
      if (this.shellBlocked(file, print)) return;
      const job = {id: (this.jobs.at(-1)?.id ?? 0) + 1, file};
      this.jobs.push(job);
      this.send(file);
      job.result = `verified: the instance has the text as revision ${file.revision}, and the update set Greeting work has captured it`;
      print(`Job ${job.id} verified ${origin} ${file.table}.script`, 'Value: matched', 'Capture: proven');
    }};
  }

  // The screen: rows of [text, style], each exactly as wide as the terminal

  screen() {
    const {cols, rows} = this;
    if (!this.view) {
      const last = (this.question?.prompt ?? '$ ') + this.shell;
      const all = [...this.log.flatMap(line => wrap(line, cols).map(part => [part, /^\+(?!\+)/.test(line) ? 'added' : /^-(?!-)/.test(line) ? 'removed' : ''])),
        ...wrap(last, cols).map(part => [part, ''])];
      const shown = all.slice(-rows), row = shown.length - 1, col = Math.min(shown[row][0].length, cols - 1);
      while (shown.length < rows) shown.push(['', '']);
      return {rows: shown.map(([text, style]) => fit([[text, style]], cols)), cursor: {row, col}};
    }
    let bottom, cursor;
    if (this.choice) {
      const {prompt, items} = this.choice;
      bottom = [prompt, ...items.map((item, n) => `${n + 1}: ${item}`), 'Type number and <Enter> (q or empty cancels): ' + this.input].flatMap(line => wrap(line, cols));
    } else if (this.mode === 'command' || this.mode === 'search') bottom = wrap((this.mode === 'command' ? ':' : '/') + this.input, cols);
    else bottom = this.mode === 'insert' ? ['-- INSERT --'] : this.mode === 'visual' ? [this.whole ? '-- VISUAL LINE --' : '-- VISUAL --'] : wrap(this.message, cols);
    bottom = bottom.slice(-Math.floor(rows / 2));
    const room = rows - bottom.length;
    const body = this.buffer ? this.fileRows(room) : this.view.kind === 'review' ? this.reviewRows(room) : this.pageRows(room);
    cursor = body.cursor;
    if (this.choice || this.mode === 'command' || this.mode === 'search') cursor = {row: rows - 1, col: bottom.at(-1).length};
    const style = this.choice || this.mode !== 'normal' ? '' : this.warned ? 'warn' : '';
    return {rows: [...body.rows, ...bottom.map(line => fit([[line, '']], cols, style))], cursor: {row: cursor.row, col: clamp(cursor.col, 0, cols - 1)}};
  }
  bar(left, right, width = this.cols, style = 'bar') {
    const space = width - right.length - 1;
    const name = left.length > space ? '<' + left.slice(left.length - space + 1) : left;
    return fit([[name.padEnd(space) + ' ' + right, '']], width, style);
  }
  fileRows(room) {
    const b = this.buffer, height = room - 1, width = this.cols - 4;
    b.top = clamp(b.top, Math.max(0, b.row - height + 1), b.row);
    const from = Math.max(0, b.col - width + 1), rows = [];
    const [first, last] = this.mode === 'visual' ? this.selection() : [];
    const code = (line, row) => {
      if (!first || row < first.row || row > last.row) return highlight(line);
      return mark([...highlight(line), [' ', '']], row === first.row ? first.col : 0, row === last.row ? last.col + 1 : Infinity, 'visual');
    };
    for (let n = 0; n < height; n++) {
      const line = b.lines[b.top + n];
      rows.push(line === undefined ? fit([['~', 'dim']], this.cols) : [[String(b.top + n + 1).padStart(3) + ' ', b.top + n === b.row ? 'number' : 'dim'], ...fit(code(line, b.top + n), width, '', from)]);
    }
    const file = this.files[b.path];
    rows.push(this.bar(b.path + (this.modified(b.path) ? ' [+]' : ''), `NowSync ${this.state(file)}  ${b.row + 1},${b.col + 1}`));
    return {rows, cursor: {row: b.row - b.top, col: 4 + b.col - from}};
  }
  pageRows(room) {
    const view = this.view, height = room - 2;
    const lines = view.kind === 'explorer' ? this.tree().map(node => node.text) : view.lines;
    const top = Math.max(0, view.row - height + 1), rows = [fit([[view.label ?? 'NowSync ' + (view.name ?? 'explorer'), '']], this.cols, 'head')];
    for (let n = 0; n < height; n++) {
      const line = lines[top + n];
      rows.push(fit(line === undefined ? [['~', 'dim']] : view.code ? highlight(line) : [[line, '']], this.cols, top + n === view.row ? 'line' : ''));
    }
    rows.push(this.bar(view.kind === 'explorer' ? 'Enter open  d diff  r refresh  :q close' : ':q closes this page', `${view.row + 1},1`));
    return {rows, cursor: {row: 1 + view.row - top, col: 0}};
  }
  reviewRows(room) {
    const {view, cols} = this, rows = [];
    const upper = Math.min(view.lines.length, Math.max(1, room - 8));
    const top = Math.max(0, view.row - upper + 1);
    if (view.lines.length) {
      rows.push(fit([['NowSync ' + view.name, '']], cols, 'head'));
      for (const line of view.lines.slice(top, top + upper)) rows.push(fit([[line, '']], cols));
      rows.push(this.bar('nowsync-local://' + view.name + ' [RO]', view.enter ? 'Enter decides' : 'blocked'));
    }
    const left = Math.floor((cols - 1) / 2), right = cols - 1 - left;
    const sides = view.sides.map(([, text]) => text.split('\n')), pairs = compare(...sides);
    rows.push([...fit([[view.sides[0][0] + ' LF', '']], left, 'head'), ['│', 'dim'], ...fit([[view.sides[1][0] + ' LF', '']], right, 'head')]);
    const height = room - rows.length - 1;
    const changed = pairs.findIndex(([i, j]) => i === null || j === null || sides[0][i] !== sides[1][j]);
    const from = pairs.length > height ? clamp(changed - 2, 0, pairs.length - height) : 0;
    const side = (lines, at, width, other) => {
      if (at === null) return fit([['-'.repeat(width), 'removed']], width);
      const style = other === null ? 'diffadd' : other === lines[at] ? '' : 'diffchange';
      return [[String(at + 1).padStart(3) + ' ', 'dim'], ...fit(highlight(lines[at]), width - 4, style)];
    };
    for (let n = 0; n < height; n++) {
      const pair = pairs[from + n];
      if (!pair) { rows.push([...fit([['~', 'dim']], left), ['│', 'dim'], ...fit([['~', 'dim']], right)]); continue; }
      const [i, j] = pair, a = i === null ? null : sides[0][i], b = j === null ? null : sides[1][j];
      rows.push([...side(sides[0], i, left, b), ['│', 'dim'], ...side(sides[1], j, right, a)]);
    }
    rows.push(this.bar(':q closes this ' + (view.push ? 'review' : 'comparison'), 'All'));
    return {rows, cursor: {row: view.lines.length ? 1 + view.row - top : 0, col: 0}};
  }
}

const help = `This is a small imitation of Neovim. Nothing leaves this page.
The plugin also shows the base text in diff and conflict.

Move      h j k l  w b e  0 ^ $  gg G  /text n
Edit      i a I A o O  x D C  dd cc yy p  dw cw ciw  u Ctrl-r
Select    v V  then d y c p > < ~ u U J  or :s/old/new/g
Save      :w     Quit  :q  :q!  :wq     Replace  :%s/old/new/g

:NowSyncLocal push       Review the saved text and push it
:NowSyncLocal diff       Compare the file with the instance
:NowSyncLocal explorer   Browse the workspace
:NowSyncLocal history    Show a version that a push replaced
:NowSyncLocal report     List the records in the update set
:NowSyncLocal info       Show the record of this file
:NowSyncLocal queue      List the pushes

Tab completes commands. :q closes this page.`.split('\n');
