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

  function findLabels(): LabelInfo[] {
    if (/_list\.do$/i.test(location.pathname)) return [];
    const found:LabelInfo[] = [];
    for (const node of document.querySelectorAll<HTMLElement>('div[id^="label."]')) {
      if (node.id.startsWith('label.ni.')) continue;
      const m = labelRe.exec(node.id);
      if (!m || m[1] === 'ni') continue;
      const labelEl = node.querySelector('label');
      const text = (labelEl?.textContent ?? node.textContent ?? '').replace(/\s+/g, ' ').trim();
      found.push({table:m[1], column:m[2], type:node.getAttribute('type')?.toLowerCase() ?? '', text, el:node});
    }
    return found;
  }

  function password(label:LabelInfo) {
    const control = document.getElementById(`${label.table}.${label.column}`) as HTMLInputElement|null;
    return label.type === 'password' || label.type === 'password2' || control?.type === 'password';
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
    const styleText = 'button{font:11px/1.3 ui-monospace,monospace;padding:1px 5px;margin-left:6px;border:1px solid #39516c;border-radius:4px;background:#121f30;color:#56e2bd;cursor:pointer;vertical-align:middle}button:hover{background:#294662}button:focus-visible{outline:2px solid #58dcff;outline-offset:1px}';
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
    if (restoreFocus && previousFocus && previousFocus.isConnected) {
      previousFocus.focus();
    }
    previousFocus = null;
  }

  const panelCss = `
    :host{all:initial}
    aside{position:fixed;top:0;right:0;bottom:0;width:380px;min-width:280px;max-width:min(90vw,640px);resize:horizontal;overflow:auto;z-index:2147483647;background:#0c1521;color:#edf4fb;font:13px/1.45 system-ui,sans-serif;border-left:1px solid #27374a;box-shadow:-4px 0 20px rgba(0,0,0,.35);display:flex;flex-direction:column;box-sizing:border-box}
    aside *{box-sizing:border-box}
    .hdr{padding:12px 14px;border-bottom:1px solid #27374a;background:#121f30;display:flex;flex-direction:column;gap:8px}
    .bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}
    .title{font-weight:700;font-size:14px;color:#56e2bd;font-family:ui-monospace,monospace}
    .meta{font-size:12px;color:#a8bbce;font-family:ui-monospace,monospace;word-break:break-all}
    .note{font-size:12px;color:#a8bbce}
    .status{font-size:12px;color:#ffd08a;min-height:1.2em}
    button{border:1px solid #39516c;border-radius:6px;background:#1b3046;color:#edf4fb;padding:4px 8px;font:12px system-ui,sans-serif;cursor:pointer}
    button:hover{background:#294662}
    button:disabled{opacity:.5;cursor:default}
    button[aria-pressed="true"]{background:#56e2bd;color:#082129;border-color:#56e2bd;font-weight:700}
    button:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid #58dcff;outline-offset:2px}
    input{width:100%;padding:6px 8px;border:1px solid #39516c;border-radius:6px;background:#070f19;color:#edf4fb;font:13px system-ui,sans-serif}
    .skipped{max-height:20vh;overflow:auto}
    .tabs{display:flex;gap:6px;flex-wrap:wrap}
    .rows{flex:1;overflow:auto;list-style:none;margin:0;padding:0}
    .row{padding:10px 14px;border-bottom:1px solid #1e2f42;display:flex;flex-direction:column;gap:4px}
    .col{font:700 12px ui-monospace,monospace;color:#56e2bd}
    .lbl{font-size:12px;color:#a8bbce}
    .val{font:12px/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:#070f19;border:1px solid #1e2f42;border-radius:5px;padding:4px 6px;color:#cfdeef}
    .changed{border-color:#ffd08a}
    .empty,.ctrl{color:#ffd08a;font-style:italic}
    .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
    a{color:#58dcff;font-size:12px;text-decoration:underline}
  `;

  function buildPanel(via:'dblclick'|'keyboard'|'popup', labels:LabelInfo[]) {
    if (panelHost) panelHost.remove();
    panelHost = document.createElement('div');
    panelHost.setAttribute('data-nowsync-panel', '1');
    const shadow = panelHost.attachShadow({mode:'closed'});
    const style = document.createElement('style');
    style.textContent = panelCss;

    const aside = el('aside');
    aside.setAttribute('role', 'region');
    aside.setAttribute('aria-label', 'Record fields');

    const hdr = el('div', 'hdr');
    const titleEl = el('span', 'title', labels[0]?.table ?? 'Form');
    const refreshBtn = el('button', '', 'Refresh') as HTMLButtonElement;
    refreshBtn.type = 'button';
    const closeBtn = el('button', '', 'Close') as HTMLButtonElement;
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close fields panel');
    closeBtn.addEventListener('click', e => {
      if (!e.isTrusted) return;
      closePanel(true);
    });

    const topBar = el('div', 'bar', titleEl, el('div', 'bar', refreshBtn, closeBtn));
    const sysIdBar = el('div', 'bar');
    const noteEl = el('div', 'note', 'Reading saved record…');
    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.placeholder = 'Filter column, label, value, display…';
    filterInput.setAttribute('aria-label', 'Filter fields');
    const tabs = el('div', 'tabs');
    const countEl = el('div', 'note');
    const statusEl = el('div', 'status');
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusAnnouncer = statusEl;

    hdr.append(topBar, sysIdBar, noteEl, filterInput, tabs, countEl, statusEl);
    const listEl = el('ul', 'rows');
    listEl.setAttribute('aria-label', 'Fields');
    aside.append(hdr, listEl);
    shadow.append(style, aside);
    (document.body ?? document.documentElement).append(panelHost);

    if (via === 'keyboard') {
      filterInput.focus();
    }

    let mode:FilterMode = 'all';
    const tabDefs:[FilterMode,string][] = [
      ['all', 'All'],
      ['changed', 'Changed'],
      ['not-on-form', 'Not on this form'],
      ['empty', 'Empty'],
    ];
    const tabButtons = new Map<FilterMode,HTMLButtonElement>();
    for (const [key, text] of tabDefs) {
      const b = el('button', '', text) as HTMLButtonElement;
      b.type = 'button';
      b.setAttribute('aria-pressed', String(key === mode));
      b.addEventListener('click', e => {
        if (!e.isTrusted) return;
        mode = key;
        if (savedTable) compare(savedTable);
        for (const [k, btn] of tabButtons) btn.setAttribute('aria-pressed', String(k === mode));
        renderRows();
      });
      tabButtons.set(key, b);
      tabs.append(b);
    }

    const labelMap = new Map<string,LabelInfo>();
    for (const l of labels) if (!labelMap.has(l.column)) labelMap.set(l.column, l);

    type RowData = {
      column:string;
      label:string;
      onForm:boolean;
      dotWalked:boolean;
      stored:string;
      display?:string;
      refTable?:string;
      formValue?:string;
      changed:boolean;
      omitted?:string;
    };
    let rowsData:RowData[] = [];
    let savedTable = '';

    const cannotCompare = el('div','note skipped');
    aside.append(cannotCompare);
    function compare(table:string) {
      const skipped:string[] = [];
      for (const row of rowsData) {
        if (!row.onForm || row.dotWalked || row.omitted) continue;
        const type = labelMap.get(row.column)?.type ?? '';
        const value = changedValue(table,row.column,type,row.stored,row.display);
        row.changed = typeof value === 'string';
        row.formValue = value ?? undefined;
        if (value === null) skipped.push(row.column);
      }
      cannotCompare.replaceChildren(...(mode === 'changed' ? skipped.map(c=>el('div','row',`${c}: cannot compare`)) : []));
    }

    function renderRows() {
      const q = filterInput.value.trim().toLowerCase();
      const visible = rowsData.filter(r => {
        if (mode === 'changed' && !r.changed) return false;
        if (mode === 'not-on-form' && r.onForm) return false;
        if (mode === 'empty' && (r.dotWalked || r.omitted || r.stored !== '')) return false;
        if (!q) return true;
        return r.column.toLowerCase().includes(q)
          || r.label.toLowerCase().includes(q)
          || r.stored.toLowerCase().includes(q)
          || (r.display ?? '').toLowerCase().includes(q)
          || (r.formValue ?? '').toLowerCase().includes(q);
      });
      countEl.textContent = `${visible.length} of ${rowsData.length} fields`;
      listEl.replaceChildren(...visible.map(r => {
        const li = el('li', 'row');
        const head = el('div', 'bar', el('span', 'col', ...shown(r.column)),
          ...(r.label ? [el('span', 'lbl', ...shown(r.label))] : []));
        li.append(head);
        if (r.omitted) {
          li.append(el('div','note',r.omitted));
        } else if (r.dotWalked) {
          li.append(el('div', 'note', 'Dot-walked field (no stored value on this record)'));
        } else {
          const valBox = el('div', 'val');
          if (r.stored === '') valBox.append(el('span', 'empty', '(empty)'));
          else valBox.append(...shown(r.stored));
          li.append(valBox);
          if (r.display !== undefined) {
            li.append(el('div', 'note', 'Display: ', ...shown(r.display)));
          }
          if (r.changed && r.formValue !== undefined) {
            const formBox = el('div', 'val changed', 'Form (unsaved): ', ...(r.formValue === '' ? [el('span', 'empty', '(empty)')] : shown(r.formValue)));
            li.append(formBox);
          }
        }
        const acts = el('div', 'acts');
        const copyCol = el('button', '', 'Copy column') as HTMLButtonElement;
        copyCol.type = 'button';
        copyCol.setAttribute('aria-label', `Copy column ${r.column}`);
        copyCol.addEventListener('click', e => {
          if (!e.isTrusted) return;
          void copyText(r.column, r.column);
        });
        acts.append(copyCol);
        if (!r.dotWalked && !r.omitted) {
          const copyVal = el('button', '', 'Copy value') as HTMLButtonElement;
          copyVal.type = 'button';
          copyVal.setAttribute('aria-label', `Copy value of ${r.column}`);
          copyVal.addEventListener('click', e => {
            if (!e.isTrusted) return;
            void copyText(r.stored, `Value of ${r.column}`);
          });
          acts.append(copyVal);
          if (canCopyQuery(r.stored)) {
            const copyQ = el('button', '', 'Copy query') as HTMLButtonElement;
            copyQ.type = 'button';
            copyQ.setAttribute('aria-label', `Copy query ${r.column}`);
            copyQ.addEventListener('click', e => {
              if (!e.isTrusted) return;
              void copyText(`${r.column}=${r.stored}`, 'Encoded query');
            });
            acts.append(copyQ);
          }
          if (r.refTable && recordIdRe.test(r.stored)) {
            const link = document.createElement('a');
            link.href = `${location.origin}/${r.refTable}.do?sys_id=${r.stored}`;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = `Open ${r.refTable}`;
            acts.append(link);
          }
        }
        li.append(acts);
        return li;
      }));
    }

    filterInput.addEventListener('input', () => renderRows());

    function showUnsaved() {
      refreshBtn.hidden = true;
      sysIdBar.replaceChildren();
      noteEl.textContent = 'Unsaved record — nothing is stored yet.';
      rowsData = labels.map(l => ({
        column:l.column, label:l.text, onForm:true, dotWalked:l.column.includes('.'),
        stored:'', changed:false
      }));
      renderRows();
    }

    async function load() {
      const mine = ++seq;
      const startHref = location.href;
      // Fast path for obvious new record URL: no request at all.
      if (new URLSearchParams(location.search).get('sys_id') === '-1') {
        showUnsaved();
        return;
      }
      refreshBtn.disabled = true;
      noteEl.textContent = 'Reading saved record…';
      statusEl.textContent = '';
      try {
        const passwords = labels.filter(password).map(l=>l.column);
        const reply:any = await chrome.runtime.sendMessage({do:'form-fields',passwords});
        if (!open || mine !== seq || location.href !== startHref || currentUniqueValue() !== openedRecordId) return;
        if (reply?.unsaved) {
          showUnsaved();
          return;
        }
        if (!reply?.fields || !reply?.record) {
          const problem = reply?.problem ?? 'unknown';
          noteEl.textContent = problem === 'not_signed_in' ? 'Sign in to the instance and refresh.'
            : problem === 'field_unavailable' ? 'This record was not found or your account may not read it.'
            : problem === 'not_connected' ? 'Instance is not connected.'
            : problem === 'no_record' ? 'Could not identify this form. Check the record and refresh.'
            : 'Could not read the saved record.';
          rowsData = [];
          cannotCompare.replaceChildren();
          renderRows();
          return;
        }
        const rec = reply.record as {table:string; id:string};
        if (rec.id !== openedRecordId.toLowerCase() || labels.some(l=>l.table !== rec.table)) {
          closePanel();
          return;
        }
        savedTable = rec.table;
        titleEl.textContent = rec.table;
        const copyIdBtn = el('button', '', 'Copy sys_id') as HTMLButtonElement;
        copyIdBtn.type = 'button';
        copyIdBtn.addEventListener('click', e => {
          if (!e.isTrusted) return;
          void copyText(rec.id, 'Sys ID');
        });
        sysIdBar.replaceChildren(el('span', 'meta', rec.id), copyIdBtn);
        const timeStr = new Date(reply.readAt ?? Date.now()).toLocaleTimeString();
        noteEl.textContent = `Saved record · read at ${timeStr}`;

        const fields = reply.fields as Field[];
        const seen = new Set<string>();
        rowsData = fields.map(f => {
          seen.add(f.name);
          const lbl = labelMap.get(f.name);
          const omitted = f.hidden || passwords.includes(f.name) ? 'hidden' : f.unavailable ? 'Value unavailable' : undefined;
          const key = `${rec.table}.${f.name}`;
          return {
            column:f.name, label:lbl?.text ?? '',
            onForm:Boolean(lbl || document.getElementById(key) || document.getElementById('sys_readonly.'+key)),
            dotWalked:false, changed:false, omitted,
            stored:omitted ? '' : f.value,
            ...(!omitted && {display:f.display,refTable:f.refTable})
          };
        });
        // Add dot-walked columns present on the form (no stored value in this record).
        for (const l of labels) {
          if (l.column.includes('.') && !seen.has(l.column)) {
            seen.add(l.column);
            rowsData.push({
              column:l.column, label:l.text, onForm:true, dotWalked:true,
              stored:'', changed:false
            });
          }
        }
        compare(savedTable);
        renderRows();
      } catch {
        if (!open || mine !== seq) return;
        noteEl.textContent = 'Could not read the saved record.';
      } finally {
        if (mine === seq) refreshBtn.disabled = false;
      }
    }

    refreshBtn.addEventListener('click', e => {
      if (!e.isTrusted) return;
      void load();
    });
    void load();
  }

  function openPanel(via:'dblclick'|'keyboard'|'popup') {
    if (window !== window.top && (window.parent !== window.top ||
      window.frameElement?.id !== 'gsft_main' && window.frameElement?.getAttribute('name') !== 'gsft_main')) return;
    const labels = findLabels();
    if (!labels.length) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open = true;
    openedHref = location.href;
    openedRecordId = currentUniqueValue();
    decorateLabels(labels);
    buildPanel(via, labels);
    clearInterval(watchTimer);
    watchTimer = setInterval(() => {
      if (!open) return;
      if (location.href !== openedHref || currentUniqueValue() !== openedRecordId) {
        closePanel(false);
      }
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
    if (target.closest('[data-nowsync-badge],[data-nowsync-panel]')) return;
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

  const onMessage = (m:any) => {
    if (m?.do === 'toggle-fields') {
      toggle(m.via === 'keyboard' ? 'keyboard' : 'popup');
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
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);
})();
