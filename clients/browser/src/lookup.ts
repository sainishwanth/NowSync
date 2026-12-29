import type {ProviderFindParams,ProviderFindResult} from '../../../contracts/v1/types.js';
// Finds scripts by name and reads the values of one record. No DOM here: the caller supplies the page that asks.
// README.md lists every request.
import {Refusal,isRecordId,supported,within} from './contract.js';
import {inTab,result,signedIn,table as path,type Fetch,type Row} from './provider.js';

export type Match = {table:string; id:string; name?:string; scope?:string};
export type Field = {name:string; value:string; display?:string; refTable?:string}
  | {name:string; hidden:true} | {name:string; unavailable:true};
const labels:Record<string,string> = {sys_script_include:'Script Include', sys_script:'Business rule', sys_script_client:'Client script',
  sp_widget:'Widget', sys_ui_script:'UI script', sys_ui_action:'UI action', sys_ui_page:'UI page', sys_ui_macro:'UI macro',
  catalog_script_client:'Catalog client script', sysauto_script:'Scheduled script', sys_script_fix:'Fix script',
  sysevent_script_action:'Script action', sys_ws_operation:'Scripted REST resource', sp_angular_provider:'Angular provider',
  sp_css:'Style sheet', sp_header_footer:'Header or footer'};
export const kinds:Record<string,string> = Object.fromEntries(supported.map(s => [s.table, labels[s.table] ?? s.table]));
const shown = 50;

// Anything else could add a condition or be evaluated by the instance.
export const canFind = (typed:string) => validSearch(typed.trim());

// Access may change with the account, so an answer counts only if the same user is signed in before and after.
async function asOneUser<T>(fetch:Fetch, work:(userId:string) => Promise<T>): Promise<T> {
  const user = await signedIn(fetch), done = await work(user.id);
  if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
  return done;
}

// Letter case and accents may not matter to the instance.
const fold = (text:string) => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();

function match(table:string, row:Row|null): Match {
  const {sys_id:id, name, sys_class_name:kind, sys_scope:scope} = row ?? {}, scopeName = row?.['sys_scope.scope'];
  // A left out field is hidden. An instance that ignores a condition answers with other records.
  if (!isRecordId(id) || kind !== undefined && kind !== table || scope !== undefined && scope !== 'global' && !isRecordId(scope)
    || scopeName !== undefined && typeof scopeName !== 'string'
    || name !== undefined && typeof name !== 'string') throw new Refusal('invalid_reply');
  return {table, id, ...(name !== undefined && {name}), ...(scopeName && {scope:scopeName})};
}

// Only script searches can skip a table that is not installed.
async function searchTable(fetch:Fetch, table:string, text:string): Promise<{rows:Match[]; cut:boolean; hidden:boolean}|'missing'|'denied'> {
  const url = path(table, 'sys_id,name,sys_class_name,sys_scope,sys_scope.scope',
    `sys_class_name=${table}^nameLIKE${text}^ORDERBYname`, shown + 1);
  const reply = await fetch(url);
  if (reply.status === 400 && /application\/json/i.test(reply.type)) {
    let answer;
    try { answer = JSON.parse(reply.body); } catch { throw new Refusal('instance_unavailable'); }
    if (answer?.status === 'failure' && answer.error?.message === `Invalid table ${table}`) return 'missing';
  }
  const got = await result(async () => reply, url);
  if ('access' in got) return got.access;
  if (!Array.isArray(got.value)) throw new Refusal('invalid_reply');
  const needle = fold(text);
  const rows = got.value.map(row => match(table, row)).filter(row => row.name === undefined || fold(row.name).includes(needle));
  const cut = reply.hasNext === true || got.value.length > shown;
  const hidden = !cut && Number.isSafeInteger(reply.total) && reply.total! > got.value.length;
  return {rows, cut:cut || rows.length !== got.value.length, hidden};
}

export const validSearch = (text:unknown):text is string =>
  typeof text === 'string' && /^[\p{L}\p{M}\p{Nd} _.-]{2,80}$/u.test(text);

