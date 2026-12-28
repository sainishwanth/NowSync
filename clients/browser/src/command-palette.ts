// Top document only. Classic script: it cannot import, so the worker owns commands and URLs.
// shown() matches form-fields.ts. A shared module would not load in this classic script.
(() => {
  try { if (window !== window.top) return; } catch { return; }
  const guardKey = '__nowsyncCommandPalette';
  if ((window as any)[guardKey]) return;
  (window as any)[guardKey] = true;

  type Row = {group?:string; title?:string; copy?:string; open?:{kind?:string; table?:string; id?:string; value?:string; key?:string}; run?:string; find?:string};
  type Match = {name?:string; scope?:string; kind?:string; open?:Row['open']};

  let open = false;
  let mode:'commands'|'results' = 'commands';
  let seq = 0;
  let active = 0;
  let openedHref = '';
  let previous:HTMLElement|null = null;
  let host:HTMLElement|null = null;
  let input:HTMLInputElement|null = null;
  let list:HTMLElement|null = null;
  let status:HTMLElement|null = null;
  let commandRows:Row[] = [];
  let resultRows:Match[] = [];
  let optionEls:HTMLElement[] = [];
  let bye:ReturnType<typeof setTimeout>|undefined;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');

  function el(tag:string, className?:string, ...children:(string|Node)[]) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (children.length) node.append(...children);
    return node;
  }
  // Control and bidi characters are shown as <U+XXXX>. Copied text is unchanged.
  function shown(text:string): (string|Node)[] {
    return text.replaceAll('\r\n', '\n').split(/([^\P{C}\n\t]|[\p{Zl}\p{Zp}])/u).map((part, i) =>
      i % 2 ? el('i', 'ctrl', `<U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`) : part
    );
  }
  const rows = () => mode === 'results' ? resultRows : commandRows;

  function paint() {
    if (!input) return;
    if (active >= optionEls.length) active = 0;
    optionEls.forEach((item, index) => {
      item.className = index === active ? 'on' : '';
      item.setAttribute('aria-selected', String(index === active));
    });
    if (optionEls[active]) input.setAttribute('aria-activedescendant', optionEls[active].id);
    else input.removeAttribute('aria-activedescendant');
    optionEls[active]?.scrollIntoView({block:'nearest'});
  }

  function option(index:number, label:(string|Node)[], row:Row|Match) {
    const item = el('div', index === active ? 'on' : '', ...label);
    item.id = 'o'+index;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(index === active));
    item.addEventListener('pointerdown', event => { if (event.isTrusted && event.button === 0) event.preventDefault(); });
    item.addEventListener('click', event => {
      if (!event.isTrusted || event.button !== 0) return;
      event.stopPropagation();
      active = index;
      void run(row, false);
    });
    return item;
  }

  function grouped(entries:{group:string; node:HTMLElement}[]) {
    if (!list) return;
    list.replaceChildren();
    let group:HTMLElement|undefined, name = '';
    for (const entry of entries) {
      if (!group || name !== entry.group) {
        name = entry.group;
        group = el('div', 'group');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', entry.group);
        list.append(group);
      }
      group.append(entry.node);
    }
    paint();
  }

  function renderCommands() {
    mode = 'commands';
    if (list) list.setAttribute('aria-label', 'Commands');
    optionEls = commandRows.map((row, index) => option(index, [row.title || ''], row));
    grouped(optionEls.map((node, index) => ({group:commandRows[index].group || 'Commands', node})));
    if (status) status.textContent = commandRows.length ? '' : 'No matching commands';
  }

  function renderResults() {
    mode = 'results';
    if (list) list.setAttribute('aria-label', 'Scripts found');
    optionEls = resultRows.map((row, index) => option(index, [
      el('span', 'name', ...(typeof row.name === 'string' ? shown(row.name) : ['Name not shown to you'])),
      ' ',
      el('span', 'kind', (row.kind || 'Script')+' · ', ...(typeof row.scope === 'string' ? shown(row.scope) : ['Scope not shown to you'])),
    ], row));
    if (!list) return;
    list.replaceChildren();
    const group = el('div', 'group');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Results');
    group.append(...optionEls);
    list.append(group);
    paint();
  }

  async function query(text:string) {
    const mine = ++seq, href = location.href;
    try {
      const reply:any = await chrome.runtime.sendMessage({do:'palette-query', text});
      if (!open || mode !== 'commands' || mine !== seq || location.href !== href || reply?.dropped) return;
      commandRows = Array.isArray(reply?.rows) ? reply.rows : [];
      if (active >= commandRows.length) active = 0;
      if (status && status.textContent === 'Searching…') status.textContent = '';
      renderCommands();
    } catch { if (open && mine === seq && status) status.textContent = 'The command list could not be loaded.'; }
  }

  async function search(text:string) {
    const mine = ++seq, href = location.href;
    if (status) status.textContent = 'Searching…';
    try {
      const reply:any = await chrome.runtime.sendMessage({do:'palette-find', text});
      if (!open || mine !== seq || location.href !== href || !reply || reply.dropped) return;
      resultRows = Array.isArray(reply.matches) ? reply.matches : [];
      active = 0;
      if (status) status.textContent = typeof reply.notice === 'string' ? reply.notice : '';
      renderResults();
    } catch { if (open && mine === seq && status) status.textContent = 'The search failed. Try again.'; }
  }

  function back() {
    mode = 'commands';
    resultRows = [];
    active = 0;
    if (status) status.textContent = '';
    void query(input?.value ?? '');
  }

  async function run(row:Row|Match, background:boolean) {
    if (!open) return;
    if (typeof (row as Row).copy === 'string') {
      const text = (row as Row).copy!;
      if (/\p{Surrogate}/u.test(text)) { if (status) status.textContent = 'Text is not valid Unicode and cannot be copied.'; return; }
      try {
        await navigator.clipboard.writeText(text);
        if (status) status.textContent = 'Copied';
        clearTimeout(bye);
        bye = setTimeout(() => { if (open) close(true); }, 700);
      } catch { if (status) status.textContent = 'Could not copy to clipboard.'; }
      return;
    }
    if (typeof (row as Row).find === 'string') { await search((row as Row).find!); return; }
    const wanted = row.open;
    if (wanted && typeof wanted.kind === 'string') {
      const message:any = {do:'palette-open', kind:wanted.kind, background};
      if (typeof wanted.table === 'string') message.table = wanted.table;
      if (typeof wanted.id === 'string') message.id = wanted.id;
      if (typeof wanted.value === 'string') message.value = wanted.value;
      if (typeof wanted.key === 'string') message.key = wanted.key;
      const reply:any = await chrome.runtime.sendMessage(message);
      if (!open || reply?.dropped) return;
      if (reply?.problem) { if (status) status.textContent = 'Could not open that page.'; return; }
      close(true);
      return;
    }
    if ((row as Row).run === 'fields' || (row as Row).run === 'editor') {
      const reply:any = await chrome.runtime.sendMessage({do:(row as Row).run === 'fields' ? 'palette-fields' : 'palette-editor'});
      if (!open) return;
      if (status) status.textContent = typeof reply?.status === 'string' ? reply.status : 'Could not do that.';
    }
  }

  function onKey(event:KeyboardEvent) {
    const key = event.key;
    if (key === 'Tab') { event.preventDefault(); input?.focus(); return; }
    if (key === 'Escape') { event.preventDefault(); if (mode === 'results') back(); else close(true); return; }
    const count = rows().length;
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      if (!count) return;
      if (key === 'Home') active = 0;
      else if (key === 'End') active = count - 1;
      else if (key === 'ArrowDown') active = (active + 1) % count;
      else active = (active - 1 + count) % count;
      paint();
      return;
    }
    if (key === 'Backspace' && mode === 'results' && !input?.value) { event.preventDefault(); back(); return; }
    if (key === 'Enter' && count) {
      event.preventDefault();
      void run(rows()[active], (mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey);
    }
  }

  function close(restore:boolean) {
    seq++;
    open = false;
    mode = 'commands';
    clearTimeout(bye);
    host?.remove();
    host = input = list = status = null;
    commandRows = [];
    resultRows = [];
    optionEls = [];
    if (restore && previous?.isConnected) previous.focus();
    previous = null;
  }

  function openPalette() {
    close(false);
    // close() above cleared open. This is a fresh open, so put the flag back.
    open = true;
    seq++;
    previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openedHref = location.href;
    active = 0;
    mode = 'commands';
    host = document.createElement('div');
    host.setAttribute('data-nowsync-palette', '1');
    const shadow = host.attachShadow({mode:'closed'});
    const style = document.createElement('style');
    style.textContent = `
      :host{all:initial}
      .back{position:fixed;inset:0;z-index:2147483646}
      .box{position:fixed;z-index:2147483647;top:10vh;left:50%;transform:translateX(-50%);width:min(520px,calc(100vw - 16px));max-height:min(70vh,calc(100vh - 16px));display:flex;flex-direction:column;box-sizing:border-box;background:#0c1521;color:#edf4fb;border:1px solid #8eb4d4;border-radius:10px;box-shadow:0 16px 48px rgba(0,0,0,.55);font:13px/1.45 system-ui,sans-serif;overflow:hidden}
      .box *{box-sizing:border-box}
      input{width:100%;border:0;border-bottom:1px solid #39516c;background:#121f30;color:#edf4fb;font:15px/1.4 system-ui,sans-serif;padding:12px 14px;outline:none}
      input:focus{box-shadow:inset 0 -2px 0 #58dcff}
      [role=listbox]{overflow:auto;flex:1;min-height:0;padding:4px 0}
      [role=group]{padding:2px 0}
      [role=option]{padding:7px 14px;cursor:pointer;overflow-wrap:anywhere}
      [role=option].on{background:#294662}
      .kind,.ctrl{color:#a8bbce}
      .name{color:#edf4fb}
      .status{min-height:1.2em;padding:4px 14px;color:#ffd08a;font-size:12px}
      footer{padding:6px 14px 8px;color:#a8bbce;font-size:11px;border-top:1px solid #27374a}
      @media (prefers-reduced-motion:reduce){:host,.box,[role=option]{transition:none;animation:none;scroll-behavior:auto}}
    `;
    const box = el('div', 'box');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Command palette');
    input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'commands');
    input.setAttribute('aria-label', 'Command');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    list = el('div', 'list');
    list.id = 'commands';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Commands');
    status = el('div', 'status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const foot = el('footer', '', mac ? 'Enter run · Cmd+Enter background tab · Esc close' : 'Enter run · Ctrl+Enter background tab · Esc close');
    box.append(input, list, status, foot);
    const back = el('div', 'back', box);
    back.addEventListener('pointerdown', event => {
      if (!event.isTrusted || event.button !== 0 || event.target !== back) return;
      event.stopPropagation();
      close(true);
    });
    shadow.append(style, back);
    (document.body ?? document.documentElement).append(host);
    input.addEventListener('keydown', event => { if (!open || !event.isTrusted) return; event.stopPropagation(); onKey(event); });
    input.addEventListener('keyup', event => { if (open && event.isTrusted) event.stopPropagation(); });
    input.addEventListener('input', () => { if (open && mode === 'commands') void query(input?.value ?? ''); });
    input.focus();
    void query('');
  }

  function toggle() { if (open) close(true); else openPalette(); }

  const onWindowKey = (event:KeyboardEvent) => {
    if (!open || !event.isTrusted || !host) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (event.target !== host && !path.includes(host)) return;
    const nav = ['Escape','ArrowUp','ArrowDown','Home','End','Enter','Tab'].includes(event.key)
      || event.key === 'Backspace' && mode === 'results' && !input?.value;
    if (!nav) return;
    event.stopPropagation();
    onKey(event);
  };
  const onPointer = (event:PointerEvent) => {
    if (!open || !event.isTrusted || event.button !== 0 || !host || event.target === host) return;
    close(true);
  };
  const onLeave = () => { if (open) close(false); };
  const onStorage = (changes:Record<string,chrome.storage.StorageChange>, area:string) => {
    if (area === 'local' && changes.origins) {
      const next = changes.origins.newValue;
      if (!Array.isArray(next) || !next.includes(location.origin)) teardown();
    }
  };
  const onMessage = (message:any) => {
    if (message?.do === 'toggle-palette') toggle();
    else if (message?.do === 'palette-disconnect') teardown();
  };
  function teardown() {
    close(false);
    window.removeEventListener('keydown', onWindowKey, true);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('beforeunload', onLeave);
    window.removeEventListener('hashchange', onLeave);
    window.removeEventListener('popstate', onLeave);
    clearInterval(watch);
    if (chrome.runtime?.id) {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorage);
    }
    delete (window as any)[guardKey];
  }
  const watch = setInterval(() => {
    if (!chrome.runtime?.id) teardown();
    else if (open && location.href !== openedHref) close(false);
  }, 500);
  window.addEventListener('keydown', onWindowKey, true);
  document.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('beforeunload', onLeave);
  window.addEventListener('hashchange', onLeave);
  window.addEventListener('popstate', onLeave);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorage);
})();
