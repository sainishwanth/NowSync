// Reads and switches ServiceNow update sets and application scopes via concoursepicker.
// No DOM here. README.md lists every request.
import {Refusal,isLabel,isRecordId,outcomeOf} from './contract.js';
import {forgetUnverified,isDefinite,lastWrite,mark,pendingWrite,saveUnverified,unmark,type lastUnverified} from './marker.js';
import {inTab,result,table as path,type Fetch,type Row} from './provider.js';

export type PickerCurrent = {
  scopeId:string; scopeName:string; scope?:string;
  setId:string; setName:string;
};
export type PairIds = Pick<PickerCurrent,'setId'|'scopeId'>;
export type UpdateSetItem = {
  id:string; name:string; scopeId:string; scopeName:string; scope?:string;
  isDefault?:boolean; parentId?:string; parentName?:string; updatedOn?:string;
};
export type SwitchTarget = {id:string; name:string; scopeId:string; scopeName:string};
export type SwitchResult = {
  ok:boolean;
  reason?:'missing'|'not_in_progress'|'scope_mismatch'|'changed';
  problem?:string;
  historyFailed?:boolean;
  until?:number; // no push or switch starts before this time
  scopeChanged?:boolean;
  current?:PickerCurrent;
  previous?:PickerCurrent;
};
export type SavedSet = {sys_id:string; name:string; scope:string};
export type SavedSets = {pinned:SavedSet[]; recent:SavedSet[]};

export class PickerError extends Error {
  // hidden holds the IDs of a current set whose name cannot be shown.
  constructor(readonly outcome:'access_denied'|'scope_denied'|'current_unreadable'|'not_connected',readonly source:'table'|'picker'='picker',
    readonly hidden?:PairIds) { super(outcome); }
}

const setFields = 'sys_id,name,application,application.name,application.scope,is_default,state,parent,parent.name,sys_updated_on';
const listLimit = 200;
const switchTime = 18000;

function isScopeId(v:unknown): v is string {
  return v === 'global' || isRecordId(v);
}

export async function currentPicker(fetch:Fetch): Promise<PickerCurrent> {
  const got = await result(fetch, '/api/now/ui/concoursepicker/current');
  if ('access' in got) {
    if (got.access === 'denied') throw new PickerError('access_denied');
    throw new Refusal('invalid_reply');
  }
  const r = got.value as Record<string,unknown>|null|undefined;
  const set = r && typeof r === 'object' && !Array.isArray(r) ? r.currentUpdateSet as Record<string,unknown>|null|undefined : undefined;
  const app = r && typeof r === 'object' && !Array.isArray(r) ? r.currentApplication as Record<string,unknown>|null|undefined : undefined;
  if (!set || typeof set !== 'object' || !app || typeof app !== 'object') throw new Refusal('invalid_reply');
  if (!isRecordId(set.sysId) || typeof set.name !== 'string' || !isScopeId(app.sysId) || typeof app.name !== 'string' || typeof app.scopeName !== 'string') throw new Refusal('invalid_reply');
  const suffix = ` [${app.name}]`;
  const setName = set.name.endsWith(suffix) ? set.name.slice(0,-suffix.length) : set.name;
  // The shape is right, but a name cannot be shown. The list of sets is still usable.
  if (![setName,app.name,app.scopeName].every(isLabel)) {
    throw new PickerError('current_unreadable','picker',{setId:set.sysId,scopeId:app.sysId});
  }
  return {scopeId:app.sysId, scopeName:app.name, scope:app.scopeName, setId:set.sysId, setName};
}

export async function pickerScopes(fetch:Fetch):Promise<Set<string>> {
  const got = await result(fetch, '/api/now/ui/concoursepicker/application');
  const apps = 'value' in got ? got.value as Row|null : null;
  if (!Array.isArray(apps?.list)) throw new Refusal('invalid_reply');
  // One odd entry must not hide the others. A list without any scope ID is not usable.
  const ids = apps.list.map(app => app?.sysId).filter(isScopeId);
  if (!ids.length) throw new Refusal('invalid_reply');
  return new Set(ids);
}

const defaultFlag = (value:unknown)=>value === 'true' ? true : value === 'false' ? false : undefined;

