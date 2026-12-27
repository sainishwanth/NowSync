// The picker and saved rows belong to a refresh, not to any one search result.
import {outcomeOf} from './contract.js';
import {action,el,make} from './popup-dom.js';
import {inPage} from './provider.js';
import {loadSavedSets} from './set-history.js';
import {currentPicker,listUpdateSets,PickerError,savedRows,type PickerCurrent,type SavedSets,type SwitchTarget,type UpdateSetItem} from './updatesets.js';

export const deniedText = 'Access denied. ServiceNow only lets administrators use the update set picker by default.';
export const tableDenied = 'No access to the update set table. Check Table API permissions.';
export const scopeDenied = 'ServiceNow does not let you enter this scope.';

type Page = Awaited<ReturnType<typeof listUpdateSets>>;
export function setList(tabId:number,origin:string,live:()=>boolean,scopes:Set<string>|undefined,
  choose:(target:SwitchTarget)=>unknown,advice:Record<string,string>) {
  const filter = el('set-filter') as HTMLInputElement;
  const note = el('set-note'), quick = el('set-quick'), list = el('set-list');
  const warning = el('set-warning'), title = el('set-current');
  let current:PickerCurrent|undefined;
  let saved:SavedSets = {pinned:[],recent:[]};
  let byId = new Map<string,UpdateSetItem>();
  let page:Page|undefined, remote = false, switching = false;
  let turn = 0, timer:ReturnType<typeof setTimeout>|undefined;
  const active = (id:number)=>live() && id === turn;

  function header(selected?:PickerCurrent,flag?:boolean) {
    current = selected;
    title.textContent = selected ? `${selected.setName} · ${selected.scopeName}` : '';
    warning.hidden = !selected || flag === false;
    warning.textContent = warning.hidden ? '' : flag === true
      ? 'Default: changes here are hard to move, and NowSync will not push.' : 'Default status unknown.';
  }
  function clear() {
    ++turn;
    clearTimeout(timer);
    page = undefined;
    remote = false;
    byId.clear();
    header();
    note.textContent = '';
    quick.replaceChildren();
    list.replaceChildren();
    filter.disabled = true;
  }
  function failure(e:unknown) {
    page = undefined;
    quick.replaceChildren();
    list.replaceChildren();
    const outcome = outcomeOf(e);
    note.textContent = e instanceof PickerError ? e.source === 'table' ? tableDenied : deniedText
      : outcome === 'invalid_params' ? 'Type 1 to 80 letters, digits, spaces or _ . -'
      : advice[outcome] ?? 'Could not read update sets.';
  }
  function row(item:UpdateSetItem) {
    const {id,name,scopeId,scopeName} = item;
    const pinned = saved.pinned.some(p=>p.sys_id === id);
    const label = `${name}, ${scopeName}`;
    const pin = action(pinned ? '★' : '☆',async()=>{
      const focus = document.activeElement === pin;
      const request = turn;
      pin.disabled = true;
      const result = await chrome.runtime.sendMessage({do:'pin-set',origin,item:{sys_id:id,name,scope:scopeName}}).catch(()=>undefined);
      if (!active(request)) return;
      if (!result?.pinned) {
        pin.disabled = false;
        note.textContent = 'Could not save this pin.';
        return;
      }
      saved = result;
      render();
      if (focus && document.activeElement === document.body) {
        const next = el('set-results').querySelector<HTMLButtonElement>(`[data-pin="${id}"]`);
        (next ?? filter).focus();
      }
    },(pinned ? 'Unpin ' : 'Pin ')+label);
    pin.className = 'pin';
    pin.setAttribute('data-pin',id);
    pin.disabled = switching;
    const selected = current?.setId === id && current.scopeId === scopeId;
    const same = current?.scopeId === scopeId;
    const text = selected ? 'Current' : same ? 'Switch' : `Switch to ${scopeName} and this set`;
    const button = action(text,()=>choose({id,name,scopeId,scopeName}),`${text}: ${label}`);
    button.disabled = switching || selected;
    const allowed = scopes ? scopes.has(scopeId) : same;
    const meta = [scopeName,item.isDefault && 'Default',item.parentName && 'Parent: '+item.parentName,item.updatedOn].filter(Boolean).join(' · ');
    return make('li','',make('b','',name),pin,make('span','set-meta',meta),
      allowed ? button : make('span','set-denied',scopes ? scopeDenied : 'Could not check access to this scope.'));
  }
  function render() {
    if (!page) return;
    const q = filter.value.trim().toLowerCase();
    const items = remote || !q ? page.sets : page.sets.filter(s=>[s.name,s.scopeName,s.scope].some(t=>t?.toLowerCase().includes(q)));
    quick.replaceChildren();
    const shown = new Set<string>();
    if (!q) for (const group of ['pinned','recent'] as const) {
      const rows = [];
      for (const entry of saved[group]) {
        const item = byId.get(entry.sys_id);
        if (!item || shown.has(item.id)) continue;
        shown.add(item.id);
        rows.push(row(item));
      }
      if (rows.length) quick.append(make('small','',group === 'pinned' ? 'Pinned' : 'Recent'),make('ul','',...rows));
    }
    list.replaceChildren(...items.filter(item=>!shown.has(item.id)).map(row));
    const count = `${items.length} in-progress ${items.length === 1 ? 'set' : 'sets'}.`;
    note.textContent = (page.more ? 'First 200 results. Search the instance for more.' : count)
      + (page.skipped ? ` Left out ${page.skipped} unreadable ${page.skipped === 1 ? 'row' : 'rows'}.` : '');
  }

  async function search(id:number,scopeId:string) {
    if (!active(id)) return;
    const text = filter.value.trim();
    if (!text) {
      // Clearing the box is a fresh unfiltered read, including off-page pins.
      await load(current);
      return;
    }
    try {
      const result = await inPage(tabId,origin,fetch=>listUpdateSets(fetch,scopeId,text));
      if (!active(id)) return;
      page = result;
      render();
    } catch (e) { if (active(id)) failure(e); }
  }
  filter.oninput = ()=>{
    if (!live() || !current || filter.disabled) return;
    const id = ++turn, scopeId = current.scopeId;
    clearTimeout(timer);
    el('set-results').scrollTop = 0;
    if (!remote) return render();
    page = undefined;
    list.replaceChildren();
    quick.replaceChildren();
    note.textContent = 'Searching the instance…';
    timer = setTimeout(()=>void search(id,scopeId),250);
  };

  async function load(verified?:PickerCurrent) {
    clearTimeout(timer);
    const id = ++turn;
    filter.disabled = switching || !verified;
    note.textContent = 'Loading update sets…';
    let readCurrent = false;
    try {
      const selected = verified ?? await inPage(tabId,origin,currentPicker);
      readCurrent = true;
      if (!active(id)) return;
      header(selected);
      const history = await loadSavedSets(origin);
      const {full,extra} = await inPage(tabId,origin,async fetch=>{
        const full = await listUpdateSets(fetch,selected.scopeId);
        const extra = await savedRows(fetch,history,full.sets,selected);
        return {full,extra};
      });
      if (!active(id)) return;
      if (extra.closed.length) await chrome.runtime.sendMessage({do:'prune-sets',origin,closed:extra.closed});
      if (!active(id)) return;
      const latest = await loadSavedSets(origin);
      if (!active(id)) return;
      saved = latest;
      header(selected,extra.flag);
      byId = new Map(extra.sets.map(s=>[s.id,s]));
      page = full;
      remote = full.more;
      if (remote && filter.value.trim()) await search(id,selected.scopeId);
      else render();
      return selected;
    } catch (e) {
      if (!active(id)) return;
      if (!readCurrent) header();
      remote = false;
      byId.clear();
      failure(e);
      return current;
    } finally { if (active(id)) filter.disabled = switching || !page && !remote; }
  }
  clear();
  filter.value = '';
  return {load,header,clear,busy(value:boolean) {
    switching = value;
    if (value) clear();
    else { filter.disabled = !page && !remote; render(); }
  }};
}
