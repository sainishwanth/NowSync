// Shows demo.js in the page and gives it the keys: the editor, the instance beside it, and the button for the next step.
import {Demo, compare} from './demo.js';

const box = document.querySelector('#demo'), output = box.querySelector('.term pre'), input = box.querySelector('textarea'), status = box.querySelector('.guide [role=status]'), spoken = box.querySelector('.hidden');
const demo = new Demo();

function measure() {
  const probe = document.createElement('span');
  probe.textContent = 'x'.repeat(100);
  output.replaceChildren(probe);
  const width = probe.getBoundingClientRect().width / 100;
  demo.size(Math.max(30, Math.min(110, Math.floor(output.clientWidth / width))), innerWidth <= 560 ? 20 : 24);
}
function draw() {
  const {rows, cursor} = demo.screen();
  output.replaceChildren(...rows.flatMap((row, y) => {
    let x = 0;
    const parts = row.flatMap(([text, style]) => {
      const at = cursor.row === y && cursor.col >= x && cursor.col < x + text.length ? cursor.col - x : -1;
      x += text.length;
      const pieces = at < 0 ? [[text, style]] : [[text.slice(0, at), style], [text[at], style + ' cursor'], [text.slice(at + 1), style]];
      return pieces.filter(([piece]) => piece).map(([piece, name]) => {
        const span = document.createElement('span');
        span.textContent = piece;
        span.className = name;
        return span;
      });
    });
    return [...parts, '\n'];
  }));
  for (const button of box.querySelectorAll('[data-spoil]')) {
    const {spoil} = button.dataset;
    if (spoil !== 'colleague') button.setAttribute('aria-pressed', demo.instance[spoil]);
  }
  output.classList.toggle('insert', !['normal', 'visual'].includes(demo.mode) || !demo.view);
  const {label, say} = demo.guide();
  next.textContent = label;
  if (status.textContent !== say) status.textContent = say;
  // The terminal itself is only a picture for a screen reader, so its messages and pages are said here.
  const {choice, view} = demo, page = view?.kind === 'review' || view?.kind === 'page' ? view.lines.filter(Boolean).join('. ') : '';
  const said = choice ? `${choice.prompt} ${choice.items.map((item, n) => `${n + 1}: ${item}`).join(', ')}` : page || demo.message;
  if (spoken.textContent !== said) spoken.textContent = said;
  instance();
}
const next = box.querySelector('[data-step]'), show = name => box.querySelector(`[data-show=${name}]`);
let shown = '';
function instance() {
  const file = Object.values(demo.files).find(file => file.name === 'GreetingService');
  const set = (name, text) => { if (show(name).textContent !== text) show(name).textContent = text; };
  set('revision', String(file.now));
  set('set', demo.set.replace(/ \(.*/, '') + (demo.instance.production ? ' (treated as production)' : ''));
  set('captured', demo.entries.map(file => file.name).join(', ') || 'Nothing yet');
  if (file.remote === shown) return;
  const before = shown.split('\n'), lines = file.remote.split('\n');
  const same = new Set(compare(before, lines).filter(([i, j]) => i !== null && j !== null && before[i] === lines[j]).map(([, j]) => j));
  show('script').replaceChildren(...lines.map((line, n) => {
    const row = document.createElement('span');
    row.textContent = line + '\n';
    if (shown && !same.has(n)) row.className = 'fresh';
    return row;
  }));
  shown = file.remote;
}
function press(...keys) { for (const key of keys) demo.key(key); draw(); }

const special = new Set(['Enter', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
input.addEventListener('keydown', event => {
  if (event.isComposing || event.metaKey || event.altKey && !event.ctrlKey) return;
  let key = event.key;
  if (event.ctrlKey && !event.altKey) {
    if (key === '[') key = 'Escape';
    else if (key === 'r' && demo.buffer && demo.mode === 'normal') key = 'redo';
    else return;
  } else if (key === 'Tab') {
    // In normal mode Tab leaves the terminal, so that the keyboard is never caught in it.
    if (event.shiftKey || !(demo.view ? ['insert', 'command'].includes(demo.mode) : demo.shell)) return;
  } else if (key.length !== 1 && !special.has(key)) return;
  event.preventDefault();
  press(key);
});
// Phone keyboards and pasted text arrive here.
input.addEventListener('input', event => {
  if (event.isComposing) return;
  press(...[...input.value.replaceAll('\r', '')].map(c => c === '\n' ? 'Enter' : c));
  input.value = '';
});
input.addEventListener('compositionend', () => { press(...input.value); input.value = ''; });
output.addEventListener('click', () => { if (!String(getSelection())) input.focus({preventScroll: true}); });

for (const button of box.querySelectorAll('button')) button.addEventListener('click', () => {
  const {key, spoil} = button.dataset, type = key || button.dataset.run;
  if (key) press(key);
  else if (spoil === 'colleague') demo.colleague();
  else if (spoil) demo.instance[spoil] = !demo.instance[spoil];
  else if (type) demo.help();
  else demo.step();
  draw();
  if (type && !matchMedia('(pointer: coarse)').matches) input.focus({preventScroll: true});
});

// The editors. Pictures in a closed tab are not loaded.
const list = document.querySelector('[role=tablist]'), tabs = [...list.children];
function choose(tab, focus) {
  for (const each of tabs) {
    const on = each === tab;
    each.setAttribute('aria-selected', on);
    each.tabIndex = on ? 0 : -1;
    document.getElementById(each.getAttribute('aria-controls')).hidden = !on;
  }
  if (focus) tab.focus();
  if (tab === tabs[0]) resize();
}
list.addEventListener('click', event => { if (event.target.role === 'tab') choose(event.target); });
list.addEventListener('keydown', event => {
  const by = {ArrowRight: 1, ArrowLeft: -1}[event.key];
  if (!by) return;
  event.preventDefault();
  choose(tabs[(tabs.indexOf(document.activeElement) + by + tabs.length) % tabs.length], true);
});

choose(tabs.find(tab => '#' + tab.getAttribute('aria-controls') === location.hash) ?? tabs[0]);
function resize() { if (output.clientWidth) { measure(); draw(); } }
addEventListener('resize', resize);
document.fonts.ready.then(resize);