function parseSetRow(row:Row|null): UpdateSetItem {
  if (!row || typeof row !== 'object') throw new Refusal('invalid_reply');
  const id = row.sys_id, name = row.name, state = row.state, app = row.application;
  if (!isRecordId(id) || !isLabel(name) || state !== 'in progress' || !isScopeId(app)) throw new Refusal('invalid_reply');
  const rawScopeName = row['application.name'], rawScope = row['application.scope'];
  const scopeName = isLabel(rawScopeName) ? rawScopeName : app === 'global' ? 'Global' : app;
  const scope = isLabel(rawScope) ? rawScope : app === 'global' ? 'global' : undefined;
  const isDefault = defaultFlag(row.is_default);
  const parentId = isRecordId(row.parent) ? row.parent : undefined;
  const parentName = isLabel(row['parent.name']) ? row['parent.name'] : undefined;
  const updatedOn = isLabel(row.sys_updated_on) ? row.sys_updated_on : undefined;
  return {id, name, scopeId:app, scopeName, ...(scope && {scope}), isDefault,
    ...(parentId && {parentId}), ...(parentName && {parentName}), ...(updatedOn && {updatedOn})};
}

async function setRows(fetch:Fetch, query:string, limit:number):Promise<Row[]> {
  const got = await result(fetch, path('sys_update_set', setFields, query, limit));
  if ('access' in got && got.access === 'denied') throw new PickerError('access_denied','table');
  if (!('value' in got) || !Array.isArray(got.value)) throw new Refusal('invalid_reply');
  return got.value;
}

function readable(rows:Row[]) {
  const sets:UpdateSetItem[] = [];
  for (const row of rows) {
    try { sets.push(parseSetRow(row)); }
    catch (e) { if (!(e instanceof Refusal)) throw e; }
  }
  return sets;
}

// Absence from a result is not evidence of closure: an ACL can hide a row. So a missing set is only reported.
export async function savedRows(fetch:Fetch, saved:SavedSets, listed:UpdateSetItem[], current?:PairIds) {
  const ids = new Set([...saved.pinned,...saved.recent].map(s=>s.sys_id).filter(isRecordId));
  if (current) ids.add(current.setId);
  for (const item of listed) ids.delete(item.id);
  const extra = ids.size ? await setRows(fetch,'sys_idIN'+[...ids].join(','),ids.size) : [];
  const rows = extra.filter(row=>isRecordId(row?.sys_id) && ids.has(row.sys_id));
  // A row without its ID could be any of them.
  const missing = rows.length === extra.length ? [...ids].filter(id=>!rows.some(row=>row.sys_id === id)) : [];
  const closed = rows.filter(row=>isLabel(row.state) && row.state.trim() && row.state !== 'in progress').map(row=>String(row.sys_id));
  const sets = [...listed,...readable(rows)];
  const own = rows.find(row=>row.sys_id === current?.setId && row.application === current?.scopeId);
  const flag = own ? defaultFlag(own.is_default)
    : listed.find(item=>item.id === current?.setId && item.scopeId === current.scopeId)?.isDefault;
  return {sets,closed,missing,flag};
}

