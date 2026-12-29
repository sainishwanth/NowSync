// Reads through a signed-in tab. README.md lists every request.
import type {FieldValue,Instance,ProviderCaptureParams,ProviderCaptureResult,ProviderListParams,ProviderListResult,ProviderReadParams,ProviderReadResult,ProviderReviewPageParams,ProviderReviewPageResult,ProviderScopeParams,ProviderScopeResult,ProviderUpdateParams,ProviderUpdateResult,ProviderUpdatesParams,ProviderUpdatesResult,ReviewRow,ReviewScope,ReviewSet,Scope,UpdateEntry,UpdateSet,User} from '../../../contracts/v1/types.js';
import {Refusal,isLabel,isRecordId,within} from './contract.js';
import {isDefinite,mark,unmark} from './marker.js';
import {get,put,send,type Reply} from './page.js';

const maxReply = 8 << 20; // the largest message to the service
// The service waits 5 s for an identity and 20 s for a read. Answer before that.
const identityTime = 4500, readTime = 18000, tabTime = 1000;

// The time was over or the instance was disconnected before the write could start. So it certainly was not sent.
class Unsent extends Refusal {
  constructor() { super('provider_unavailable'); }
}

export type Row = Record<string,unknown>;
export type Fetch = (path:string, body?:string, method?:'PATCH'|'PUT', deadline?:number) => Promise<Reply & {kind:'reply'}>;
type Found = {row:Row} | {access:'missing'|'denied'};

async function tabs(origin:string) {
  const all = await chrome.tabs.query({url:origin + '/*'});
  return all.filter(t => t.id != null && !t.discarded && !(t as {frozen?:boolean}).frozen && t.url && new URL(t.url).origin === origin)
    .sort((a,b) => Number(b.active) - Number(a.active) || Number(b.status === 'complete') - Number(a.status === 'complete')
      || ((b as {lastAccessed?:number}).lastAccessed ?? 0) - ((a as {lastAccessed?:number}).lastAccessed ?? 0));
}

// document returns the page now in the tab, unless the tab is stuck or moved away.
export async function currentDocument(tabId:number, origin:string) {
  try {
    const [found] = await within(tabTime, chrome.scripting.executeScript({target:{tabId}, injectImmediately:true, func:() => location.origin}), () => []);
    return found?.result === origin ? found.documentId : undefined;
  } catch { return; }
}

async function request(tabId:number, documentId:string, origin:string, path:string, end:number, body?:string, method?:'PATCH'|'PUT'): Promise<Reply & {kind:'reply'}> {
  const left = end - Date.now();
  if (left <= 0) throw body === undefined ? new Refusal('timeout') : new Unsent();
  let reply:Reply|null|undefined;
  try {
    let script;
    if (body === undefined) {
      script = chrome.scripting.executeScript({target:{tabId, documentIds:[documentId]}, world:'MAIN', injectImmediately:true, func:get, args:[origin, path, maxReply, left]});
    } else if (method === 'PUT') {
      script = chrome.scripting.executeScript({target:{tabId, documentIds:[documentId]}, world:'MAIN', injectImmediately:true, func:put, args:[origin, path, body, maxReply, end]});
    } else {
      script = chrome.scripting.executeScript({target:{tabId, documentIds:[documentId]}, world:'MAIN', injectImmediately:true, func:send, args:[origin, path, body, maxReply, end]});
    }
    const [injection] = await within(left + 200, script, () => { throw new Refusal('timeout'); });
    reply = injection?.result;
  } catch (e) {
    throw e instanceof Refusal ? e : new Refusal('tab_unavailable');
  }
  switch (reply?.kind) {
    case 'reply':
      if (typeof reply.status !== 'number' || typeof reply.type !== 'string' || typeof reply.body !== 'string') break;
      if (reply.body.length > maxReply || new TextEncoder().encode(reply.body).length > maxReply) {
        // The status only matters for a write: it tells whether the write can still arrive.
        if (body === undefined || isDefinite(reply)) throw new Refusal('too_large');
        break;
      }
      return reply;
    // The API itself never redirects. Sign-in and single sign-on do.
    case 'redirect': throw new Refusal('not_signed_in');
    case 'large':
      if (body === undefined || typeof reply.status === 'number' && isDefinite(reply)) throw new Refusal('too_large');
      break;
    case 'timeout': throw new Refusal('timeout');
    case 'unsent': throw new Unsent();
    case 'network': break;
    default: throw new Refusal('tab_unavailable');
  }
  throw new Refusal('instance_unavailable');
}

