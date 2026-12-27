// Shows demo.js in the page and gives it the keys.
import {Demo} from './demo.js';

const box = document.querySelector('#demo'), output = box.querySelector('pre'), input = box.querySelector('textarea'), status = box.querySelector('[role=status]');
const demo = new Demo();

function measure() {
  const probe = document.createElement('span');
  probe.textContent = 'x'.repeat(100);
  output.replaceChildren(probe);
  const width = probe.getBoundingClientRect().width / 100;
  demo.size(Math.max(30, Math.min(110, Math.floor(output.clientWidth / width))), 26);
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
  output.classList.toggle('insert', !['normal', 'visual'].includes(demo.mode) || !demo.view);
  const said = demo.choice ? `${demo.choice.prompt} ${demo.choice.items.map((item, n) => `${n + 1}: ${item}`).join(', ')}` : demo.message;
  if (status.textContent !== said) status.textContent = said;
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
  const {run, key} = button.dataset;
  if (key) press(key);
  else if (run === 'reset') { demo.reset(); draw(); }
  else {
    if (!demo.view) demo.open('acmedev/x_acme_app/sys_script_include/GreetingService.script.js');
    demo.choice = null;
    demo.mode = 'normal';
    demo.settle();
    if (demo.views.length > 1) demo.close();
    if (run === 'edit') {
      const old = "return 'Hello ' + user.getDisplayName();", next = "return gs.getMessage('Hello {0}', [user.getDisplayName()]);";
      const row = demo.buffer.lines.findIndex(line => line.includes(old));
      if (row < 0) demo.say('This edit is already in the file. Reset starts again');
      else {
        demo.remember();
        Object.assign(demo.buffer, {row, col: 4});
        demo.buffer.lines[row] = demo.buffer.lines[row].replace(old, next);
        demo.say('Changed line ' + (row + 1) + '. Save it with :w');
      }
    } else demo.command(run);
    draw();
  }
  if (!matchMedia('(pointer: coarse)').matches) input.focus({preventScroll: true});
});

box.hidden = false;
const resize = () => { measure(); draw(); };
addEventListener('resize', resize);
document.fonts.ready.then(resize);
