// Finds scripts by name and reads the values of one record. No DOM here: the caller supplies the page that asks.
// README.md lists every request.
import {Refusal,isRecordId,supported} from './contract.js';
import {result,signedIn,table as path,type Fetch,type Row} from './provider.js';

export type Match = {table:string; id:string; name?:string; scope?:string};
export type Field = {name:string; value:string; display?:string; refTable?:string};
const labels:Record<string,string> = {sys_script_include:'Script Include', sys_script:'Business rule', sys_script_client:'Client script',
  sp_widget:'Widget', sys_ui_script:'UI script', sys_ui_action:'UI action', sys_ui_page:'UI page', sys_ui_macro:'UI macro',
  catalog_script_client:'Catalog client script', sysauto_script:'Scheduled script', sys_script_fix:'Fix script',
  sysevent_script_action:'Script action', sys_ws_operation:'Scripted REST resource', sp_angular_provider:'Angular provider',
  sp_css:'Style sheet', sp_header_footer:'Header or footer'};
export const kinds:Record<string,string> = Object.fromEntries(supported.map(s => [s.table, labels[s.table] ?? s.table]));
const shown = 50, parallel = 4;

// Access may change with the account, so an answer counts only if the same user is signed in before and after.
async function asOneUser<T>(fetch:Fetch, work:() => Promise<T>): Promise<T> {
  const user = await signedIn(fetch), done = await work();
  if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
  return done;
}

// Letter case and accents may not matter to the instance.
const fold = (text:string) => text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();

function match(table:string, text:string, row:Row|null): Match {
  const {sys_id:id, name, sys_class_name:kind, sys_scope:scope} = row ?? {}, scopeName = row?.['sys_scope.scope'];
  // A left out field is hidden. An instance that ignores a condition answers with other records.
  if (!isRecordId(id) || kind !== undefined && kind !== table || scope !== undefined && scope !== 'global' && !isRecordId(scope)
    || scopeName !== undefined && typeof scopeName !== 'string'
    || name !== undefined && (typeof name !== 'string' || !fold(name).includes(fold(text)))) throw new Refusal('invalid_reply');
  return {table, id, ...(name !== undefined && {name}), ...(scopeName && {scope:scopeName})};
}

// Only script searches can skip a table that is not installed.
async function searchTable(fetch:Fetch, table:string, text:string): Promise<Match[]|'missing'|'denied'> {
  const url = path(table, 'sys_id,name,sys_class_name,sys_scope,sys_scope.scope',
    `sys_class_name=${table}^nameLIKE${text}^ORDERBYname`, shown + 1);
  const reply = await fetch(url);
  if (reply.status === 400 && /application\/json/i.test(reply.type)) {
    let answer;
    try { answer = JSON.parse(reply.body); } catch { throw new Refusal('instance_unavailable'); }
    if (answer?.status === 'failure' && answer.error?.message === `Invalid table ${table}`) return 'missing';
  }
  const got = await result(async () => reply, url);
  if ('access' in got) return 'denied';
  if (!Array.isArray(got.value)) throw new Refusal('invalid_reply');
  return got.value.map(row => match(table, text, row));
}

// find lists the supported scripts whose name contains the text.
export async function find(fetch:Fetch, typed:string): Promise<{matches:Match[]; denied:string[]; missing:string[]; more:string[]}> {
  const text = typed.trim();
  // Anything else could add a condition or be evaluated by the instance.
  if (!/^[\p{L}\p{M}\p{Nd} _.-]{2,80}$/u.test(text)) throw new Refusal('invalid_params');
  return asOneUser(fetch, async () => {
    const tables = Object.keys(kinds), waiting = [...tables], found = new Map<string,Match[]>(), missing = new Set<string>();
    await Promise.all(Array.from({length:parallel}, async () => {
      try {
        for (let table; table = waiting.shift();) {
          const rows = await searchTable(fetch, table, text);
          if (rows === 'missing') missing.add(table);
          else if (rows !== 'denied') found.set(table, rows);
        }
      } catch (error) {
        waiting.length = 0;
        throw error;
      }
    }));
    // A hidden class can leave the same id in both lists. Prefer the child's form.
    for (const [parent,child] of [['sp_widget','sp_header_footer'],['sys_script_client','catalog_script_client']]) {
      const rows = found.get(parent), children = found.get(child);
      if (rows && children) {
        const ids = new Set(children.map(row => row.id));
        found.set(parent, rows.filter(row => !ids.has(row.id)));
      }
    }
    return {matches:tables.flatMap(t => found.get(t)?.slice(0, shown) ?? []),
      denied:tables.filter(t => !found.has(t) && !missing.has(t)), missing:tables.filter(t => missing.has(t)),
      more:tables.filter(t => (found.get(t)?.length ?? 0) > shown)};
  });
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
type PanelField = Field | {name:string; hidden:true} | {name:string; unavailable:true};
export function values(fetch:Fetch,table:string,id:string,origin?:string):Promise<Field[]>;
export function values(fetch:Fetch,table:string,id:string,origin:string,passwords:Set<string>):Promise<PanelField[]>;
export async function values(fetch:Fetch, table:string, id:string, origin?:string, passwords?:Set<string>): Promise<PanelField[]> {
  return asOneUser(fetch, async () => {
    const exclude = origin ? 'false' : 'true';
    const got = await result(fetch, `/api/now/table/${table}/${id}?sysparm_display_value=all&sysparm_exclude_reference_link=${exclude}`);
    if ('access' in got) throw new Refusal('field_unavailable');
    const row = got.value as Record<string,{value?:unknown; display_value?:unknown; link?:unknown}|null>|null|undefined;
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Refusal('invalid_reply');
    const fields = Object.entries(row).map(([name,field]):PanelField => {
      const value = field?.value, display = field?.display_value;
      if (name === 'sys_id' && value !== id) throw new Refusal('invalid_reply');
      if (passwords && (passwords.has(name) || /password|passwd|secret|_token$/i.test(name))) return {name,hidden:true};
      if (typeof value !== 'string') {
        if (passwords) return {name,unavailable:true};
        throw new Refusal('invalid_reply');
      }
      const refTable = origin ? referenceTable(field?.link, origin, value) : undefined;
      return {name, value, ...(typeof display === 'string' && display !== value && {display}), ...(refTable && {refTable})};
    });
    return fields.sort((a,b) => a.name < b.name ? -1 : 1);
  });
}