// inTab tries the open tabs until one has a usable session. It never opens or navigates one.
// The second round is for a page that went away during the work.
export async function inTab<T>(origin:string, time:number, work:(fetch:Fetch) => Promise<T>, begun?: {sent:boolean}): Promise<T> {
  const end = Date.now() + time;
  let problem = new Refusal('tab_unavailable');
  for (let round = 0; round < 2 && problem.outcome === 'tab_unavailable'; round++) {
    for (const tab of await tabs(origin)) {
      if (Date.now() >= end) throw new Refusal('timeout');
      const documentId = await currentDocument(tab.id!, origin);
      if (!documentId) continue;
      try {
        return await work((path, body, method, deadline = end) => request(tab.id!, documentId, origin, path, Math.min(end, deadline), body, method));
      } catch (e) {
        // Once the update has been handed to the instance, another try could save it twice.
        if (begun?.sent && !(e instanceof Unsent)) throw new Refusal('instance_unavailable');
        if (!(e instanceof Refusal) || e.outcome !== 'not_signed_in' && e.outcome !== 'tab_unavailable') throw e;
        if (e.outcome === 'not_signed_in') problem = e;
      }
    }
  }
  throw problem;
}

// inPage works in the page that this tab shows now. Unlike inTab it never tries another one.
export async function inPage<T>(tabId:number, origin:string, work:(fetch:Fetch, end:number) => Promise<T>): Promise<T> {
  const end = Date.now() + readTime, documentId = await currentDocument(tabId, origin);
  if (!documentId) throw new Refusal('tab_unavailable');
  return work((path, body, method, deadline = end) => request(tabId, documentId, origin, path, Math.min(end, deadline), body, method), end);
}

export const table = (path:string, fields:string, query?:string, limit = 2) => `/api/now/table/${path}?` + new URLSearchParams({
  ...(query && {sysparm_query:query, sysparm_limit:String(limit)}),
  sysparm_fields:fields, sysparm_display_value:'false', sysparm_exclude_reference_link:'true'});

export async function result(fetch:Fetch, path:string): Promise<{value:unknown} | {access:'missing'|'denied'}> {
  const {status,type,body} = await fetch(path);
  if (status === 401) throw new Refusal('not_signed_in');
  if (status === 403) return {access:'denied'};
  if (status === 200 && /text\/html/i.test(type)) throw new Refusal('not_signed_in');
  if (status !== 200 && status !== 404 || !/application\/json/i.test(type)) throw new Refusal('instance_unavailable');
  let answer:any;
  try { answer = JSON.parse(body); } catch { throw new Refusal('instance_unavailable'); }
  if (answer?.error || answer?.status === 'failure' || status === 404) {
    if (status === 404 || /no record found/i.test(String(answer.error?.message))) return {access:'missing'};
    throw new Refusal('instance_unavailable');
  }
  return {value:answer?.result};
}

async function record(fetch:Fetch, name:string, id:string, fields:string): Promise<Found> {
  const got = await result(fetch, table(`${name}/${id}`, fields));
  if ('access' in got) return got;
  const row = got.value as Row|null|undefined;
  if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Refusal('instance_unavailable');
  // A missing sys_id only means that this field is hidden.
  if (row.sys_id !== undefined && row.sys_id !== id) throw new Refusal('instance_unavailable');
  return {row};
}

async function list(fetch:Fetch, name:string, query:string, fields:string, limit?:number): Promise<Row[]> {
  const got = await result(fetch, table(name, fields, query, limit));
  if ('access' in got) return [];
  if (!Array.isArray(got.value) || got.value.some(row => row === null || typeof row !== 'object')) throw new Refusal('instance_unavailable');
  return got.value;
}

// The instance itself says who is signed in. Two rows would mean that it ignored the condition.
export async function signedIn(fetch:Fetch): Promise<User> {
  const rows = await list(fetch, 'sys_user', 'sys_id=javascript:gs.getUserID()', 'sys_id,name,user_name');
  const id = rows[0]?.sys_id;
  if (rows.length !== 1 || !isRecordId(id)) throw new Refusal('instance_unavailable');
  return {id, name:[rows[0].name, rows[0].user_name].find(isLabel) ?? id};
}

