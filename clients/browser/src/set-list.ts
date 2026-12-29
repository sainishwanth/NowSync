// The picker and saved rows belong to a refresh, not to any one search result.
import {outcomeOf} from './contract.js';
import {action,el,make} from './popup-dom.js';
import {inPage,namedDefault} from './provider.js';
import {loadSavedSets} from './set-history.js';
import {currentPicker,listUpdateSets,PickerError,savedRows,type PairIds,type PickerCurrent,type SavedSet,type SavedSets,type SwitchTarget,type UpdateSetItem} from './updatesets.js';

export const deniedText = 'Access denied. ServiceNow only lets administrators use the update set picker by default.';
export const tableDenied = 'No access to the update set table. Check Table API permissions.';
export const scopeDenied = 'ServiceNow does not let you enter this scope.';
export const currentHidden = 'The current set cannot be shown: its name or scope is empty or has hidden characters.';

type Page = Awaited<ReturnType<typeof listUpdateSets>>;
// What the worker read about the session. It needs no access to the picker.
export type Known = {pair:PickerCurrent; isDefault?:boolean};
export function setList(tabId:number,origin:string,live:()=>boolean,readScopes:Promise<Set<string>|undefined>,
  choose:(target:SwitchTarget)=>unknown,advice:Record<string,string>) {
  const filter = el('set-filter') as HTMLInputElement;
  const note = el('set-note'), quick = el('set-quick'), list = el('set-list'), direct = el('set-recent');
  const warning = el('set-warning'), title = el('set-current');
  const choices = new Set<HTMLButtonElement>();
  let current:PickerCurrent|undefined;
  let saved:SavedSets = {pinned:[],recent:[]};
  let byId = new Map<string,UpdateSetItem>();
  let missing:string[] = [];
  const pins = new Map<string,HTMLButtonElement>();
  let scopes:Set<string>|undefined;
  // held: an earlier write can still arrive, so no row may switch.
  let page:Page|undefined, switching = false, held = false;
  // searchable: the base list could be read, so typing makes sense even if the last search failed.
  let searchable = false;
  let turn = 0, timer:ReturnType<typeof setTimeout>|undefined;
  const active = (id:number)=>live() && id === turn;

  function warn(text:string) {
    // The same text again would be read out again.
    if (warning.textContent !== text) warning.textContent = text;
    warning.hidden = !text;
  }
  // A new pair, or one that cannot be shown, has no warning until its Default flag has been read. The same pair keeps its warning.
  function header(selected?:PickerCurrent) {
    if (!selected || current?.setId !== selected.setId || current.scopeId !== selected.scopeId) warn('');
    current = selected;
    title.replaceChildren(...selected ? [make('b','',selected.setName),make('span','sr',' · '),make('span','cap',selected.scopeName)] : []);
  }
  // showFlag tells what was read about the current pair, or about one that cannot be shown. Without a flag the status is unknown.
  function showFlag(isDefault?:boolean, hidden?:PairIds) {
    if (!current && !hidden) return;
    warn(isDefault || current && namedDefault(current.setName) ? 'Default: changes here are hard to move, and NowSync will not push.'
      : isDefault === false ? '' : 'Default status unknown.');
  }
  function empty() {
    choices.clear();
    page = undefined;
    pins.clear();
    quick.replaceChildren();
    list.replaceChildren();
    direct.replaceChildren();
  }
  function clear() {
    ++turn;
    clearTimeout(timer);
    empty();
    byId.clear();
    header();
    title.classList.toggle('loading',false);
    note.classList.toggle('count',false);
    note.textContent = '';
    searchable = false;
    filter.disabled = true;
  }
  function failure(e:unknown) {
    empty();
    note.classList.toggle('count',false);
    const outcome = outcomeOf(e);
    note.textContent = e instanceof PickerError ? e.source === 'table' ? tableDenied : deniedText
      : outcome === 'invalid_params' ? 'Type 1 to 80 characters. Not allowed: ^, control or hidden characters, line breaks, and javascript: at the start.'
      : advice[outcome] ?? 'Could not read update sets.';
  }
  function pinButton(entry:SavedSet,text:string,name:string) {
    const id = entry.sys_id;
    const pin = action(text,async()=>{
      const focus = document.activeElement === pin;
      const request = turn;
      pin.disabled = true;
      const result = await chrome.runtime.sendMessage({do:'pin-set',origin,item:entry}).catch(()=>undefined);
      if (!active(request)) return;
      if (!result?.pinned) {
        pin.disabled = false;
        note.classList.toggle('count',false);
        note.textContent = 'Could not save this pin.';
        return;
      }
      saved = result;
      render();
      if (focus && document.activeElement === document.body) (pins.get(id) ?? filter).focus();
    },`${name} ${entry.name}, ${entry.scope}`);
    pin.disabled = switching;
    pins.set(id,pin);
    return pin;
  }
  function row(item:UpdateSetItem) {
    const {id,name,scopeId,scopeName} = item;
    const pinned = saved.pinned.some(p=>p.sys_id === id);
    const pin = pinButton({sys_id:id,name,scope:scopeName},pinned ? '★' : '☆',pinned ? 'Unpin' : 'Pin');
    pin.className = pinned ? 'pin pinned' : 'pin';
    const selected = current?.setId === id && current.scopeId === scopeId;
    const same = current?.scopeId === scopeId;
    const text = selected ? 'Current' : same ? 'Switch' : `Switch to ${scopeName} and this set`;
    const button = action(text,()=>choose({id,name,scopeId,scopeName}),`${text}: ${name}, ${scopeName}`);
    choices.add(button);
    button.disabled = switching || held || !current || selected;
    const allowed = same || scopes?.has(scopeId);
    const meta = [scopeName,item.isDefault && 'Default',item.parentName && 'Parent: '+item.parentName,item.updatedOn].filter(Boolean).join(' · ');
    return make('li','',make('b','',name),pin,make('span','set-meta',meta),
      allowed ? button : make('span','set-denied',scopes ? scopeDenied : 'Could not check access to this scope.'));
  }
  const lostRow = (entry:SavedSet)=>make('li','',make('b','',entry.name),
    make('span','set-meta',entry.scope+' · Not found. It may be deleted or hidden from you.'),pinButton(entry,'Unpin','Unpin'));
  // On a page without a record, the last sets can be switched without opening the list.
  function shortcut({id,name,scopeId,scopeName,isDefault}:UpdateSetItem) {
    const caption = scopeName+(isDefault ? ' · Default' : '');
    const text = current?.scopeId === scopeId ? 'Switch to this set' : `Switch to ${scopeName} and this set`;
    const button = action('',()=>choose({id,name,scopeId,scopeName}),`${text}: ${name}, ${caption}`);
    button.className = 'row';
    button.append(make('span','grow',make('b','',name),make('span','do',text),make('span','cap',caption)));
    choices.add(button);
    button.disabled = switching || held || !current;
    return make('li','',button);
  }
  function render() {
    if (!page) return;
    choices.clear();
    direct.replaceChildren(...saved.recent.map(entry=>byId.get(entry.sys_id))
      .filter(item=>item !== undefined && item.id !== current?.setId && (item.scopeId === current?.scopeId || scopes?.has(item.scopeId) === true))
      .slice(0,2).map(item=>shortcut(item!)));
    const text = filter.value.trim(), {sets,more,skipped} = page;
    pins.clear();
    quick.replaceChildren();
    const shown = new Set<string>();
    if (!text) for (const group of ['pinned','recent'] as const) {
      const rows = [];
      for (const entry of saved[group]) {
        const id = entry.sys_id, item = byId.get(id);
        if (shown.has(id) || !item && !(group === 'pinned' && missing.includes(id))) continue;
        shown.add(id);
        rows.push(item ? row(item) : lostRow(entry));
      }
      if (rows.length) quick.append(make('small','',group === 'pinned' ? 'Pinned' : 'Recent'),make('ul','',...rows));
    }
    list.replaceChildren(...sets.filter(item=>!shown.has(item.id)).map(row));
    const count = `${sets.length} in-progress ${sets.length === 1 ? 'set' : 'sets'}.`;
    note.classList.toggle('count',true);
    note.textContent = (!more ? count : text ? 'First 200 results. Type more to narrow them down.' : 'First 200 results. Type to search the instance for more.')
      + (skipped ? ` Left out ${skipped} unreadable ${skipped === 1 ? 'row' : 'rows'}.` : '');
  }

  // search returns false if the sign-in is lost. After any other failure, also a refusal, another text can still work.
  async function search(id:number):Promise<boolean> {
    if (!active(id)) return false;
    const text = filter.value.trim();
    // An empty box is a fresh unfiltered read, including off-page pins.
    if (!text) { await load(current,{typing:true}); return true; }
    try {
      const result = await inPage(tabId,origin,fetch=>listUpdateSets(fetch,current?.scopeId,text));
      if (!active(id)) return false;
      page = result;
      render();
      return true;
    } catch (e) {
      if (active(id)) failure(e);
      return outcomeOf(e) !== 'not_signed_in';
    }
  }
  // The rows on screen can never prove that they are all, so typing always asks the instance.
  filter.oninput = ()=>{
    if (!live() || filter.disabled) return;
    const id = ++turn;
    clearTimeout(timer);
    el('set-results').scrollTop = 0;
    empty();
    note.textContent = 'Searching the instance…';
    timer = setTimeout(()=>void search(id),250);
  };

  // load returns the current pair, but only one that the picker itself gave.
  // typing: the user has just emptied the search box, so it stays usable.
  // known: shown if the picker does not answer. Use it only while it is fresh.
  async function load(verified?:PickerCurrent,{typing = false,known}:{typing?:boolean; known?:Known} = {}) {
    clearTimeout(timer);
    const id = ++turn;
    searchable = typing;
    filter.disabled = switching || !typing;
    note.classList.toggle('count',false);
    title.classList.toggle('loading',true);
    note.textContent = 'Loading update sets…';
    let readCurrent = false, hidden:PairIds|undefined;
    try {
      const selected = verified ?? await inPage(tabId,origin,currentPicker).catch(e=>{
        if (!(e instanceof PickerError) || !e.hidden) throw e;
        hidden = e.hidden;
        return undefined;
      });
      readCurrent = true;
      if (!active(id)) return;
      header(selected);
      if (!selected) title.textContent = currentHidden;
      const history = await loadSavedSets(origin);
      const {full,extra} = await inPage(tabId,origin,async fetch=>{
        const full = await listUpdateSets(fetch,selected?.scopeId);
        const extra = await savedRows(fetch,history,full.sets,selected ?? hidden);
        return {full,extra};
      });
      scopes = await readScopes;
      if (!active(id)) return;
      if (extra.closed.length) await chrome.runtime.sendMessage({do:'prune-sets',origin,closed:extra.closed});
      if (!active(id)) return;
      const latest = await loadSavedSets(origin);
      if (!active(id)) return;
      saved = latest;
      showFlag(extra.flag,hidden);
      byId = new Map(extra.sets.map(s=>[s.id,s]));
      missing = extra.missing;
      page = full;
      searchable = true;
      if (!filter.value.trim()) render();
      else if (!await search(id) && active(id)) searchable = false;
      return selected;
    } catch (e) {
      if (!active(id)) return;
      if (!readCurrent) header(known?.pair);
      showFlag(readCurrent ? undefined : known?.isDefault,hidden);
      byId.clear();
      failure(e);
      return readCurrent ? current : undefined;
    } finally {
      if (active(id)) {
        title.classList.toggle('loading',false);
        filter.disabled = switching || !searchable;
      }
    }
  }
  clear();
  filter.value = '';
  return {load,header,showFlag,clear,held:()=>held,hold() {
    held = true;
    for (const button of choices) button.disabled = true;
  },busy(value:boolean) {
    switching = value;
    if (value) {
      clear();
      title.classList.toggle('loading',true);
    }
    else { title.classList.toggle('loading',false); filter.disabled = !searchable; render(); }
  }};
}
