// Reads and switches ServiceNow update sets and application scopes via concoursepicker.
// No DOM here. README.md lists every request.
import {Refusal,isLabel,isRecordId,outcomeOf} from './contract.js';
import {inTab,result,table as path,type Fetch,type Row} from './provider.js';

export type PickerCurrent = {
  scopeId:string; scopeName:string; scope?:string;
  setId:string; setName:string;
};
export type UpdateSetItem = {
  id:string; name:string; scopeId:string; scopeName:string; scope?:string;
  isDefault:boolean; parentId?:string; parentName?:string; updatedOn?:string;
};
export type SwitchTarget = {id:string; name:string; scopeId:string; scopeName:string};
export type SwitchResult = {
  ok:boolean;
  reason?:'missing'|'not_in_progress'|'scope_mismatch';
  problem?:string;
  scopeChanged?:boolean;
  current?:PickerCurrent;
  previous?:PickerCurrent;
};
export type SavedSet = {sys_id:string; name:string; scope:string};
export type SavedSets = {pinned:SavedSet[]; recent:SavedSet[]};

export class PickerError extends Error {
  constructor(readonly outcome:'access_denied') { super(outcome); }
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
  if (!isRecordId(set.sysId) || !isLabel(set.name) || !isScopeId(app.sysId) || !isLabel(app.name)) throw new Refusal('invalid_reply');
  const scope = app.scopeName !== undefined ? (isLabel(app.scopeName) ? app.scopeName : undefined) : undefined;
  if (app.scopeName !== undefined && scope === undefined) throw new Refusal('invalid_reply');
  return {scopeId:app.sysId, scopeName:app.name, ...(scope && {scope}), setId:set.sysId, setName:set.name};
}

function parseSetRow(row:Row|null): UpdateSetItem {
  if (!row || typeof row !== 'object') throw new Refusal('invalid_reply');
  const id = row.sys_id, name = row.name, state = row.state, app = row.application;
  if (!isRecordId(id) || !isLabel(name) || state !== 'in progress' || !isScopeId(app)) throw new Refusal('invalid_reply');
  const rawScopeName = row['application.name'], rawScope = row['application.scope'];
  const scopeName = isLabel(rawScopeName) ? rawScopeName : app === 'global' ? 'Global' : app;
  const scope = isLabel(rawScope) ? rawScope : app === 'global' ? 'global' : undefined;
  const isDefault = row.is_default === 'true';
  const parentId = isRecordId(row.parent) ? row.parent : undefined;
  const parentName = isLabel(row['parent.name']) ? row['parent.name'] : undefined;
  const updatedOn = typeof row.sys_updated_on === 'string' && row.sys_updated_on ? row.sys_updated_on : undefined;
  return {id, name, scopeId:app, scopeName, ...(scope && {scope}), isDefault,
    ...(parentId && {parentId}), ...(parentName && {parentName}), ...(updatedOn && {updatedOn})};
}

