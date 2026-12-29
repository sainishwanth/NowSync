// Chrome serializes these functions into the page's own world. Keep everything they need inside them.
// The page can change what they return, so the caller checks it again.
export type Reply = {kind:'reply'; status:number; type:string; body:string; hasNext?:boolean; total?:number} | {kind:'large'; status:number} | {kind:'gone'|'redirect'|'network'|'timeout'|'unsent'};
export type Look = {servicenow:boolean; unsaved:boolean; clean?:boolean; newRecord?:boolean; record?:{table:string; id:string}};
type Page = Window & {
  g_ck?: unknown;
  g_form?: {getTableName():string; getUniqueValue():string; isNewRecord?():boolean; modified?:unknown};
};

// The session token is used here and never returned.
export async function get(origin:string, path:string, limit:number, ms:number): Promise<Reply> {
  if (window.location.origin !== origin) return {kind:'gone'};
  let token = (window as Page).g_ck;
  for (let i = 0; !token && i < window.frames.length; i++) {
    try { token = (window.frames[i] as Page).g_ck; } catch { /* a frame of another origin */ }
  }
  // window.frames leaves out the classic frame when the navigation shell keeps it in a shadow root.
  const roots:(Document|ShadowRoot)[] = token ? [] : [window.document];
  for (const root of roots) {
    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]')) {
      try { token ||= (frame.contentWindow as Page|null)?.g_ck; } catch { /* a frame of another origin */ }
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const headers:Record<string,string> = {Accept:'application/json'};
  if (typeof token === 'string' && token) headers['X-UserToken'] = token;
  try {
    const response = await window.fetch(origin + path, {
      method:'GET', headers, mode:'same-origin', credentials:'same-origin', redirect:'manual',
      cache:'no-store', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(ms)
    });
    if (response.type === 'opaqueredirect') return {kind:'redirect'};
    const decoder = new TextDecoder('utf-8',{fatal:true});
    const reader = response.body?.getReader();
    let body = '', size = 0;
    while (reader) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel();
        return {kind:'large', status:response.status};
      }
      body += decoder.decode(value,{stream:true});
    }
    // The page limit applies before access checks. Even an empty page may have a successor.
    const hasNext = /;\s*rel\s*=\s*"?next"?(?:\s*[,;]|\s*$)/i.test(response.headers.get('link') ?? '');
    const raw = response.headers.get('X-Total-Count') ?? '';
    const total = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return {kind:'reply', status:response.status, type:response.headers.get('content-type') ?? '', body:body + decoder.decode(),
      ...(hasNext && {hasNext}), ...(Number.isSafeInteger(total) && {total})};
  } catch (e) {
    return {kind:e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network'};
  }
}

// send performs one PATCH. The caller must not try it again: a lost reply can mean that the instance saved it.
// A busy page can run this function late. So end is a point in time, and nothing is sent after it.
export async function send(origin:string, path:string, body:string, limit:number, end:number): Promise<Reply> {
  if (window.location.origin !== origin) return {kind:'gone'};
  let token = (window as Page).g_ck;
  for (let i = 0; !token && i < window.frames.length; i++) {
    try { token = (window.frames[i] as Page).g_ck; } catch { /* a frame of another origin */ }
  }
  // window.frames leaves out the classic frame when the navigation shell keeps it in a shadow root.
  const roots:(Document|ShadowRoot)[] = token ? [] : [window.document];
  for (const root of roots) {
    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]')) {
      try { token ||= (frame.contentWindow as Page|null)?.g_ck; } catch { /* a frame of another origin */ }
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const headers:Record<string,string> = {Accept:'application/json', 'Content-Type':'application/json'};
  if (typeof token === 'string' && token) headers['X-UserToken'] = token;
  const left = end - Date.now();
  if (left <= 0) return {kind:'unsent'};
  try {
    const response = await window.fetch(origin + path, {
      method:'PATCH', headers, body, mode:'same-origin', credentials:'same-origin', redirect:'manual',
      cache:'no-store', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(left)
    });
    if (response.type === 'opaqueredirect') return {kind:'redirect'};
    const decoder = new TextDecoder('utf-8',{fatal:true});
    const reader = response.body?.getReader();
    let text = '', size = 0;
    while (reader) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel();
        return {kind:'large', status:response.status};
      }
      text += decoder.decode(value,{stream:true});
    }
    return {kind:'reply', status:response.status, type:response.headers.get('content-type') ?? '', body:text + decoder.decode()};
  } catch (e) {
    return {kind:e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network'};
  }
}