// Optional context that cannot be read is unknown. It never stops the work.
const optional = <T>(work:Promise<T>) => work.catch(() => undefined);

async function updateSet(fetch:Fetch, id:unknown): Promise<{set:UpdateSet; application:unknown}|undefined> {
  if (!isRecordId(id)) return;
  const got = await record(fetch, 'sys_update_set', id, 'sys_id,name,state,is_default,application');
  if (!('row' in got) || !isLabel(got.row.name) || !isLabel(got.row.state)) return;
  // Left out when it cannot be read. The service then holds the push.
  const isDefault = got.row.is_default === 'true' ? true : got.row.is_default === 'false' ? false : undefined;
  const set = {id, name:got.row.name, state:got.row.state, ...(isDefault !== undefined && {isDefault})};
  return {set, application:got.row.application};
}

async function sessionScope(fetch:Fetch, id:unknown): Promise<Scope|undefined> {
  if (id === 'global') return {id, name:'Global'};
  if (!isRecordId(id)) return;
  const got = await record(fetch, 'sys_scope', id, 'sys_id,name');
  if ('row' in got && isLabel(got.row.name)) return {id, name:got.row.name};
}

// "contest" ends in "test", so the ambiguous words count only as a word of their own.
const development = /(dev|uat|sandbox)\d*$|(^|-)(test|tst|qa|sit|stage|staging|train|training|demo)\d*$/;

function isProduction(origin:string, properties:Row[]|undefined) {
  // Personal developer instances ship with the property set to true. ServiceNow names them dev and a number.
  if (/^https:\/\/dev\d{5,}\.service-now\.com$/.test(origin)) return false;
  // The read failed, so the property could say true. A refused read or a missing property arrives as a list.
  if (!properties) return true;
  const value = properties.length === 1 ? properties[0].value : undefined;
  if (value === 'true' || value === 'false') return value === 'true';
  const name = origin.match(/^https:\/\/([a-z0-9-]+)\.service-now\.com$/)?.[1];
  return !name || !development.test(name);
}

// own returns the preferences only when each one is of this user and has a name that was asked for. An instance that ignores
// a condition answers with rows of other users, and their update set must not count as the one of this user.
const own = (rows:Row[], user:User, names:string[]) => rows.every(row => row?.user === user.id && names.includes(row.name as string)) ? rows : undefined;
const valueOf = (rows:Row[]|undefined, name:string) => {
  const values = new Set(rows?.filter(row => row.name === name).map(row => row.value));
  return values.size === 1 ? [...values][0] : undefined;
};

// currentSet asks for the preference of the current update set alone.
async function currentSet(fetch:Fetch, user:User) {
  const rows = await list(fetch, 'sys_user_preference', `user=${user.id}^name=sys_update_set`, 'user,name,value', 10);
  return valueOf(own(rows, user, ['sys_update_set']), 'sys_update_set');
}

export async function identity(origin:string): Promise<Instance> {
  return inTab(origin, identityTime, async fetch => {
    const user = await signedIn(fetch);
    const [rows,properties] = await Promise.all([
      optional(list(fetch, 'sys_user_preference', `user=${user.id}^nameINsys_update_set,apps.current_app`, 'user,name,value', 10)),
      optional(list(fetch, 'sys_properties', 'name=glide.installation.production', 'value'))]);
    const preferences = rows && own(rows, user, ['sys_update_set','apps.current_app']);
    // One odd row spoils the whole answer. If it is the scope preference, the set can still be read alone.
    const setId = rows && !preferences ? await optional(currentSet(fetch, user)) : valueOf(preferences, 'sys_update_set');
    // Without a saved choice the session works in global. An empty list proves nothing: access rules may have hidden the rows.
    const chosen = preferences?.some(p => p.name === 'sys_update_set') && preferences.every(p => p.name === 'sys_update_set')
      ? 'global' : valueOf(preferences, 'apps.current_app');
    // apps.current_app can still name the old scope after the picker has switched.
    const current = await optional(updateSet(fetch, setId));
    // A set without a readable application gets no scope. The service then holds a push at the review, because the last check would refuse it.
    const scope = await optional(sessionScope(fetch, current ? current.application : chosen));
    return {origin, user, ...(scope && {scope}), ...(current && {updateSet:current.set}), production:isProduction(origin, properties)};
  });
}

const evidence = 'sys_scope,sys_scope.scope,sys_mod_count,sys_updated_on,sys_updated_by';

