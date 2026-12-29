// Content script registered at runtime for connected origins (allFrames: true, ISOLATED world).
// Classic script: no imports or exports. All UI uses DOM methods and textContent inside closed shadow roots.
(() => {
  const guardKey = '__nowsyncFormFields';
  if ((window as any)[guardKey]) return;
  (window as any)[guardKey] = true;

  type Field = {name:string; value:string; hidden?:boolean; unavailable?:boolean; display?:string; refTable?:string};
  type LabelInfo = {table:string; column:string; type:string; text:string; el:HTMLElement};
  type FilterMode = 'all'|'changed'|'not-on-form'|'empty';

  const skipSelector = 'input,textarea,select,button,a,[contenteditable],[contenteditable=""],[contenteditable="true"],.CodeMirror,.cm-editor,.ace_editor,.monaco-editor,table.list_table,.list_div,.list2_body,[role="grid"],[role="listbox"],[role="textbox"]';
  const labelRe = /^label\.([a-z0-9_]+)\.([a-z0-9_]+(?:\.[a-z0-9_]+)*)$/;
  const recordIdRe = /^[a-f0-9]{32}$/;

  let dblClickEnabled = true;
  let open = false;
  let seq = 0;
  let openedHref = '';
  let openedRecordId = '';
  let previousFocus:HTMLElement|null = null;
  let watchTimer:ReturnType<typeof setInterval>|undefined;
  let panelHost:HTMLElement|null = null;
  let badgeHosts:HTMLElement[] = [];
  let statusAnnouncer:HTMLElement|null = null;
  let panelWidth = 380; // the width that the user chose, kept until the page goes away
  let fitPanel = () => {};
  let hidePasswords = () => {};

  // Load initial double-click preference.
  chrome.storage.local.get('doubleClickFields').then(r => {
    dblClickEnabled = r.doubleClickFields !== false;
  }).catch(() => {});

  const onStorageChanged = (changes:Record<string,chrome.storage.StorageChange>, area:string) => {
    if (area === 'local' && 'origins' in changes) {
      const origins = changes.origins.newValue;
      if (!Array.isArray(origins) || !origins.includes(location.origin)) teardown();
    }
    if (area === 'local' && 'doubleClickFields' in changes) {
      dblClickEnabled = changes.doubleClickFields.newValue !== false;
    }
  };

  const tokens = '@tokens'; // the build puts tokens.css here
  function el(tag:string, className?:string, ...children:(string|Node)[]): HTMLElement {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (children.length) node.append(...children);
    return node;
  }

  // Make control and bidi characters visible as <U+XXXX> without altering copied text.
  function shown(text:string): (string|Node)[] {
    return text.replaceAll('\r\n', '\n').split(/([^\P{C}\n\t]|[\p{Zl}\p{Zp}])/u).map((part, i) =>
      i % 2 ? el('i', 'ctrl', `<U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`) : part
    );
  }

  // brief keeps a row small: 200 characters and 5 lines, as in the popup.
  function brief(text:string) {
    const cut = text.slice(0,200).split('\n').slice(0,5).join('\n');
    // Neither half a character nor half a line ending.
    return cut.length < text.length ? cut.replace(/[\r\ud800-\udbff]$/,'')+'…' : text;
  }

  // Several buttons show the same text, so name says what this one is for.
  function action(text:string, name:string, run:() => void) {
    const button = el('button','',text) as HTMLButtonElement;
    button.type = 'button';
    button.setAttribute('aria-label',name);
    button.addEventListener('click', e => { if (e.isTrusted) run(); });
    return button;
  }

  // ServiceNow puts hints for screen readers into the label, for example "Opens in new tab".
  function labelText(label:Element) {
    const read = (node:Node):string => node.nodeType === 3 ? (node as Text).data
      : node instanceof Element && node.classList.contains('sr-only') ? '' : [...node.childNodes].map(read).join('');
    return (label.querySelector('.label-text')?.textContent ?? [...label.childNodes].map(read).join('')).replace(/\s+/g, ' ').trim();
  }

  function findLabels(): LabelInfo[] {
    if (/_list\.do$/i.test(location.pathname)) return [];
    const found:LabelInfo[] = [];
    for (const node of document.querySelectorAll<HTMLElement>('div[id^="label."]')) {
      if (node.id.startsWith('label.ni.')) continue;
      const m = labelRe.exec(node.id);
      if (!m || m[1] === 'ni') continue;
      const text = labelText(node.querySelector('label') ?? node);
      found.push({table:m[1], column:m[2], type:node.getAttribute('type')?.toLowerCase() ?? '', text, el:node});
    }
    return found;
  }

  // passwordColumns names the password fields that the form has now, by the type of the label or of the control.
  function passwordColumns(table?:string) {
    const names = findLabels().filter(l => l.type === 'password' || l.type === 'password2').map(l => l.column);
    for (const {id} of document.querySelectorAll('input[type="password"]')) {
      const name = id.replace(/^sys_readonly\./, '');
      if (name.startsWith(table + '.')) names.push(name.slice(name.indexOf('.') + 1));
    }
    return [...new Set(names)];
  }

  function canCopyQuery(value:string) {
    return !/[\^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !/^javascript:/i.test(value.trim())
      && !/^(null|notnull|anything|emptystring|isempty|isnotempty|isnull|isnotnull|empty|notempty)$/i.test(value.trim());
  }

  const normalized = (value:string) => value.replace(/\r\n?/g,'\n');
  function changedValue(table:string, column:string, type:string, stored:string, display?:string) {
    const target = document.getElementById(`${table}.${column}`) as HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement|null;
    if (!target || target.type === 'password' || !['INPUT','TEXTAREA','SELECT'].includes(target.tagName)) return;
    const value = target.type === 'checkbox' ? String((target as HTMLInputElement).checked) : target.value;
    if (normalized(value) === normalized(stored) || display !== undefined && normalized(value) === normalized(display)) return;
    if (target.disabled || ('readOnly' in target && target.readOnly) || type.startsWith('journal') ||
      ['currency','price','glide_duration'].includes(type) ||
      target.tagName === 'SELECT' && ![...(target as HTMLSelectElement).options].some(o=>o.value === stored)) return null;
    return value;
  }

  function currentUniqueValue(): string {
    const input = document.getElementById('sys_uniqueValue') as HTMLInputElement|null;
    return typeof input?.value === 'string' ? input.value : '';
  }

  async function copyText(text:string, what:string) {
    if (/\p{Surrogate}/u.test(text)) {
      if (statusAnnouncer) statusAnnouncer.textContent = 'Text is not valid Unicode and cannot be copied.';
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      if (statusAnnouncer) statusAnnouncer.textContent = `${what} copied.`;
    } catch {
      if (statusAnnouncer) statusAnnouncer.textContent = 'Could not copy to clipboard.';
    }
  }

  function decorateLabels(labels:LabelInfo[]) {
    removeBadges();
    const styleText = tokens+`
      button{font:500 11px/15px var(--mono);padding:1px 5px;margin-left:6px;border:0;border-radius:4px;background:var(--accent-soft);color:var(--accent);cursor:pointer;vertical-align:middle}
      button:hover{background:var(--accent);color:var(--on-accent)}
      button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
      @media (forced-colors:active){button{border:1px solid ButtonText}}
    `;
    for (const item of labels) {
      const host = document.createElement('span');
      host.setAttribute('data-nowsync-badge', '1');
      const shadow = host.attachShadow({mode:'closed'});
      const style = document.createElement('style');
      style.textContent = styleText;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.column;
      btn.title = 'Click to copy column name; Shift+click to copy table.column';
      btn.setAttribute('aria-label', `Copy column ${item.column}`);
      btn.addEventListener('click', e => {
        if (!e.isTrusted) return;
        e.stopPropagation();
        const text = e.shiftKey ? `${item.table}.${item.column}` : item.column;
        void copyText(text, e.shiftKey ? `${item.table}.${item.column}` : item.column);
      });
      shadow.append(style, btn);
      item.el.append(host);
      badgeHosts.push(host);
    }
  }

  function removeBadges() {
    for (const host of badgeHosts) host.remove();
    badgeHosts = [];
  }

  function closePanel(restoreFocus = false) {
    seq++;
    open = false;
    clearInterval(watchTimer);
    watchTimer = undefined;
    removeBadges();
    if (panelHost) {
      panelHost.remove();
      panelHost = null;
    }
    statusAnnouncer = null;
    fitPanel = hidePasswords = () => {};
    if (restoreFocus && previousFocus && previousFocus.isConnected) {
      previousFocus.focus();
    }
    previousFocus = null;
  }

  const panelCss = tokens+`
    :host{all:initial}
    aside{position:fixed;top:0;right:0;bottom:0;z-index:2147483647;background:var(--bg);color:var(--text);font:13px/18px var(--sans);box-shadow:var(--shadow-side);display:flex;box-sizing:border-box}
    aside *{box-sizing:border-box}
    [hidden]{display:none!important}
    .edge{flex:none;width:8px;background:var(--line);cursor:ew-resize;touch-action:none;transition:background var(--fast)}
    .edge:hover,.edge:focus-visible{background:var(--accent);outline:none}
    .body{flex:1;min-width:0;overflow:auto;display:flex;flex-direction:column}
    .hdr{flex:none;padding:12px 14px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:8px}
    .bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}
    .bar:empty{display:none}
    .title{min-width:0;font:600 15px/20px var(--mono);overflow-wrap:anywhere}
    .meta{font:12px/17px var(--mono);color:var(--text-2);word-break:break-all}
    .note{font-size:12px;line-height:17px;color:var(--text-2);overflow-wrap:anywhere}
    .values{display:flex;flex-direction:column;gap:4px}
    .status{font-size:12px;color:var(--warn);min-height:1.2em}
    button{min-height:28px;padding:4px 10px;border:0;border-radius:var(--r-s);background:var(--fill);color:var(--text);font:500 12px/17px var(--sans);cursor:pointer;transition:background var(--fast)}
    button:hover{background:var(--fill-hover)}
    button:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    input{width:100%;height:32px;padding:0 10px;border:0;border-radius:var(--r-m);background:var(--fill);color:var(--text);font:13px/18px var(--sans)}
    input::placeholder{color:var(--text-2);opacity:1}
    .skipped{max-height:20vh;overflow:auto}
    .tabs{display:flex;flex-wrap:wrap;padding:2px;border-radius:var(--r-m);background:var(--fill)}
    .tabs button{flex:1 1 auto;padding:4px 8px}
    .tabs button[aria-pressed="true"]{background:var(--raised);box-shadow:var(--shadow-1);font-weight:600}
    .rows{flex:1;min-height:160px;overflow:auto;list-style:none;margin:0;padding:0}
    .row{padding:10px 14px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:4px}
    .col,.lbl{min-width:0;overflow-wrap:anywhere}
    .col{font:600 12px/18px var(--mono)}
    .lbl{font-size:12px;color:var(--text-2)}
    .val{font:12px/17px var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;background:var(--surface);border-radius:var(--r-s);padding:4px 8px}
    .changed{background:var(--warn-soft);color:var(--warn)}
    .empty{color:var(--text-2)}
    .changed .empty{color:inherit}
    .ctrl{color:var(--warn);font-style:italic}
    .acts{position:sticky;bottom:0;padding:4px 0;background:var(--bg);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    a{color:var(--accent);font-size:12px;text-decoration:underline}
    @media (forced-colors:active){
      aside,button,input,.val{border:1px solid ButtonText}
      .tabs button[aria-pressed="true"]{border-bottom:3px solid Highlight}
      .edge{border:1px solid CanvasText}
      .edge:hover,.edge:focus-visible{forced-color-adjust:none;background:Highlight}
    }
  `;

  function buildPanel(via:'dblclick'|'keyboard'|'popup') {
    if (panelHost) panelHost.remove();
    panelHost = document.createElement('div');
    panelHost.setAttribute('data-nowsync-panel', '1');
    const shadow = panelHost.attachShadow({mode:'closed'});
    const style = document.createElement('style');
    style.textContent = panelCss;

    const aside = el('aside');
    aside.setAttribute('role', 'region');
    aside.setAttribute('aria-label', 'Record fields');

    const titleEl = el('span', 'title', 'Form');
    const refreshBtn = action('Refresh', 'Refresh', () => { if (!reading) void load(); });
    const closeBtn = action('Close', 'Close fields panel', () => closePanel(true));
    const sysIdBar = el('div', 'bar');
    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.setAttribute('aria-label', 'Filter fields');
    const tabs = el('div', 'tabs');
    const message = (className:string) => {
      const node = el('div', className);
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      return node;
    };
    const noteEl = message('note'), countEl = message('note'), statusEl = message('status');
    statusAnnouncer = statusEl;

    const hdr = el('div', 'hdr', el('div', 'bar', titleEl, el('div', 'bar', refreshBtn, closeBtn)),
      sysIdBar, noteEl, filterInput, tabs, el('div', 'bar', countEl, statusEl));
    const listEl = el('ul', 'rows');
    listEl.setAttribute('aria-label', 'Fields');
    const cannotCompare = el('div','note skipped');
    const edge = resizeEdge(aside);
    aside.append(edge, el('div', 'body', hdr, listEl, cannotCompare));
    shadow.append(style, aside);
    (document.body ?? document.documentElement).append(panelHost);
    // The palette gives the focus back to the element it took it from. For the panel it can only see this one.
    // The page has its own view of the element, so it never sees this function.
    let last:HTMLElement = filterInput;
    shadow.addEventListener('focusin', e => { last = e.target as HTMLElement; });
    panelHost.focus = () => (last.isConnected ? last : filterInput).focus();

    if (via === 'keyboard') {
      filterInput.focus();
    }

    let mode:FilterMode = 'all';
    const tabButtons = new Map<FilterMode,HTMLButtonElement>();
    for (const [key, text] of [['all', 'All'], ['changed', 'Changed'], ['not-on-form', 'Not on this form'], ['empty', 'Empty']] as const) {
      const button = action(text, text, () => {
        setMode(key);
        compare();
        filterRows();
      });
      tabButtons.set(key, button);
      tabs.append(button);
    }
    function setMode(next:FilterMode) {
      mode = next;
      for (const [key, button] of tabButtons) button.setAttribute('aria-pressed', String(key === mode));
    }
    setMode('all');

    // stored is missing for a new record, a dot-walked column and a hidden value. note then says why.
    type RowData = {column:string; label:string; onForm:boolean; note?:string; stored?:string; display?:string; refTable?:string};
    // formValue is set only while the form differs. text is what the filter searches.
    type Row = RowData & {formValue?:string; text:string; li:HTMLElement; draw():void};
    let rows:Row[] = [];
    let labels:LabelInfo[] = [];
    let labelMap = new Map<string,LabelInfo>();
    let savedTable = '';
    let reading = false;

    function buildRow(data:RowData): Row {
      const {column,label,note,stored,display,refTable} = data;
      const li = el('li', 'row', el('div', 'bar', el('span', 'col', ...shown(column)),
        ...(label ? [el('span', 'lbl', ...shown(label))] : [])));
      const acts = el('div', 'acts', action('Copy column', `Copy column ${column}`, () => void copyText(column, column)));
      const row:Row = {...data, li, text:`${column}\n${label}`.toLowerCase(), draw() {}};
      if (stored === undefined) {
        li.append(...(note ? [el('div', 'note', note)] : []), acts);
        return row;
      }

      const values = el('div', 'values');
      let all = false;
      const more = action('', '', () => {
        all = !all;
        row.draw();
        if (!all) li.scrollIntoView({block:'nearest'}); // the row was longer than the list
      });
      row.draw = () => {
        const {formValue} = row;
        const texts = [stored, display, formValue].filter(text => text !== undefined);
        const part = (text:string) => text === '' ? [el('span', 'empty', '(empty)')] : shown(all ? text : brief(text));
        values.replaceChildren(el('div', 'val', ...part(stored)),
          ...(display === undefined ? [] : [el('div', 'note', 'Display: ', ...part(display))]),
          ...(formValue === undefined ? [] : [el('div', 'val changed', 'Form (unsaved): ', ...part(formValue))]));
        more.hidden = texts.every(text => brief(text) === text);
        more.textContent = all ? 'Show less' : 'Show all';
        more.setAttribute('aria-label', `${more.textContent} of ${column}`);
        more.setAttribute('aria-expanded', String(all));
        row.text = [column, label, ...texts].join('\n').toLowerCase();
      };
      row.draw();

      acts.append(action('Copy value', `Copy value of ${column}`, () => void copyText(stored, `Value of ${column}`)));
      if (canCopyQuery(stored)) {
        acts.append(action('Copy query', `Copy query ${column}`, () => void copyText(`${column}=${stored}`, 'Encoded query')));
      }
      acts.append(more);
      if (refTable && recordIdRe.test(stored)) {
        const link = document.createElement('a');
        link.href = `${location.origin}/${refTable}.do?sys_id=${stored}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = `Open ${refTable}`;
        link.setAttribute('aria-label', `Open ${refTable} of ${column}`);
        acts.append(link);
      }
      li.append(values, acts);
      return row;
    }

    // Rows are built here once. The filter only hides them, because building hundreds again for each key is slow.
    function showRows(data:RowData[]) {
      rows = data.map(buildRow);
      compare();
      filterRows();
      listEl.replaceChildren(...rows.map(row => row.li));
    }

    // The form can add a password field at any time, for example in a section that loads late.
    hidePasswords = () => {
      const secret = passwordColumns(savedTable);
      rows = rows.map(row => {
        if (row.stored === undefined || !secret.includes(row.column)) return row;
        const hidden = buildRow({column:row.column, label:row.label, onForm:true, note:'hidden'});
        hidden.li.hidden = row.li.hidden;
        row.li.replaceWith(hidden.li);
        return hidden;
      });
    };

    function compare() {
      const skipped:string[] = [];
      for (const row of rows) {
        if (!row.onForm || row.stored === undefined) continue;
        const type = labelMap.get(row.column)?.type ?? '';
        const value = changedValue(savedTable,row.column,type,row.stored,row.display);
        if (value === null) skipped.push(row.column);
        if ((value ?? undefined) === row.formValue) continue;
        row.formValue = value ?? undefined;
        row.draw();
      }
      cannotCompare.replaceChildren(...(mode === 'changed' ? skipped.map(c=>el('div','row',`${c}: cannot compare`)) : []));
    }

    function filterRows() {
      const q = filterInput.value.trim().toLowerCase();
      let count = 0;
      for (const row of rows) {
        const match = (mode !== 'changed' || row.formValue !== undefined)
          && (mode !== 'not-on-form' || !row.onForm)
          && (mode !== 'empty' || row.stored === '')
          && row.text.includes(q);
        row.li.hidden = !match;
        if (match) count++;
      }
      countEl.textContent = rows.length ? `${count} of ${rows.length} fields` : '';
    }
    filterInput.addEventListener('input', filterRows);

    function showUnsaved() {
      noteEl.textContent = 'Unsaved record — nothing is stored yet.';
      sysIdBar.replaceChildren();
      tabs.hidden = true;
      setMode('all');
      filterInput.placeholder = 'Filter column, label…';
      showRows([...labelMap.values()].map(l => ({column:l.column, label:l.text, onForm:true})));
    }

    function showProblem(text:string) {
      noteEl.textContent = text;
      showRows([]);
    }

    async function load() {
      const mine = ++seq;
      const startHref = location.href;
      // Labels that are still missing would leave a password field unnoticed.
      if (document.readyState === 'loading') {
        noteEl.textContent = 'Waiting for the form…';
        await new Promise(done => document.addEventListener('DOMContentLoaded', done, {once:true}));
        if (!open || mine !== seq) return;
      }
      // The form can add labels after it opens, for example in a section that loads late.
      labels = findLabels();
      labelMap = new Map();
      for (const l of labels) if (!labelMap.has(l.column)) labelMap.set(l.column, l);
      decorateLabels(labels);
      titleEl.textContent = labels[0]?.table ?? 'Form';
      statusEl.textContent = '';
      // Fast path for obvious new record URL: no request at all.
      if (new URLSearchParams(location.search).get('sys_id') === '-1') {
        showUnsaved();
        return;
      }
      reading = true;
      noteEl.textContent = 'Reading saved record…';
      try {
        const passwords = passwordColumns(labels[0]?.table);
        const reply:any = await chrome.runtime.sendMessage({do:'form-fields',passwords});
        if (!open || mine !== seq || location.href !== startHref || currentUniqueValue() !== openedRecordId) return;
        if (reply?.unsaved) {
          showUnsaved();
          return;
        }
        if (!reply?.fields || !reply?.record) {
          const problem = reply?.problem ?? 'unknown';
          showProblem(problem === 'not_signed_in' ? 'Sign in to the instance and refresh.'
            : problem === 'field_unavailable' ? 'This record was not found or your account may not read it.'
            : problem === 'not_connected' ? 'Instance is not connected.'
            : problem === 'no_record' ? 'Could not identify this form. Check the record and refresh.'
            : 'Could not read the saved record.');
          return;
        }
        const rec = reply.record as {table:string; id:string};
        if (rec.id !== openedRecordId.toLowerCase() || labels.some(l=>l.table !== rec.table)) {
          closePanel();
          return;
        }
        savedTable = rec.table;
        sysIdBar.replaceChildren(el('span', 'meta', rec.id), action('Copy sys_id', 'Copy sys_id', () => void copyText(rec.id, 'Sys ID')));
        noteEl.textContent = `Saved record · read at ${new Date(reply.readAt ?? Date.now()).toLocaleTimeString()}`;
        tabs.hidden = false;
        filterInput.placeholder = 'Filter column, label, value, display…';

        // A password field can appear while the record is being read.
        const secret = new Set([...passwords, ...passwordColumns(rec.table)]);
        const fields = reply.fields as Field[];
        const data = fields.map((f):RowData => {
          const key = `${rec.table}.${f.name}`;
          const row = {column:f.name, label:labelMap.get(f.name)?.text ?? '',
            onForm:labelMap.has(f.name) || Boolean(document.getElementById(key) || document.getElementById('sys_readonly.'+key))};
          if (f.hidden || secret.has(f.name)) return {...row, note:'hidden'};
          if (f.unavailable) return {...row, note:'Value unavailable'};
          return {...row, stored:f.value, display:f.display, refTable:f.refTable};
        });
        // Add dot-walked columns present on the form (no stored value in this record).
        const seen = new Set(fields.map(f => f.name));
        for (const l of labelMap.values()) {
          if (l.column.includes('.') && !seen.has(l.column)) {
            data.push({column:l.column, label:l.text, onForm:true, note:'Dot-walked field (no stored value on this record)'});
          }
        }
        showRows(data);
      } catch {
        if (open && mine === seq) showProblem('Could not read the saved record.');
      } finally {
        if (mine === seq) reading = false;
      }
    }

    void load();
  }

  // The left edge of the panel can be dragged, or moved with the arrow keys, Home and End.
  function resizeEdge(aside:HTMLElement) {
    const edge = el('div', 'edge');
    edge.setAttribute('role', 'separator');
    edge.setAttribute('aria-orientation', 'vertical');
    edge.setAttribute('aria-label', 'Resize fields panel');
    edge.setAttribute('tabindex', '0');
    const allowed = () => {
      const max = Math.floor(window.innerWidth * .9), min = Math.min(280, max);
      return {min, max, width:Math.round(Math.max(min, Math.min(max, panelWidth)))};
    };
    fitPanel = () => {
      const {min,max,width} = allowed();
      aside.style.width = `${width}px`;
      edge.setAttribute('aria-valuemin', String(min));
      edge.setAttribute('aria-valuemax', String(max));
      edge.setAttribute('aria-valuenow', String(width));
      edge.setAttribute('aria-valuetext', `${width} pixels wide`);
    };
    const resize = (width:number) => {
      panelWidth = width;
      fitPanel();
    };
    fitPanel();

    edge.addEventListener('keydown', e => {
      const step = {ArrowLeft:20, ArrowRight:-20, Home:-Infinity, End:Infinity}[e.key];
      if (!e.isTrusted || !step || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      resize(allowed().width + step);
    });
    let grabbed = 0;
    edge.addEventListener('pointerdown', e => {
      if (!e.isTrusted || e.button !== 0) return;
      e.preventDefault(); // no text selection while dragging
      edge.focus();
      edge.setPointerCapture(e.pointerId);
      grabbed = allowed().width + e.clientX;
    });
    edge.addEventListener('pointermove', e => {
      if (e.isTrusted && edge.hasPointerCapture(e.pointerId)) resize(grabbed - e.clientX);
    });
    return edge;
  }

  function openPanel(via:'dblclick'|'keyboard'|'popup') {
    if (window !== window.top && (window.parent !== window.top ||
      window.frameElement?.id !== 'gsft_main' && window.frameElement?.getAttribute('name') !== 'gsft_main')) return;
    if (!findLabels().length) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = true;
    openedHref = location.href;
    openedRecordId = currentUniqueValue();
    buildPanel(via);
    clearInterval(watchTimer);
    watchTimer = setInterval(() => {
      if (!open) return;
      if (location.href !== openedHref || currentUniqueValue() !== openedRecordId) {
        closePanel(false);
      }
      hidePasswords();
    }, 500);
  }

  function toggle(via:'dblclick'|'keyboard'|'popup') {
    if (open) closePanel(via === 'keyboard');
    else openPanel(via);
  }

  const onDblClick = (event:MouseEvent) => {
    if (!chrome.runtime?.id) return teardown();
    if (!event.isTrusted || !dblClickEnabled) return;
    const raw = event.target;
    const target = raw instanceof Element ? raw : raw instanceof Node ? raw.parentElement : null;
    if (!target) return;
    if (panelHost && (target === panelHost || panelHost.contains(target))) return;
    if (target.closest('[data-nowsync-badge],[data-nowsync-panel],[data-nowsync-palette]')) return;
    if (event.composedPath().some(node=>node instanceof Element && node.closest(skipSelector))) return;
    toggle('dblclick');
  };

  const onKeyDown = (event:KeyboardEvent) => {
    if (!event.isTrusted || !open) return;
    if (event.key === 'Escape') {
      closePanel(true);
    }
  };

  const onLeave = () => { if (open) closePanel(false); };

  const onResize = () => fitPanel();

  const onMessage = (m:any, _sender:unknown, reply:(answer:object) => void) => {
    if (m?.do === 'toggle-fields') {
      // "Show fields" in the palette always shows them. The keyboard goes on in the panel.
      if (m.via === 'palette') closePanel(true);
      const closes = open;
      toggle(m.via === 'popup' ? 'popup' : 'keyboard');
      // An open palette still has the focus. It leaves a note where it found it, which only scripts of NowSync can see.
      const before = (document as any).nowsyncFocus as HTMLElement|undefined;
      if (m.via !== 'popup' && open && before?.isConnected) previousFocus = before;
      reply({fields:open || closes});
    } else if (m?.do === 'fields-disconnect') {
      teardown();
    }
  };

  function teardown() {
    closePanel(false);
    document.removeEventListener('dblclick', onDblClick);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('pagehide', onLeave);
    window.removeEventListener('beforeunload', onLeave);
    window.removeEventListener('hashchange', onLeave);
    window.removeEventListener('popstate', onLeave);
    window.removeEventListener('resize', onResize);
    clearInterval(contextWatch);
    if (chrome.runtime?.id) {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorageChanged);
    }
    delete (window as any)[guardKey];
  }

  // Chrome leaves the old isolated world running after an extension reload.
  const contextWatch = setInterval(()=>{
    if (!chrome.runtime?.id) teardown();
  },500);
  document.addEventListener('dblclick', onDblClick);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('beforeunload', onLeave);
  window.addEventListener('hashchange', onLeave);
  window.addEventListener('popstate', onLeave);
  window.addEventListener('resize', onResize);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);
})();
