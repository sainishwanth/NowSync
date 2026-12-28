// The command palette, in the top document only. The worker decides which commands a page has and builds every URL.
// Classic script: no imports, so shown() and el() repeat those of form-fields.ts.
(() => {
  if (window !== window.top) return;
  const guardKey = '__nowsyncCommandPalette';
  if ((window as any)[guardKey]) return;
  (window as any)[guardKey] = true;

  // A command has a title and one of copy, open, run and find. A script found has open, and a name and scope if they may be read.
  type Row = {group:string; title?:string; copy?:string; open?:object; run?:'fields'|'editor'; find?:string; name?:string; kind?:string; scope?:string};

  const failed = 'NowSync did not answer. Reload the page and try again.';
  const mac = /Mac/.test(navigator.platform);
  let host:HTMLElement|undefined; // set while the palette is open
  let input:HTMLInputElement, list:HTMLElement, status:HTMLElement;
  let rows:Row[] = [], options:HTMLElement[] = [], active = 0;
  let results = false; // the rows are scripts found, not commands
  let turn = 0;
  let loading:{enter?:'here'|'background'}|undefined; // set until the rows are those of the typed text, with an early Enter
  let openedHref = '';
  let previous:HTMLElement|undefined;
  let bye:ReturnType<typeof setTimeout>|undefined;

  function el(tag:string, className = '', ...children:(string|Node)[]) {
    const node = document.createElement(tag);
    node.className = className;
    node.append(...children);
    return node;
  }
  // Make control and bidi characters visible as <U+XXXX>.
  function shown(text:string): (string|Node)[] {
    return text.replaceAll('\r\n', '\n').split(/([^\P{C}\n\t]|[\p{Zl}\p{Zp}])/u).map((part, i) =>
      i % 2 ? el('i', 'ctrl', `<U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`) : part
    );
  }
  const say = (text:string) => status.replaceChildren(...shown(text));

  function select(index:number) {
    options[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = options[active];
    option?.setAttribute('aria-selected', 'true');
    option?.scrollIntoView({block:'nearest'});
    if (option) input.setAttribute('aria-activedescendant', option.id);
    else input.removeAttribute('aria-activedescendant');
  }

  function draw(next:Row[]) {
    rows = next;
    const groups:HTMLElement[] = [];
    options = rows.map((row, i) => {
      const option = el('div', '', ...(row.title !== undefined ? shown(row.title) : [
        ...shown(row.name ?? 'Name not shown to you'), ' ',
        el('span', 'kind', `${row.kind} · `, ...shown(row.scope ?? 'Scope not shown to you'))]));
      option.id = 'option'+i;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.addEventListener('click', event => { if (event.isTrusted) void run(row, false); });
      if (!i || row.group !== rows[i-1].group) {
        const group = el('div');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', row.group);
        groups.push(group);
      }
      groups.at(-1)!.append(option);
      return option;
    });
    list.replaceChildren(...groups);
    list.setAttribute('aria-label', results ? 'Scripts' : 'Commands');
    select(0);
  }

  // ask drops an answer that is not to the last question, or that comes after closing or a page change.
  async function ask(message:object): Promise<any> {
    const mine = ++turn;
    // The extension may have been reloaded.
    const reply:any = await (async () => chrome.runtime.sendMessage(message))().catch(() => undefined);
    if (host && mine === turn && location.href === openedHref && !reply?.dropped) return reply ?? {problem:'internal_error'};
  }

  async function query() {
    results = false;
    const mine:typeof loading = loading = {};
    say('');
    const reply = await ask({do:'palette-query', text:input.value});
    if (!reply) return;
    loading = undefined;
    draw(reply.rows ?? []);
    say(!reply.rows ? failed : rows.length ? '' : 'No matching commands');
    if (mine.enter && rows.length) void run(rows[0], mine.enter === 'background');
  }

  async function run(row:Row, background:boolean) {
    if (location.href !== openedHref) return close(false);
    const mine = ++turn;
    loading = undefined;
    if (row.copy !== undefined) {
      const copied = await navigator.clipboard.writeText(row.copy).then(() => true, () => false);
      if (mine !== turn) return;
      say(copied ? 'Copied' : 'The browser could not copy this. Try again.');
      if (copied) bye = setTimeout(() => close(true), 700);
    } else if (row.find !== undefined) {
      say('Searching…');
      const reply = await ask({do:'palette-find', text:row.find});
      if (!reply) return;
      if (reply.matches) {
        results = true;
        draw(reply.matches.map((match:object) => ({...match, group:'Scripts'})));
      }
      say(reply.notice ?? failed);
    } else if (row.open) {
      const reply = await ask({do:'palette-open', ...row.open, background});
      if (reply?.problem) say(failed);
      else if (reply) close(true);
    } else if (row.run === 'fields') {
      // The panel takes the focus, and gives it back later to where it is now.
      previous?.focus();
      const reply = await ask({do:'palette-fields'});
      if (!reply) return;
      if (!reply.status && !reply.problem) return close(false);
      input.focus();
      say(reply.status ?? failed);
    } else {
      say('Opening…');
      const reply = await ask({do:'palette-editor'});
      if (reply) say(reply.status ?? failed);
    }
  }

  function onKey(event:KeyboardEvent) {
    const {key} = event, last = rows.length - 1;
    const next = {ArrowDown:active < last ? active + 1 : 0, ArrowUp:active > 0 ? active - 1 : last, Home:0, End:last}[key];
    if (next !== undefined) select(next);
    else if (key === 'Escape' && !results) close(true);
    else if (key === 'Escape' || key === 'Backspace' && results && !input.value) void query();
    else if (key === 'Enter') {
      const background = mac ? event.metaKey : event.ctrlKey;
      if (loading) loading.enter = background ? 'background' : 'here';
      else if (rows[active]) void run(rows[active], background);
    }
    // Tab has nowhere to go: the box is the only control.
    else if (key !== 'Tab') return;
    event.preventDefault();
  }

  function close(restore:boolean) {
    turn++;
    clearTimeout(bye);
    host?.remove();
    host = undefined;
    rows = options = [];
    if (restore && previous?.isConnected) previous.focus();
    previous = undefined;
  }

  const css = `
    :host{all:initial}
    .back{position:fixed;inset:0;z-index:2147483647;font:13px/1.45 system-ui,sans-serif;color:#edf4fb}
    .back *{box-sizing:border-box}
    .box{position:absolute;top:min(10vh,80px);left:50%;transform:translateX(-50%);width:min(520px,calc(100vw - 16px));max-height:80vh;display:flex;flex-direction:column;background:#0c1521;border:1px solid #8eb4d4;border-radius:10px;box-shadow:0 16px 48px rgba(0,0,0,.55);overflow:hidden}
    input{flex:none;width:100%;border:0;border-bottom:2px solid #58dcff;background:#121f30;color:inherit;font:15px/1.4 system-ui,sans-serif;padding:12px 14px;outline:none}
    input::placeholder{color:#a8bbce;opacity:1}
    [role=listbox]{overflow:auto;flex:1;min-height:0}
    [role=group]{padding:4px 0}
    [role=group]::before{content:attr(aria-label);display:block;padding:4px 14px;color:#56e2bd;font-size:11px;font-weight:700}
    [role=option]{padding:6px 14px;cursor:pointer;overflow-wrap:anywhere}
    [role=option]:hover{background:#1b3046}
    [role=option][aria-selected=true]{background:#294662;box-shadow:inset 3px 0 #58dcff}
    .kind{color:#a8bbce}
    .ctrl,[role=status]{color:#ffd08a}
    [role=status]{flex:none;max-height:30vh;overflow:auto;padding:6px 14px;font-size:12px;overflow-wrap:anywhere}
    [role=status]:empty{padding:0}
    footer{flex:none;padding:6px 14px;color:#a8bbce;font-size:11px;border-top:1px solid #27374a}
  `;

  // The shell keeps its frame in open shadow roots, and the browser forgets the focus inside a frame that loses it.
  function focused() {
    let at = document.activeElement as HTMLElement|null, next = at;
    while (next && next.tagName !== 'BODY') {
      at = next;
      next = (at.shadowRoot ?? (at as HTMLIFrameElement).contentDocument)?.activeElement as HTMLElement|null|undefined ?? null;
    }
    return at ?? undefined;
  }

  function openPalette() {
    previous = focused();
    openedHref = location.href;

    input = el('input') as HTMLInputElement;
    list = el('div');
    list.id = 'list';
    status = el('div');
    const attributes:[HTMLElement,Record<string,string>][] = [
      [input, {role:'combobox', 'aria-label':'Command', 'aria-autocomplete':'list', 'aria-expanded':'true', 'aria-controls':'list',
        autocomplete:'off', spellcheck:'false', placeholder:'Type a command, a table or part of a script name'}],
      [list, {role:'listbox'}],
      [status, {role:'status', 'aria-live':'polite'}],
    ];
    const box = el('div', 'box', input, list, status,
      el('footer', '', `↑ ↓ choose · Enter run · ${mac ? 'Cmd' : 'Ctrl'}+Enter background tab · Esc close or go back`));
    attributes.push([box, {role:'dialog', 'aria-modal':'true', 'aria-label':'Command palette'}]);
    for (const [node, values] of attributes) for (const [name, value] of Object.entries(values)) node.setAttribute(name, value);
    input.addEventListener('input', event => { if (event.isTrusted) void query(); });

    const back = el('div', 'back', box);
    // Close on the whole click. After only the press, the rest of the click would reach the page below.
    let pressed = false;
    back.addEventListener('mousedown', event => {
      pressed = event.isTrusted && event.target === back;
      if (event.target !== input) event.preventDefault(); // the focus stays in the box
    });
    back.addEventListener('click', event => { if (event.isTrusted && pressed && event.target === back) close(true); });

    host = el('div');
    host.setAttribute('data-nowsync-palette', '1');
    host.attachShadow({mode:'closed'}).append(el('style', '', css), back);
    (document.body ?? document.documentElement).append(host);
    input.focus();
    void query();
  }

  // On the window, so that the page's own shortcuts do not see these keys.
  const onKeys = (event:KeyboardEvent) => {
    if (!host || !event.isTrusted || event.target !== host && event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    if (event.type === 'keydown' && !event.isComposing) onKey(event);
  };
  // The fields panel can lie above the palette.
  const onPointer = (event:PointerEvent) => { if (host && event.isTrusted && event.target !== host) close(true); };
  const onLeave = () => close(false);
  const onStorage = (changes:Record<string,chrome.storage.StorageChange>, area:string) => {
    if (area !== 'local' || !changes.origins) return;
    const origins = changes.origins.newValue;
    if (!Array.isArray(origins) || !origins.includes(location.origin)) teardown();
  };
  const onMessage = (message:any, _sender:unknown, reply:(answer:object) => void) => {
    if (message?.do === 'palette-disconnect') teardown();
    if (message?.do !== 'toggle-palette') return;
    if (host) close(true); else openPalette();
    // The fields script hears this message too. The answer tells the worker that a palette did.
    reply({palette:true});
  };
  const keys = ['keydown', 'keypress', 'keyup'] as const, leaving = ['pagehide', 'beforeunload', 'hashchange', 'popstate'];
  function teardown() {
    close(false);
    for (const name of keys) window.removeEventListener(name, onKeys, true);
    for (const name of leaving) window.removeEventListener(name, onLeave);
    document.removeEventListener('pointerdown', onPointer, true);
    clearInterval(watch);
    if (chrome.runtime?.id) {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorage);
    }
    delete (window as any)[guardKey];
  }

  // Chrome leaves this script running after an extension reload. A workspace changes its URL without an event.
  const watch = setInterval(() => {
    if (!chrome.runtime?.id) teardown();
    else if (host && location.href !== openedHref) close(false);
  }, 500);
  for (const name of keys) window.addEventListener(name, onKeys, true);
  for (const name of leaving) window.addEventListener(name, onLeave);
  document.addEventListener('pointerdown', onPointer, true);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorage);
})();