// put performs one PUT, with the same two rules as send.
export async function put(origin:string, path:string, body:string, limit:number, end:number): Promise<Reply> {
  if (window.location.origin !== origin) return {kind:'gone'};
  let token = (window as Page).g_ck;
  for (let i = 0; !token && i < window.frames.length; i++) {
    try { token = (window.frames[i] as Page).g_ck; } catch { /* a frame of another origin */ }
  }
  const roots:(Document|ShadowRoot)[] = token ? [] : [window.document];
  for (const root of roots) {
    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]')) {
      try { token ||= (frame.contentWindow as Page|null)?.g_ck; } catch { /* a frame of another origin */ }
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const headers:Record<string,string> = {Accept:'application/json', 'Content-Type':'application/json'};
  if (typeof token === 'string' && token) headers['X-UserToken'] = token;
  const left = end - Date.now();
  if (left <= 0) return {kind:'unsent'};
  try {
    const response = await window.fetch(origin + path, {
      method:'PUT', headers, body, mode:'same-origin', credentials:'same-origin', redirect:'manual',
      cache:'no-store', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(left)
    });
    if (response.type === 'opaqueredirect') return {kind:'redirect'};
    const decoder = new TextDecoder('utf-8',{fatal:true});
    const reader = response.body?.getReader();
    let text = '', size = 0;
    while (reader) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel();
        return {kind:'large', status:response.status};
      }
      text += decoder.decode(value,{stream:true});
    }
    return {kind:'reply', status:response.status, type:response.headers.get('content-type') ?? '', body:text + decoder.decode()};
  } catch (e) {
    return {kind:e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network'};
  }
}

// look makes no request. It says whether this is a ServiceNow page and which saved record it shows.
export function look(origin:string, tables:string[]): Look {
  const found:Look = {servicenow:false, unsaved:false};
  try {
    if (window.location.origin !== origin) return found;
    const pages:Page[] = [window];
    let clean = false, doubt = false;
    // The navigation shell may keep its classic frame inside open shadow roots.
    const roots:(Document|ShadowRoot)[] = [window.document];
    for (const root of roots) {
      for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]')) {
        if (frame.contentWindow) pages.push(frame.contentWindow);
      }
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    for (const page of pages) {
      try {
        if (typeof page.g_ck === 'string' && page.g_ck) found.servicenow = true;
        if (page.g_form && page.g_form.modified !== false) doubt = true;
        const url = new URL(page.location.href);
        const table = /^\/([a-z0-9_]+)\.do$/.exec(url.pathname)?.[1];
        const ids = url.searchParams.getAll('sys_id'), form = page.g_form;
        // A query link has no record ID, so there the loaded form names the record.
        const id = (ids[0] ?? form?.getUniqueValue() ?? '').toLowerCase();
        if (url.origin !== origin || !table || ids.length > 1) continue;
        if (form && form.getTableName() !== table) continue;
        const isNew = form?.isNewRecord?.();
        if (isNew === true) {
          if (!ids.length || id === '-1') {
            found.newRecord = true;
            found.unsaved ||= form?.modified === true;
          }
          continue;
        }
        if (!/^[a-f0-9]{32}$/.test(id)) continue;
        // Other pages than forms have a sys_id in the URL too, so a URL alone needs a known table.
        if (!form && !tables.includes(table)) continue;
        // A new form already has an ID. Without one in the URL, the form must say that it is saved.
        if (form && (form.getUniqueValue().toLowerCase() !== id || (isNew ?? !ids.length))) continue;
        const asked = /^sys_id=([a-f0-9]{32})$/i.exec(url.searchParams.get('sysparm_query') ?? '');
        if (!ids.length && asked && asked[1].toLowerCase() !== id) continue;
        found.record = {table, id};
        // A URL alone cannot confirm that reloading is safe.
        found.unsaved ||= form?.modified === true;
        if (form?.modified === false) clean = true;
      } catch { doubt = true; /* a frame that is loading or belongs to another origin */ }
    }
    // One form that does not say that it is unchanged is enough to ask before reloading.
    if (clean && !doubt) found.clean = true;
  } catch { /* the page is going away */ }
  return found;
}