export async function read({origin,table:name,recordId,fields}:ProviderReadParams): Promise<ProviderReadResult> {
  return inTab(origin, readTime, async fetch => {
    const user = await signedIn(fetch);
    const got = await record(fetch, name, recordId, ['sys_id','name',...fields,evidence].join());
    // Impersonation or a new sign-in in between would credit the text to the wrong account.
    if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
    const reply = {origin, table:name, recordId, userId:user.id};
    if ('access' in got) return {...reply, fields:fields.map(field => ({field, access:got.access}))};
    const {row} = got;
    const matches = (key:string, pattern:RegExp) => typeof row[key] === 'string' && pattern.test(row[key]) ? row[key] : undefined;
    const revision = matches('sys_mod_count', /^[0-9]{1,10}$/);
    const values = fields.map((field):FieldValue => {
      const text = row[field];
      if (text === undefined) return {field, access:'hidden'};
      // Half a surrogate pair would silently become another character on its way to the service.
      if (typeof text !== 'string' || /\p{Surrogate}/u.test(text) || !revision || row.sys_id !== recordId) throw new Refusal('instance_unavailable');
      return {field, access:'present', text};
    });
    const updatedOn = matches('sys_updated_on', /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    const scope = row.sys_scope, scopeName = row['sys_scope.scope'];
    return {...reply, ...(isLabel(row.name) && {name:row.name}), ...(revision && {revision}), ...(updatedOn && {updatedOn}),
      ...(isLabel(row.sys_updated_by) && {updatedBy:row.sys_updated_by}),
      ...((scope === 'global' || isRecordId(scope)) && isLabel(scopeName) && {scope:{id:scope, name:scopeName}}),
      fields:values};
  });
}

// tablesOf counts the records of one scope by table. It asks for no record.
async function tablesOf(fetch:Fetch, name:string): Promise<Pick<ProviderScopeResult,'access'|'scope'|'tables'>> {
  let id = 'global';
  if (name !== 'global') {
    const got = await result(fetch, table('sys_scope', 'sys_id,scope', `scope=${name}`));
    if ('access' in got) return {access:got.access, tables:[]};
    if (!Array.isArray(got.value)) throw new Refusal('instance_unavailable');
    const rows = got.value as Row[], found = rows[0]?.scope;
    // The instance ignores upper and lower case, the caller does not.
    if (!rows.length || rows.length === 1 && typeof found === 'string' && found !== name && found.toLowerCase() === name.toLowerCase()) return {access:'missing', tables:[]};
    const known = rows[0]?.sys_id;
    if (rows.length !== 1 || found !== name || !isRecordId(known)) throw new Refusal('instance_unavailable');
    id = known;
  }
  const got = await result(fetch, '/api/now/stats/sys_metadata?' + new URLSearchParams({
    sysparm_query:`sys_scope=${id}`, sysparm_count:'true', sysparm_group_by:'sys_class_name'}));
  if ('access' in got && got.access === 'denied') return {access:'denied', tables:[]};
  if ('access' in got || !Array.isArray(got.value)) throw new Refusal('instance_unavailable');
  const tables = (got.value as any[]).map(group => ({table:group?.groupby_fields?.[0]?.value, count:Number(counted(group?.stats?.count) ?? NaN)}))
    .filter(t => t.table !== ''); // records without a table have no name to report
  if (!tables.every(t => typeof t.table === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(t.table) && t.count <= 0xffffffff)) throw new Refusal('instance_unavailable');
  return {access:'present', scope:{id, name}, tables};
}

export async function scope({origin,scope:name}:ProviderScopeParams): Promise<ProviderScopeResult> {
  return inTab(origin, readTime, async fetch => {
    const user = await signedIn(fetch);
    const found = await tablesOf(fetch, name);
    if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
    return {origin, userId:user.id, ...found};
  });
}

// names lists one page of a table in one scope, without any script. A page can be short before the end,
// because the instance removes records that the user may not see after it has cut the page.
export async function names({origin,table:name,scopeId,offset,limit}:ProviderListParams): Promise<ProviderListResult> {
  return inTab(origin, readTime, async fetch => {
    const user = await signedIn(fetch);
    const got = await result(fetch, table(name, 'sys_id,name,sys_class_name,sys_scope',
      `sys_scope=${scopeId}^sys_class_name=${name}^ORDERBYsys_id`, limit) + `&sysparm_offset=${offset}`);
    if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
    const reply = {origin, table:name, scopeId, offset, userId:user.id};
    if ('access' in got) return {...reply, access:got.access, records:[]};
    if (!Array.isArray(got.value) || got.value.length > limit) throw new Refusal('instance_unavailable');
    const records = (got.value as Row[]).map(row => {
      // A row of another scope would mean that the instance ignored the condition.
      const id = row?.sys_id;
      if (!isRecordId(id) || row.sys_scope !== scopeId || row.sys_class_name !== name) throw new Refusal('instance_unavailable');
      return {id,...(isLabel(row.name) && {name:row.name})};
    });
    return {...reply, access:'present', records};
  });
}

// updates lists one page of an update set and counts all of it. An entry that the user may not read is
// only counted. The payload, which holds the record itself, is never requested.
export async function updates({origin,updateSetId,offset,limit}:ProviderUpdatesParams): Promise<ProviderUpdatesResult> {
  return inTab(origin, readTime, async fetch => {
    const user = await signedIn(fetch), reply = {origin, updateSetId, offset, userId:user.id};
    const total = await result(fetch, '/api/now/stats/sys_update_xml?' + new URLSearchParams({
      sysparm_query:`update_set=${updateSetId}`, sysparm_count:'true'}));
    const got = 'access' in total ? total : await result(fetch, table('sys_update_xml', 'sys_id,name,target_name,update_set',
      `update_set=${updateSetId}^ORDERBYsys_id`, limit) + `&sysparm_offset=${offset}`);
    if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
    // The count can be there although the entries are refused. That is neither an empty set nor a set of hidden entries.
    if ('access' in got && got.access === 'denied') return {...reply, access:'denied', count:0, entries:[]};
    if ('access' in total || 'access' in got) throw new Refusal('instance_unavailable');
    const count = Number(counted((total.value as any)?.stats?.count) ?? NaN);
    if (!(count <= 0xffffffff)) throw new Refusal('instance_unavailable');
    if (!Array.isArray(got.value) || got.value.length > limit) throw new Refusal('instance_unavailable');
    const entries = (got.value as Row[]).flatMap((row):UpdateEntry[] => {
      const {sys_id:id, name, target_name:label, update_set:set} = row ?? {};
      if (set !== undefined && set !== updateSetId || id !== undefined && !isRecordId(id)) throw new Refusal('instance_unavailable');
      if (!isRecordId(id) || set === undefined || typeof name !== 'string') return [];
      // Dictionary entries, form layouts and the like are named by their content, not by a sys_id.
      const [,of,recordId] = name.match(/^([a-z][a-z0-9_]{0,79})_([a-f0-9]{32})$/) ?? [];
      return [{id, ...(of && {table:of, recordId, ...(isLabel(label) && {name:label})})}];
    });
    return {...reply, access:'present', count, entries};
  });
}

// Text for a review stays as the instance sent it, except for half a surrogate pair, which no message can hold.
const shown = (v:unknown) => typeof v === 'string' ? v.replace(/\p{Surrogate}/gu, '\ufffd') : undefined;
const flag = (v:unknown) => v === 'true' ? true : v === 'false' ? false : undefined;
// present leaves out what the instance did not show, so that nobody takes it for an empty value.
const present = <T extends object>(facts:T) => Object.fromEntries(Object.entries(facts).filter(([,v]) => v !== undefined)) as T;
const application = (id:unknown, name:unknown): ReviewScope|undefined => id === 'global' || isRecordId(id) ? present({id, name:shown(name)}) : undefined;

const reviewSet = (id:string, row:Row, at = '') => present<ReviewSet>({id, name:shown(row[at + 'name']), state:shown(row[at + 'state']),
  isDefault:flag(row[at + 'is_default']), scope:application(row[at + 'application'], row[at + 'application.name'])});
const reviewRow = (id:string, row:Row) => present<ReviewRow>({id, name:shown(row.name), type:shown(row.type), targetName:shown(row.target_name), action:shown(row.action),
  scope:application(row.application, row['application.name']), replaceOnUpgrade:flag(row.replace_on_upgrade), updatedBy:shown(row.sys_updated_by),
  updatedOn:typeof row.sys_updated_on === 'string' && stamp.test(row.sys_updated_on) ? row.sys_updated_on : undefined});

const reviewFields = 'sys_id,name,type,target_name,action,application,application.name,replace_on_upgrade,update_set,sys_updated_by,sys_updated_on';
const otherSetFields = ',update_set.name,update_set.state,update_set.application,update_set.application.name';

// reviewPage lists one page of an update set with what a review shows of each entry. With names it lists the entries that have
// exactly these names in other update sets in progress. It never requests the payload, which holds the record itself.
// An instance ignores a condition that it does not know and answers with other rows. So each row is checked.
export async function reviewPage({origin,updateSetId,offset,limit,names}:ProviderReviewPageParams): Promise<ProviderReviewPageResult> {
  return inTab(origin, readTime, async fetch => {
    const user = await signedIn(fetch), reply = {origin, updateSetId, offset, userId:user.id};
    const set = names || offset ? undefined : await record(fetch, 'sys_update_set', updateSetId, 'sys_id,name,state,is_default,application,application.name');
    const query = names ? `nameIN${names.join()}^update_set!=${updateSetId}^update_set.state=in progress` : `update_set=${updateSetId}`;
    const total = await result(fetch, '/api/now/stats/sys_update_xml?' + new URLSearchParams({sysparm_query:query, sysparm_count:'true'}));
    const got = 'access' in total ? total : await result(fetch, table('sys_update_xml', reviewFields + (names ? otherSetFields : ''),
      query + '^ORDERBYsys_id', limit) + `&sysparm_offset=${offset}`);
    if ((await signedIn(fetch)).id !== user.id) throw new Refusal('identity_changed');
    const about = set && 'row' in set ? {updateSet:reviewSet(updateSetId, set.row)} : {};
    // The count can be there although the entries are refused. That is neither an empty set nor a set of hidden entries.
    if ('access' in got && got.access === 'denied') return {...reply, ...about, access:'denied', count:0, entries:[]};
    if ('access' in total || 'access' in got) throw new Refusal('instance_unavailable');
    const count = Number(counted((total.value as any)?.stats?.count) ?? NaN);
    if (!(count <= 0xffffffff)) throw new Refusal('instance_unavailable');
    let otherCase = 0;
    if (!Array.isArray(got.value) || got.value.length > limit) throw new Refusal('instance_unavailable');
    // Without the set and without a single entry this is no empty set. The service asks for an unknown set to learn exactly this.
    if (!count && !got.value.length && set && 'access' in set && set.access === 'denied') return {...reply, access:'denied', count:0, entries:[]};
    const alike = new Set(names?.map(name => name.toLowerCase()));
    const entries = (got.value as Row[]).flatMap((row):ReviewRow[] => {
      const {sys_id:id, name, update_set:of} = row ?? {}, state = row?.['update_set.state'];
      const wrong = names ? name !== undefined && !(typeof name === 'string' && alike.has(name.toLowerCase())) || of !== undefined && !isRecordId(of)
        || of === updateSetId || !!state && state !== 'in progress' : of !== undefined && of !== updateSetId;
      if (row === null || wrong || id !== undefined && !isRecordId(id)) throw new Refusal('instance_unavailable');
      // The instance ignores upper and lower case, so such an entry is no match and not a hidden one either.
      if (names && typeof name === 'string' && !names.includes(name)) { otherCase++; return []; }
      // What the row does not show cannot be checked. The service sees from the count that something is missing.
      if (!isRecordId(id) || !isRecordId(of) || names && (name === undefined || !state)) return [];
      return [{...reviewRow(id, row), ...(names && {updateSet:reviewSet(of, row, 'update_set.')})}];
    });
    return {...reply, ...about, access:'present', count, ...(otherCase && {otherCase}), entries};
  });
}

// A push refuses a set with this name, whatever its flag says.
export const namedDefault = (name:string) => name.trim().toLowerCase() === 'default';

const stamp =/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
const counted = (v:unknown) => typeof v === 'string' && /^[0-9]{1,10}$/.test(v) ? v : undefined;

// update sends one PATCH and never repeats it. A failure before that request is a refusal.
// A failure afterwards is unknown to the service, because the instance may already have saved.
// The marker answers another question: can this request still arrive later? After an answer it cannot.
export async function update(p:ProviderUpdateParams, connected = ()=>true): Promise<ProviderUpdateResult> {
  const begun = {sent:false};
  // Storing the marker takes time in which the user can choose another set. So it comes before the checks, not between them
  // and the request. If the worker is stopped during the checks, the marker stays and only makes the next write wait.
  // The marker counts from the time before it is stored, and so does the deadline: a request must not outlive its marker.
  const end = Date.now() + readTime;
  await mark(p.origin, {phase:'push'});
  try {
    return await inTab(p.origin, end - Date.now(), async fetch => {
      const user = await signedIn(fetch);
      const got = await updateSet(fetch, p.updateSetId), set = got?.set;
      // The same rules as in the service, applied again right before the request.
      if (!set || set.isDefault !== false || namedDefault(set.name) || set.state !== 'in progress' || got.application !== p.scopeId) throw new Refusal('update_rejected');
      // Parent URLs can return a child, e.g. a header under sp_widget. The write
      // allowlist and the update-set entry both depend on the exact table.
      const checkClass = ['sp_widget','sys_ui_action','sys_script_client','catalog_script_client'].includes(p.table);
      const target = await record(fetch, p.table, p.recordId, 'sys_id,sys_mod_count,sys_scope' + (checkClass ? ',sys_class_name' : ''));
      if (checkClass && 'row' in target && target.row.sys_class_name !== p.table) throw new Refusal('unsupported_field');
      // The user can change between the checks, and an administrator may read the preference of the old one. So ask again who it is.
      const [current,after] = await Promise.all([currentSet(fetch, user), signedIn(fetch)]);
      if (user.id !== p.userId || after.id !== user.id || !('row' in target) || target.row.sys_mod_count !== p.revision || target.row.sys_scope !== p.scopeId || current !== p.updateSetId) throw new Refusal('update_rejected');
      const body = JSON.stringify({[p.field]:p.text});
      // Disconnect can come at any time. Nothing may wait between this check and the request.
      if (!connected()) throw new Unsent();
      begun.sent = true;
      let reply;
      try { reply = await fetch(`/api/now/table/${p.table}/${p.recordId}`, body); }
      catch (e) {
        if (isDefinite(e)) await unmark(p.origin);
        throw e;
      }
      if (isDefinite(reply)) await unmark(p.origin);
      let answer:any;
      try { answer = JSON.parse(reply.body); } catch { throw new Refusal('instance_unavailable'); }
      const row = answer?.result;
      const revision = counted(row?.sys_mod_count);
      const updatedOn = typeof row?.sys_updated_on === 'string' ? row.sys_updated_on : '';
      const updatedBy = typeof row?.sys_updated_by === 'string' ? row.sys_updated_by : '';
      if (reply.status !== 200 || row?.sys_id !== p.recordId || !revision || !stamp.test(updatedOn) || !isLabel(updatedBy)) throw new Refusal('instance_unavailable');
      return {origin:p.origin, table:p.table, recordId:p.recordId, revision, updatedOn, updatedBy};
    }, begun);
  } finally {
    // Nothing was sent, so nothing can arrive later.
    if (!begun.sent) await unmark(p.origin);
  }
}

// capture lists the update-set entries for this record. It does not decide whether one of them is ours.
export async function capture(p:ProviderCaptureParams): Promise<ProviderCaptureResult> {
  return inTab(p.origin, readTime, async fetch => {
    const got = await result(fetch, table('sys_update_xml', 'sys_id,update_set,sys_mod_count,sys_updated_on,sys_updated_by', `update_set=${p.updateSetId}^name=${p.table}_${p.recordId}`, 20));
    // An empty list means the instance answered and there are no entries. A refusal is not that answer.
    if ('access' in got || !Array.isArray(got.value)) throw new Refusal('instance_unavailable');
    const rows = got.value as Row[];
    if (rows.length === 20) throw new Refusal('instance_unavailable');
    const entries = rows.map(row => {
      const id = typeof row.sys_id === 'string' ? row.sys_id : '';
      const updatedOn = typeof row.sys_updated_on === 'string' ? row.sys_updated_on : '';
      const updatedBy = typeof row.sys_updated_by === 'string' ? row.sys_updated_by : '';
      const revision = counted(row.sys_mod_count);
      if (row.update_set !== p.updateSetId || !isRecordId(id) || !revision || !stamp.test(updatedOn) || !isLabel(updatedBy)) throw new Refusal('instance_unavailable');
      return {id, updateSetId:p.updateSetId, revision, updatedOn, updatedBy};
    });
    return {origin:p.origin, table:p.table, recordId:p.recordId, entries};
  });
}