export async function listUpdateSets(fetch:Fetch, currentScopeId?:string, search?:string): Promise<{sets:UpdateSetItem[]; more:boolean}> {
  let query = 'state=in progress';
  if (search !== undefined && search.trim() !== '') {
    const text = search.trim();
    if (!/^[\p{L}\p{M}\p{Nd} _.-]{1,80}$/u.test(text)) throw new Refusal('invalid_params');
    query += `^nameLIKE${text}^ORapplication.nameLIKE${text}^ORapplication.scopeLIKE${text}`;
  }
  query += '^ORDERBYname';
  const got = await result(fetch, path('sys_update_set', setFields, query, listLimit + 1));
  if ('access' in got) {
    if (got.access === 'denied') throw new PickerError('access_denied');
    throw new Refusal('invalid_reply');
  }
  if (!Array.isArray(got.value)) throw new Refusal('invalid_reply');
  const more = got.value.length > listLimit;
  const items = (got.value as (Row|null)[]).slice(0, listLimit).map(parseSetRow);
  // Group current scope first, then other scopes alphabetically, then set name.
  items.sort((a,b) => {
    const aCur = a.scopeId === currentScopeId ? 0 : 1, bCur = b.scopeId === currentScopeId ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    if (a.scopeName !== b.scopeName) return a.scopeName < b.scopeName ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return {sets:items, more};
}

// Isolated in one function because PUT /api/now/ui/concoursepicker/application was not checked live.
// Callers must never trust its answer; always verify with currentPicker() afterwards.
async function putApplication(fetch:Fetch, appId:string): Promise<void> {
  const reply = await fetch('/api/now/ui/concoursepicker/application', JSON.stringify({app_id:appId}), 'PUT');
  if (reply.status === 401) throw new Refusal('not_signed_in');
  if (reply.status === 403) throw new PickerError('access_denied');
  if (reply.status !== 200 || !/application\/json/i.test(reply.type)) throw new Refusal('instance_unavailable');
  let parsed:any;
  try { parsed = JSON.parse(reply.body); } catch { throw new Refusal('invalid_reply'); }
  if (parsed?.error || parsed?.status === 'failure') throw new Refusal('instance_unavailable');
}

async function putUpdateSet(fetch:Fetch, name:string, scopeName:string, sysId:string): Promise<void> {
  const reply = await fetch('/api/now/ui/concoursepicker/updateset', JSON.stringify({name:`${name} [${scopeName}]`, sysId}), 'PUT');
  if (reply.status === 401) throw new Refusal('not_signed_in');
  if (reply.status === 403) throw new PickerError('access_denied');
  if (reply.status !== 200 || !/application\/json/i.test(reply.type)) throw new Refusal('instance_unavailable');
  let parsed:any;
  try { parsed = JSON.parse(reply.body); } catch { throw new Refusal('invalid_reply'); }
  if (parsed?.result?.success !== true) throw new Refusal('invalid_reply');
}

// switchUpdateSet re-reads the target, sends each PUT at most once, and verifies by reading currentPicker.
export async function switchUpdateSet(origin:string, target:SwitchTarget): Promise<SwitchResult> {
  if (!isRecordId(target.id) || !isLabel(target.name) || !isScopeId(target.scopeId) || !isLabel(target.scopeName)) {
    return {ok:false, problem:'invalid_params'};
  }
  const begun = {sent:false};
  let previous:PickerCurrent|undefined;
  let writeProblem:string|undefined;

  try {
    await inTab(origin, switchTime, async fetch => {
      // Read current scope & set before switching so we know previous state and whether scope needs to change.
      previous = await currentPicker(fetch);

      // Re-read the target set before switching: must still exist, be in progress, and belong to the shown scope.
      const got = await result(fetch, path(`sys_update_set/${target.id}`, setFields));
      if ('access' in got) {
        if (got.access === 'denied') throw new PickerError('access_denied');
        throw {reason:'missing'};
      }
      const row = got.value as Row|null|undefined;
      if (!row || typeof row !== 'object' || Array.isArray(row) || row.sys_id !== target.id) throw new Refusal('invalid_reply');
      if (row.state !== 'in progress') throw {reason:'not_in_progress'};
      if (row.application !== target.scopeId) throw {reason:'scope_mismatch'};
      const liveName = isLabel(row.name) ? row.name : target.name;
      const liveScopeName = isLabel(row['application.name']) ? row['application.name'] : target.scopeName;

      // Mark sent right before the first mutating PUT so inTab never retries a write in another tab.
      begun.sent = true;
      if (previous.scopeId !== target.scopeId) {
        await putApplication(fetch, target.scopeId);
      }
      await putUpdateSet(fetch, liveName, liveScopeName, target.id);
    }, begun);
  } catch (e:any) {
    if (e && typeof e === 'object' && 'reason' in e) {
      return {ok:false, reason:e.reason, previous};
    }
    writeProblem = e instanceof PickerError ? e.outcome : outcomeOf(e);
    // If nothing was sent yet, return the refusal directly without an extra read.
    if (!begun.sent) return {ok:false, problem:writeProblem, previous};
  }

  // Always verify what is actually current on the instance (never trust PUT status alone; also recovers from lost reply).
  let current:PickerCurrent|undefined;
  try {
    current = await inTab(origin, 5000, fetch => currentPicker(fetch));
  } catch (e) {
    const problem = writeProblem ?? (e instanceof PickerError ? e.outcome : outcomeOf(e));
    return {ok:false, problem, previous};
  }

  if (current.scopeId === target.scopeId && current.setId === target.id) {
    return {ok:true, current, previous};
  }
  const scopeChanged = Boolean(previous && current.scopeId === target.scopeId && current.scopeId !== previous.scopeId);
  return {ok:false, ...(writeProblem && {problem:writeProblem}), ...(scopeChanged && {scopeChanged}), current, previous};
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