// Reserve the identity check's normal budget even when two table reads stall.
async function search(fetch:Fetch, text:string, end:number) {
  if (!validSearch(text)) throw new Refusal('invalid_params');
  const cutoff = end - 4500;
  return asOneUser(fetch, async userId => {
    const tables = Object.keys(kinds), waiting = [...tables], found = new Map<string,Match[]>();
    const denied = new Set<string>(), missing = new Set<string>(), more = new Set<string>(), hidden = new Set<string>();
    async function worker() {
      try {
        for (let table; (table = waiting.shift()) && Date.now() < cutoff;) {
          const page = await within(cutoff - Date.now(),
            searchTable(path => fetch(path,undefined,undefined,cutoff), table, text), () => undefined);
          if (!page || Date.now() >= cutoff) return;
          if (page === 'missing') missing.add(table);
          else if (page === 'denied') denied.add(table);
          else {
            if (page.cut) more.add(table);
            if (page.hidden) hidden.add(table);
            found.set(table, page.rows);
          }
        }
      } catch (error) {
        waiting.length = 0;
        if (error instanceof Refusal && error.outcome === 'timeout' && Date.now() >= cutoff) return;
        throw error;
      }
    }
    await Promise.all([worker(), worker()]);
    // A hidden class can leave the same id in both lists. Prefer the child's form.
    for (const [parent,child] of [['sp_widget','sp_header_footer'],['sys_script_client','catalog_script_client']]) {
      const rows = found.get(parent), children = found.get(child);
      if (rows && children) {
        const ids = new Set(children.map(row => row.id));
        found.set(parent, rows.filter(row => !ids.has(row.id)));
      }
    }
    return {matches:tables.flatMap(t => found.get(t)?.slice(0, shown) ?? []),
      searched:tables.filter(t => found.has(t)), denied:tables.filter(t => denied.has(t)), missing:tables.filter(t => missing.has(t)),
      unsearched:tables.filter(t => !found.has(t) && !missing.has(t) && !denied.has(t)),
      more:tables.filter(t => more.has(t)), hidden:tables.filter(t => hidden.has(t)), userId};
  });
}

export async function find(fetch:Fetch, typed:string, end = Date.now() + 18000) {
  const {userId,...page} = await search(fetch,typed.trim(),end);
  return page;
}

// A newer editor or CLI search replaces this origin's previous search.
// Wait for its current work to settle before starting the next identity check.
const searches = new Map<string,Promise<void>>();
export async function findScripts({origin,text}:ProviderFindParams):Promise<ProviderFindResult> {
  const previous = searches.get(origin), deadline = Date.now() + 18000;
  let release!:()=>void;
  const done = new Promise<void>(resolve=>{release=resolve;});
  searches.set(origin,done);
  try {
    await previous;
    const check = () => { if (searches.get(origin) !== done) throw new Refusal('search_replaced'); };
    check();
    const left = deadline - Date.now();
    if (left <= 0) throw new Refusal('timeout');
    const {matches,...page} = await inTab(origin,left,fetch=>search(async (...args)=>{
      check();
      try { return await fetch(...args); } finally { check(); }
    },text.trim(),deadline));
    check();
    return {origin,...page,matches:matches.map(({id,...m})=>({...m,recordId:id,kind:kinds[m.table]}))};
  } finally {
    if (searches.get(origin) === done) searches.delete(origin);
    release();
  }
}

function referenceTable(link:unknown, origin:string, value:string): string|undefined {
  if (typeof link !== 'string' || !isRecordId(value)) return;
  try {
    const u = new URL(link);
    if (u.origin !== origin) return;
    const m = /^\/api\/now\/table\/([a-z][a-z0-9_]{0,79})\/([a-f0-9]{32})$/.exec(u.pathname);
    return m && m[2] === value ? m[1] : undefined;
  } catch { return; }
}

// values reads every field that the account may see of one saved record.
// Passing origin requests reference links so the caller can link to referenced records safely.
export async function values(fetch:Fetch, table:string, id:string, origin?:string, passwords?:Set<string>): Promise<Field[]> {
  return asOneUser(fetch, async () => {
    const exclude = origin ? 'false' : 'true';
    const got = await result(fetch, `/api/now/table/${table}/${id}?sysparm_display_value=all&sysparm_exclude_reference_link=${exclude}`);
    if ('access' in got) throw new Refusal('field_unavailable');
    const row = got.value as Record<string,{value?:unknown; display_value?:unknown; link?:unknown}|null>|null|undefined;
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Refusal('invalid_reply');
    const fields = Object.entries(row).map(([name,field]):Field => {
      const value = field?.value, display = field?.display_value;
      if (name === 'sys_id' && value !== id) throw new Refusal('invalid_reply');
      if (passwords?.has(name) || /password|passwd|secret|_token$/i.test(name)) return {name,hidden:true};
      if (typeof value !== 'string') return {name,unavailable:true};
      const refTable = origin ? referenceTable(field?.link, origin, value) : undefined;
      return {name, value, ...(typeof display === 'string' && display !== value && {display}), ...(refTable && {refTable})};
    });
    return fields.sort((a,b) => a.name < b.name ? -1 : 1);
  });
}