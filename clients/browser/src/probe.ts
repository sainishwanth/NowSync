type Page = Window & {
  g_ck?: string;
  g_form?: { getTableName(): string; getUniqueValue(): string; isNewRecord?(): boolean };
};
type Snapshot = {
  id: string; name: string; script: string; scope: string; scopeName: string;
  revision: string; updated: string; author: string; active: boolean | null;
};
// Results carry only fixed labels and the HTTP status, never response text.
type Result = {kind:'ok'; record:Snapshot; status:number} | {kind:'http'|'record'|'api'; status:number} |
  {kind:'fields'; status:number; missing:string[]} | {kind:'format'; status:number; subtype:'html'|'unexpected'} |
  {kind:'form'|'changed'|'network'|'timeout'|'large'};

// Chrome serializes this function into the tab. Keep all runtime dependencies inside it.
export async function probe(origin: string): Promise<Result> {
  function context() {
    try {
      if (!/^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com$/.test(origin) || window.location.origin !== origin) return;
      let page: Page = window;
      if (window.location.pathname !== '/sys_script_include.do') {
        // The shell may nest its classic iframe inside open shadow roots.
        const frames: HTMLIFrameElement[] = [];
        const roots: (Document | ShadowRoot)[] = [window.document];
        for (const root of roots) {
          frames.push(...root.querySelectorAll<HTMLIFrameElement>('iframe#gsft_main,iframe[name="gsft_main"]'));
          if (frames.length > 1) return;
          for (const element of root.querySelectorAll('*')) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
          }
        }
        if (frames.length !== 1 || !frames[0].contentWindow) return;
        page = frames[0].contentWindow;
      }
      const url = new URL(page.location.href);
      const ids = url.searchParams.getAll('sys_id');
      const form = page.g_form;
      // The same rules as look in page.ts: without an ID in the URL, a loaded form that is saved names the record.
      const id = (ids[0] ?? form?.getUniqueValue() ?? '').toLowerCase();
      if (url.origin !== origin || url.pathname !== '/sys_script_include.do' || ids.length > 1 || !/^[a-f0-9]{32}$/.test(id)) return;
      if (form && (form.getTableName() !== 'sys_script_include' || form.getUniqueValue().toLowerCase() !== id || (form.isNewRecord?.() ?? !ids.length))) return;
      const asked = /^sys_id=([a-f0-9]{32})$/i.exec(url.searchParams.get('sysparm_query') ?? '');
      if (!ids.length && asked && asked[1].toLowerCase() !== id) return;
      return {id, page, doc:page.document, href:url.href, top:window.location.href};
    } catch { return; } // inaccessible frame or form still loading
  }
  const before = context();
  if (!before) return {kind:'form'};
  const url = new URL('/api/now/table/sys_script_include/' + before.id, origin);
  url.searchParams.set('sysparm_fields','sys_id,name,script,sys_scope,sys_scope.name,sys_mod_count,sys_updated_on,sys_updated_by,active');
  url.searchParams.set('sysparm_display_value','false');
  url.searchParams.set('sysparm_exclude_reference_link','true');
  let status = 0;
  try {
    const headers:Record<string,string> = {Accept:'application/json'};
    const token = before.page.g_ck || (window as Page).g_ck;
    if (typeof token === 'string' && token) headers['X-UserToken'] = token;
    const response = await window.fetch(url.href, {
      method:'GET', headers, mode:'same-origin', credentials:'same-origin', redirect:'error',
      cache:'no-store', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(10000)
    });
    status = response.status;
    if (!response.ok) return {kind:'http', status};
    const type = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!type.includes('application/json')) return {kind:'format', status, subtype:type.includes('text/html') ? 'html' : 'unexpected'};
    const reader = response.body?.getReader();
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let json = '', bytes = 0;
    while (reader) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8 << 20) {
        void reader.cancel();
        return {kind:'large'};
      }
      json += decoder.decode(value,{stream:true});
    }
    const body = JSON.parse(json + decoder.decode());
    const after = context();
    if (!after || after.doc !== before.doc || after.href !== before.href || after.top !== before.top || after.id !== before.id) return {kind:'changed'};
    // An error envelope wins even when a partial result accompanies it.
    if (body?.error || body?.status === 'failure') {
      const message = body.error?.message;
      return {kind:typeof message === 'string' && /no record found/i.test(message) ? 'record' : 'api', status};
    }
    const row = body?.result;
    if (row === null || (Array.isArray(row) && !row.length)) return {kind:'record', status};
    if (typeof row !== 'object' || Array.isArray(row) || (row.sys_id != null && row.sys_id !== before.id)) return {kind:'format', status, subtype:'unexpected'};
    const missing = ['sys_id','name','script'].filter(field => typeof row[field] !== 'string');
    if (missing.length) return {kind:'fields', status, missing};
    const text = (v:unknown) => typeof v === 'string' ? v : '';
    return {kind:'ok', status, record:{
      id:before.id, name:row.name, script:row.script, scope:text(row.sys_scope?.value ?? row.sys_scope),
      scopeName:text(row['sys_scope.name']), revision:text(row.sys_mod_count),
      author:text(row.sys_updated_by), updated:text(row.sys_updated_on),
      active:['true',true,'1'].includes(row.active) ? true : ['false',false,'0'].includes(row.active) ? false : null
    }};
  } catch (e) {
    if (e instanceof SyntaxError) return {kind:'format', status, subtype:'unexpected'};
    return {kind:e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'network'};
  }
}
