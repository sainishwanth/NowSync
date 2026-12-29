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
  // Each question, action and closing starts a new turn. Whatever comes back in a later turn is out of date.
  let turn = 0;
  let running = 0; // the turn of the action that has not finished
  let waiting:KeyboardEvent[]|undefined; // set until the rows are those of the typed text, with the keys meant for them
  let seen:{parts:unknown[]; loaded:boolean} = {parts:[], loaded:true}; // the page that the rows were made for
  let form:string|undefined; // what the worker calls the form in it, if the rows are for a record
  let previous:HTMLElement|undefined;
  let taken = 0; // how often the page has just taken the focus
  let frames:HTMLIFrameElement[] = []; // the classic frames that were found
  let held:string|undefined; // a key that was pressed in the palette and is still down
  let below:Window|undefined; // the frame that gets the rest of that key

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
  // Names come from the instance and can have any length. Do not cut half a character.
  const brief = (text:string) => text.length > 200 ? text.slice(0, 200).replace(/[\ud800-\udbff]$/, '')+'…' : text;
  const say = (text:string) => status.replaceChildren(...shown(text));

  // look describes the page and its classic frame, where the worker looks for the form too: each document, its URL and its record.
  // The shell can keep the frame in open shadow roots. That search is slow on a large page, so a known frame is not searched again.
  function look() {
    if (!frames.length || frames.some(frame => !frame.isConnected)) {
      frames = [];
      const roots:(Document|ShadowRoot)[] = [document];
      for (const root of roots) {
        frames.push(...root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]'));
        for (const element of root.querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    const pages:(Document|null)[] = [document, ...frames.map(frame => frame.contentDocument)];
    return {parts:pages.flatMap(page => [page, page?.location?.href, (page?.getElementById('sys_uniqueValue') as HTMLInputElement|null|undefined)?.value]),
      loaded:pages.every(page => !page || page.readyState === 'complete')};
  }
  const same = ({parts}:typeof seen, but = -1) => parts.length === seen.parts.length && parts.every((part, i) => part === seen.parts[i] || i === but);
  // Rows without a record fit any page. The URL of the top page, part 1, counts only if that page is the form: then it has an id, part 2.
  const moved = (now = look()) => !same(now, seen.parts[2] === undefined ? 1 : -1);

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
        ...shown(brief(row.name ?? 'Name not shown to you')), ' ',
        el('span', 'kind', `${row.kind} · `, ...shown(brief(row.scope ?? 'Scope not shown to you')))]));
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

  // ask closes the palette if the form has moved on, and gives no answer if the turn is over.
  async function ask(message:object): Promise<any> {
    const mine = turn;
    // The extension may have been reloaded.
    const reply:any = await (async () => chrome.runtime.sendMessage(message))().catch(() => undefined);
    if (mine !== turn) return;
    if (form !== undefined && moved()) return close(false);
    return !reply || reply.dropped ? {problem:'internal_error'} : reply;
  }

  // A refresh asks again for the same text, because the page got a form or another URL. It keeps the row that the user has chosen,
  // the result of an action, and the form that the rows on screen are for.
  async function query(refresh = false, keys:KeyboardEvent[] = []) {
    turn++;
    results = false;
    waiting = keys;
    if (!refresh) say('');
    const reply = await ask({do:'palette-query', text:input.value});
    if (!reply) return;
    // Typing changes the rows, never the form that queued keys belong to.
    if (form !== undefined && reply.form !== undefined && reply.form !== form) return close(false);
    const now = look();
    if (form !== undefined && moved(now)) return close(false);
    if (!same(now)) {
      seen = now;
      return query(refresh, keys);
    }
    waiting = undefined;
    form ??= reply.form;
    const chosen = refresh && (active || keys.length) ? rows[active]?.title : undefined;
    const empty = !rows.length;
    draw(reply.rows ?? []);
    const note = !reply.rows ? failed : rows.length ? '' : 'No matching commands';
    if (note || empty || !refresh) say(note);
    if (chosen !== undefined) {
      const at = rows.findIndex(row => row.title === chosen);
      if (at < 0) return;
      select(at);
    }
    keys.forEach(onKey);
  }

  async function run(row:Row, background:boolean) {
    if (waiting || running === turn) return;
    if (form !== undefined && moved()) return close(false);
    const mine = running = ++turn;
    if (row.copy !== undefined) {
      const copied = await navigator.clipboard.writeText(row.copy).then(() => true, () => false);
      if (mine !== turn) return;
      say(copied ? 'Copied' : 'The browser could not copy this. Try again.');
      if (copied) return setTimeout(() => { if (mine === turn) close(true); }, 700);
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
      if (!reply) return;
      if (!reply.problem) return close(true);
      say(failed);
    } else if (row.run === 'fields') {
      const reply = await ask({do:'palette-fields', form});
      if (!reply) return;
      if (!reply.status && !reply.problem) return close(false);
      say(reply.status ?? failed);
    } else {
      say('Opening…');
      const reply = await ask({do:'palette-editor', form});
      if (!reply) return;
      say(reply.status ?? failed);
    }
    running = 0;
  }

  function onKey(event:KeyboardEvent) {
    const {key} = event, last = rows.length - 1;
    const next = {ArrowDown:active < last ? active + 1 : 0, ArrowUp:active > 0 ? active - 1 : last, Home:0, End:last}[key];
    if (waiting && (next !== undefined || key === 'Enter')) waiting.push(event);
    else if (next !== undefined) select(next);
    else if (key === 'Escape' && !results) close(true);
    else if (key === 'Escape' || key === 'Backspace' && results && !input.value) void query();
    else if (key === 'Enter') {
      // A key that is held down is still one press.
      if (rows[active] && !event.repeat) void run(rows[active], mac ? event.metaKey : event.ctrlKey);
    }
    // Tab has nowhere to go: the box is the only control.
    else if (key !== 'Tab') return;
    event.preventDefault();
  }

  // The page can take the focus, for example a form that finishes loading. Then the box takes it back.
  // The fields panel may have the focus. It takes it when it opens.
  const lost = () => host?.isConnected && document.hasFocus() && document.activeElement !== host;
  function hold() {
    if (!lost()) return;
    if (focused()?.hasAttribute('data-nowsync-panel')) close(false);
    else input.focus();
  }
  // This happens before the next key. A page that does not give up wins after 50 times, or the two would never stop.
  function keepFocus() {
    if (++taken > 50) return;
    queueMicrotask(hold);
    if (taken === 1) setTimeout(() => {
      taken = 0;
      hold();
      if (!lost()) return;
      close(false);
      void ask({do:'palette-lost'});
    });
  }

  function release() {
    for (const name of keys) below?.removeEventListener(name, onKeys, true);
    held = below = undefined;
  }

  function close(restore:boolean) {
    turn++;
    const page = previous?.ownerDocument as any;
    if (page) delete page.nowsyncFocus;
    // The focus goes back into the frame, and so does the rest of a key that is still down.
    if (held && page?.defaultView && page.defaultView !== window) {
      below = page.defaultView as Window;
      for (const name of keys) below.addEventListener(name, onKeys, true);
    }
    host?.remove();
    // The script stays as long as the page. So let go of the box, the rows and the documents.
    host = input = list = status = undefined!;
    rows = options = [];
    waiting = undefined;
    form = undefined;
    seen = {parts:[], loaded:true};
    frames = [];
    if (restore && previous?.isConnected) previous.focus();
    previous = undefined;
  }

  const css = '@tokens'+` /* the build puts tokens.css here */
    :host{all:initial}
    .back{position:fixed;inset:0;z-index:2147483647;font:13px/18px var(--sans);color:var(--text)}
    .back *{box-sizing:border-box}
    .box{position:absolute;top:min(10vh,80px);left:50%;transform:translateX(-50%);width:min(520px,calc(100vw - 16px));max-height:80vh;display:flex;flex-direction:column;background:var(--surface);border-radius:var(--r-xl);box-shadow:var(--shadow-2);overflow:hidden}
    input{flex:none;width:100%;border:0;border-bottom:1px solid var(--line);background:none;color:inherit;font:17px/24px var(--sans);padding:12px 16px;outline:none}
    input::placeholder{color:var(--text-2);opacity:1}
    [role=listbox]{overflow:auto;flex:1;min-height:0}
    [role=group]{padding:4px}
    [role=group]::before{content:attr(aria-label);display:block;padding:4px 12px;color:var(--text-2);font-size:11px;line-height:15px;font-weight:600}
    [role=option]{padding:6px 12px;border-radius:var(--r-s);cursor:pointer;overflow-wrap:anywhere}
    [role=option]:hover{background:var(--fill)}
    [role=option][aria-selected=true]{background:var(--select);color:var(--on-accent)}
    .kind{color:var(--text-2)}
    .ctrl,[role=status]{color:var(--warn)}
    [aria-selected=true] :is(.kind,.ctrl){color:inherit}
    [role=status]{flex:none;max-height:30vh;overflow:auto;padding:6px 16px;font-size:12px;line-height:17px;overflow-wrap:anywhere}
    [role=status]:empty{padding:0}
    footer{flex:none;padding:8px 16px;color:var(--text-2);font-size:11px;line-height:15px;border-top:1px solid var(--line)}
    @media (forced-colors:active){
      .box{border:1px solid CanvasText}
      [role=option][aria-selected=true]{outline:2px solid Highlight;outline-offset:-2px}
    }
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
    release();
    previous = focused();
    // The fields panel gives the focus back later to where it is noted here.
    if (previous?.ownerDocument) (previous.ownerDocument as any).nowsyncFocus = previous;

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
    input.addEventListener('blur', keepFocus);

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
    if (document.activeElement !== host) input.focus(); // a field can take it back once
    if (document.activeElement !== host) return close(false); // a dialog of the page can keep it for good
    seen = look();
    void query();
  }

  // On the window, so that the page's own shortcuts do not see these keys.
  const onKeys = (event:KeyboardEvent) => {
    if (!event.isTrusted) return;
    if (host && !host.isConnected) close(false);
    if (!host || event.target !== host && event.key !== 'Escape') {
      // The rest of a key that closed the palette is not for the page. A new press is.
      if (!held || event.key !== held) return;
      if (event.type === 'keydown' && !event.repeat) return release();
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.type === 'keyup') release();
      return;
    }
    event.stopImmediatePropagation();
    if (event.type === 'keydown') held = event.key;
    if (event.type === 'keyup' && event.key === held) held = undefined;
    if (event.type === 'keydown' && !event.isComposing) onKey(event);
  };
  // The fields panel can lie above the palette.
  const onPointer = (event:PointerEvent) => { if (host && event.isTrusted && event.target !== host) close(true); };
  // A dialog of the page that keeps the focus to itself must not hear that the box has it.
  const onFocus = (event:FocusEvent) => {
    if (host && event.target === host) event.stopImmediatePropagation();
    else if (event.target === window) keepFocus(); // the user comes back from another window
  };
  const onLeave = () => close(false);
  const onStorage = (changes:Record<string,chrome.storage.StorageChange>, area:string) => {
    if (area !== 'local' || !changes.origins) return;
    const origins = changes.origins.newValue;
    if (!Array.isArray(origins) || !origins.includes(location.origin)) teardown();
  };
  const onMessage = (message:any, _sender:unknown, reply:(answer:object) => void) => {
    if (message?.do === 'palette-disconnect') teardown();
    if (message?.do !== 'toggle-palette' && message?.do !== 'open-palette') return;
    if (host && !host.isConnected) close(false);
    // The fields script hears this message too. The answer tells the worker that a palette did.
    if (host && message.do === 'toggle-palette') {
      close(true);
      return reply({palette:true});
    }
    if (host) input.focus(); else openPalette();
    reply(host ? {palette:true} : {problem:'focus_taken'});
  };
  const keys = ['keydown', 'keypress', 'keyup'] as const, leaving = ['pagehide', 'beforeunload'], changing = ['hashchange', 'popstate'];
  const focusing = ['focus', 'focusin'] as const;
  function teardown() {
    close(false);
    release();
    for (const name of keys) window.removeEventListener(name, onKeys, true);
    for (const name of focusing) window.removeEventListener(name, onFocus, true);
    for (const name of leaving) window.removeEventListener(name, onLeave);
    for (const name of changing) window.removeEventListener(name, check);
    document.removeEventListener('pointerdown', onPointer, true);
    clearInterval(watch);
    if (chrome.runtime?.id) {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorage);
    }
    delete (window as any)[guardKey];
  }

  function check() {
    if (!host) return;
    if (!host.isConnected) return close(false); // the page replaced its body
    const now = look();
    if (form !== undefined && moved(now)) return close(false);
    if (results || waiting || running === turn) return;
    if (same(now) && (form !== undefined || seen.loaded || !now.loaded)) return;
    seen = now;
    void query(true);
  }
  // Chrome leaves this script running after an extension reload. A workspace changes its URL without an event,
  // and a form in the frame can change or get ready later.
  let rest = 0; // how often to skip the check after a slow one, so that it takes at most about 5 % of the time
  const watch = setInterval(() => {
    if (!chrome.runtime?.id) return teardown();
    if (rest-- > 0) return;
    const began = Date.now();
    check();
    rest = Math.floor((Date.now() - began) / 25);
  }, 500);
  for (const name of keys) window.addEventListener(name, onKeys, true);
  for (const name of focusing) window.addEventListener(name, onFocus, true);
  for (const name of leaving) window.addEventListener(name, onLeave);
  for (const name of changing) window.addEventListener(name, check);
  document.addEventListener('pointerdown', onPointer, true);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorage);
})();
