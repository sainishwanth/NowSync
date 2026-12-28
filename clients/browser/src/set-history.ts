import {isLabel,isRecordId} from './contract.js';
import {forgetUnverified} from './marker.js';
import {pruneSaved,recordRecent,togglePin,type PickerCurrent,type SavedSet,type SavedSets,type SwitchResult} from './updatesets.js';

// Local history uses display names. Undo needs the scope ID instead, even if a scope is renamed.
export type Pair = SavedSet & {scopeName:string};
export type Undo = {current:Pair; previous:Pair; ok:boolean};
const key = (origin:string)=>'undo:'+origin;
export async function lastSwitch(origin:string):Promise<Undo|undefined> {
  return (await chrome.storage.session.get(key(origin)))[key(origin)] as Undo|undefined;
}
export const forgetUndo = (origin:string)=>chrome.storage.session.remove(key(origin));
export const pair = (p:PickerCurrent):Pair=>({sys_id:p.setId,name:p.setName,scope:p.scopeId,scopeName:p.scopeName});
export const matches = (entry:SavedSet,p:PickerCurrent)=>entry.sys_id === p.setId && entry.scope === p.scopeId;

function valid(s:SavedSet) {
  return isRecordId(s?.sys_id) && isLabel(s.name) && isLabel(s.scope);
}
function saved(entry?:SavedSets):SavedSets {
  return {pinned:Array.isArray(entry?.pinned) ? entry.pinned.filter(valid) : [],
    recent:Array.isArray(entry?.recent) ? entry.recent.filter(valid).slice(0,5) : []};
}
async function allSets() {
  return (await chrome.storage.local.get('updateSets')).updateSets as Record<string,SavedSets>|undefined ?? {};
}
export async function loadSavedSets(origin:string) {
  return saved((await allSets())[origin]);
}

// Only the worker edits this shared object. Serialize local changes across origins,
// not network requests. A popup closing cannot cancel an accepted change.
export function history(origins:Set<string>) {
  let pending = Promise.resolve();
  function edit(origin:string,change?:(entry:SavedSets)=>SavedSets,same = ()=>true) {
    const work = pending.then(async()=>{
      const all = await allSets();
      if (!change) {
        await forgetUndo(origin);
        await forgetUnverified(origin);
        if (!(origin in all)) return;
        delete all[origin];
      } else {
        if (!origins.has(origin) || !same()) return;
        all[origin] = change(saved(all[origin]));
      }
      await chrome.storage.local.set({updateSets:all});
      return all[origin];
    });
    pending = work.then(()=>{},()=>{});
    return work;
  }
  return {
    forget:(origin:string)=>edit(origin),
    pin:(origin:string,item:SavedSet)=>edit(origin,s=>valid(item) ? togglePin(s,item) : s),
    prune:(origin:string,closed:string[])=>edit(origin,s=>{
      const keep = [...s.pinned,...s.recent].map(item=>item.sys_id).filter(id=>!closed.includes(id));
      return pruneSaved(s,new Set(keep));
    }),
    // same becomes false when this result is out of date, for example after Disconnect. Then nothing is kept.
    async remember(origin:string,{current,previous,ok,problem}:SwitchResult,same:()=>boolean) {
      if (!same()) return;
      if (problem === 'pending' || problem === 'unknown') return forgetUndo(origin);
      if (!current || !previous || matches(pair(previous),current)) return;
      await chrome.storage.session.set({[key(origin)]:{current:pair(current),previous:pair(previous),ok}});
      if (!same()) return forgetUndo(origin);
      if (ok) await edit(origin,s=>recordRecent(s,{...pair(current),scope:current.scopeName}),same);
    }
  };
}