export async function listUpdateSets(fetch:Fetch, currentScopeId?:string, search?:string) {
  if (currentScopeId !== undefined && !isScopeId(currentScopeId)) throw new Refusal('invalid_params');
  let query = 'state=in progress';
  if (search !== undefined && search.trim() !== '') {
    const text = search.trim();
    // ^ would add a condition of its own, and the instance runs a value that starts with javascript:.
    if (!/^[^\p{C}\p{Zl}\p{Zp}^]{1,80}$/u.test(text) || /^javascript\s*:/i.test(text)) throw new Refusal('invalid_params');
    query += `^nameLIKE${text}^ORapplication.nameLIKE${text}^ORapplication.scopeLIKE${text}`;
  }
  // Reserve the page for this scope first. One extra row tells us when to search remotely.
  const page = (scope:string,limit:number)=>setRows(fetch,query+scope+'^ORDERBYname',limit);
  const rows = await page(currentScopeId ? '^application='+currentScopeId : '',listLimit+1);
  if (currentScopeId && rows.length <= listLimit) {
    rows.push(...await page('^application!='+currentScopeId,listLimit+1-rows.length));
  }
  const more = rows.length > listLimit;
  const visible = rows.slice(0,listLimit);
  const items = readable(visible);
  // Group current scope first, then other scopes alphabetically, then set name.
  items.sort((a,b) => {
    const aCur = a.scopeId === currentScopeId ? 0 : 1, bCur = b.scopeId === currentScopeId ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    if (a.scopeName !== b.scopeName) return a.scopeName < b.scopeName ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return {sets:items, more, skipped:visible.length-items.length};
}

// After an interruption this only reads. A marker is a warning, never an instruction to finish the switch.
// Once the wait is over, a pair in the target scope that differs from the one before is reported, so that the user can go back.
// Nobody can know whether the late switch or the user chose it. ok only says that it is the exact target.
// find is lastWrite, and then the caller holds the lock, or lastUnverified. The caller removes the unverified record.
// 'unread' means that there is something to check, but this read could not tell.
export async function recoverSwitch(origin:string, find:typeof lastWrite|typeof lastUnverified):Promise<SwitchResult|undefined> {
  const before = await find(origin);
  if (!before) return;
  let current:PickerCurrent;
  try { current = await inTab(origin,5000,currentPicker); }
  catch { return before.until ? {ok:false,problem:'unknown',until:before.until} : {ok:false,problem:'unread'}; }
  // The read takes time. By now the record can be too old, removed or replaced.
  const last = await find(origin);
  if (last?.marker.time !== before.marker.time) return {ok:false,problem:'unread'};
  const {marker,until} = last;
  const sw = 'target' in marker ? marker : undefined;
  const inScope = Boolean(sw && current.scopeId === sw.scopeId);
  const ok = inScope && current.setId === sw?.target;
  // Another set proves nothing yet: the write can still arrive.
  if (until && !ok) return {ok,problem:'pending',current,until};
  if (find === lastWrite) await unmark(origin);
  if (!inScope || !sw?.previous) return;
  const {previous} = sw;
  if (current.scopeId !== previous.scopeId || current.setId !== previous.setId) return {ok,current,previous};
}

async function putPicker(fetch:Fetch, phase:'application'|'updateset', body:{app_id:string}|{name:string;sysId:string}) {
  const reply = await fetch('/api/now/ui/concoursepicker/'+phase, JSON.stringify(body), 'PUT');
  if (reply.status === 401) throw new Refusal('not_signed_in');
  if (reply.status === 403) throw new PickerError(phase === 'application' ? 'scope_denied' : 'access_denied');
  // A proxy can give up while the instance still works on the request.
  if (!isDefinite(reply)) throw new Refusal('instance_unavailable');
  if (reply.status !== 200 || !/^application\/json(?:;|$)/i.test(reply.type)) throw new Refusal('invalid_reply');
  let parsed:any;
  try { parsed = JSON.parse(reply.body); } catch { throw new Refusal('invalid_reply'); }
  if (parsed?.error || parsed?.status === 'failure') throw new Refusal('invalid_reply');
  if ('app_id' in body ? parsed?.result?.app_id !== body.app_id : parsed?.result?.success !== true) throw new Refusal('invalid_reply');
}

// switchUpdateSet re-reads the target, sends each PUT at most once, and verifies by reading currentPicker.
export async function switchUpdateSet(origin:string, target:SwitchTarget, allowScopeChange?:boolean, expected?:SavedSet, connected = ()=>true): Promise<SwitchResult> {
  if (!isRecordId(target.id) || !isLabel(target.name) || !isScopeId(target.scopeId) || !isLabel(target.scopeName)) {
    return {ok:false, problem:'invalid_params'};
  }
  const begun = {sent:false};
  let late = false; // a PUT has no definite answer and can still arrive
  let previous:PickerCurrent|undefined;
  let writeProblem:string|undefined;

  try {
    await inTab(origin, switchTime, async fetch => {
      // Read current scope & set before switching so we know previous state and whether scope needs to change.
      previous = await currentPicker(fetch);
      if (expected && (expected.scope !== previous.scopeId || expected.sys_id !== previous.setId)) {
        throw {reason:'changed'};
      }

      // Re-read the target set before switching: must still exist, be in progress, and belong to the shown scope.
      const got = await result(fetch, path(`sys_update_set/${target.id}`, setFields));
      if ('access' in got) {
        if (got.access === 'denied') throw new PickerError('access_denied','table');
        throw {reason:'missing'};
      }
      const row = got.value as Row|null|undefined;
      if (!row || typeof row !== 'object' || Array.isArray(row) || row.sys_id !== target.id) throw new Refusal('invalid_reply');
      if (row.state !== 'in progress') throw {reason:'not_in_progress'};
      if (row.application !== target.scopeId) throw {reason:'scope_mismatch'};
      if (!isLabel(row.name)) throw new Refusal('invalid_reply');
      // Every PUT goes through here: first the marker, then the request, once.
      const write = async (phase:'application'|'updateset', body:{app_id:string}|{name:string;sysId:string}) => {
        await forgetUnverified(origin);
        await mark(origin,{phase,target:target.id,scopeId:target.scopeId,previous:previous!});
        // Disconnect can come at any time. Nothing may wait between this check and the request.
        if (!connected()) {
          await unmark(origin);
          throw new PickerError('not_connected');
        }
        begun.sent = true;
        try { await putPicker(fetch,phase,body); }
        catch (e) {
          late = !isDefinite(e);
          throw e;
        } finally { if (!late) await unmark(origin); }
      };
      // Handle errors here, before inTab turns any post-dispatch error into instance_unavailable.
      try {
        let selected = previous;
        if (previous.scopeId !== target.scopeId) {
          const offered = allowScopeChange ?? (await pickerScopes(fetch)).has(target.scopeId);
          if (!offered) throw new PickerError('scope_denied');
          await write('application',{app_id:target.scopeId});
          selected = await currentPicker(fetch);
          if (selected.scopeId !== target.scopeId) return;
        }
        if (selected.setId === target.id) return;
        await write('updateset',{name:`${row.name} [${selected.scopeName}]`,sysId:target.id});
      } catch (e) {
        if (!begun.sent) throw e;
        writeProblem = e instanceof PickerError ? e.outcome : outcomeOf(e);
      }
    }, begun);
  } catch (e:any) {
    if (e && typeof e === 'object' && 'reason' in e) {
      return {ok:false, reason:e.reason, previous};
    }
    writeProblem = e instanceof PickerError ? e.outcome : outcomeOf(e);
    if (e instanceof PickerError && e.source === 'table') writeProblem = 'table_denied';
    // If nothing was sent yet, return the refusal directly without an extra read.
    if (!begun.sent) return {ok:false, problem:writeProblem, previous};
  }

  const waitUntil = () => pendingWrite(origin).catch(()=>undefined);
  // Always verify what is actually current on the instance (never trust PUT status alone; also recovers from lost reply).
  let current:PickerCurrent|undefined;
  try {
    current = await inTab(origin, 5000, fetch => currentPicker(fetch));
  } catch (e) {
    if (begun.sent && !late && previous && connected()) {
      await saveUnverified(origin,{target:target.id,scopeId:target.scopeId,previous});
      if (!connected()) await forgetUnverified(origin);
    }
    return {ok:false, problem:begun.sent ? 'unknown' : outcomeOf(e), until:await waitUntil(), previous};
  }

  const scopeChanged = previous?.scopeId !== current.scopeId;
  if (current.scopeId === target.scopeId && current.setId === target.id) {
    if (late) await unmark(origin);
    return {ok:true, current, previous};
  }
  // An early read can still show the old set while a late request is on its way.
  if (late) return {ok:false, problem:'pending', until:await waitUntil(), scopeChanged, current, previous};
  return {ok:false, problem:writeProblem, scopeChanged, current, previous};
}

// Helpers for per-instance pinned & last 5 recent sets stored in chrome.storage.local (sys_id, name, scope only).
const clean = (s:{sys_id:string; name:string; scope:string}): SavedSet => ({sys_id:s.sys_id, name:s.name, scope:s.scope});

export function recordRecent(saved:SavedSets, item:{sys_id:string; name:string; scope:string}): SavedSets {
  const entry = clean(item);
  const recent = [entry, ...saved.recent.filter(r => r.sys_id !== entry.sys_id)].slice(0, 5);
  return {pinned:saved.pinned.map(clean), recent};
}

export function togglePin(saved:SavedSets, item:{sys_id:string; name:string; scope:string}): SavedSets {
  const entry = clean(item);
  const exists = saved.pinned.some(p => p.sys_id === entry.sys_id);
  const pinned = exists ? saved.pinned.filter(p => p.sys_id !== entry.sys_id) : [entry, ...saved.pinned.map(clean)];
  return {pinned, recent:saved.recent.map(clean)};
}

export function pruneSaved(saved:SavedSets, inProgressIds:Set<string>): SavedSets {
  return {
    pinned: saved.pinned.filter(p => inProgressIds.has(p.sys_id)).map(clean),
    recent: saved.recent.filter(r => inProgressIds.has(r.sys_id)).map(clean),
  };
}
