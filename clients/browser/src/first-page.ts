// The first page adapts to what is in the tab. The reads report here in any order, and arrange decides what leads.
import {el,make} from './popup-dom.js';
import {kinds} from './lookup.js';

type Record = {table:string; id:string};
export type Preview = {id:string; name:string; active:boolean|null; scope:string; saved:string};
export type View = {
  host:string; // of the address in the tab
  searchable?:boolean;
  // What the page itself shows. Undefined until it has been looked at.
  page?:{servicenow:boolean; newRecord?:boolean; record?:Record};
  // What the worker answered. script is the record that Open opens.
  state?:{origin?:string; connected:boolean; signedOut:boolean; recovering:boolean; user?:string; production?:boolean; script?:Record};
  program?:string; // why the local program cannot be used
  // away: no address for a preview. other: no Script Include here.
  saved:'reading'|'away'|'other'|'shown'|'failed';
  preview?:Preview;
};
type Lead = 'wait'|'none'|'signin'|'connect'|'install'|'host'|'open'|'fields'|'record'|'search';

function leads({page,state,program}:View):Lead {
  if (state?.origin) {
    if (state.signedOut) return 'signin';
    if (!state.connected) return 'connect';
    if (state.script) return program === 'missing' ? 'install' : program ? 'host' : 'open';
  }
  if (!page) return 'wait';
  if (!page.servicenow && !state?.origin) return 'none';
  if (state?.connected && (page.record || page.newRecord)) return 'fields';
  return page.record ? 'record' : 'search';
}
const titles:{[lead:string]:string} = {none:'No ServiceNow page here',signin:'Sign in to continue',
  connect:'Connect this instance',install:'Install NowSync for this browser'};
const programs:{[state:string]:string} = {service_old:'Update NowSync on this computer',extension_old:'Update the NowSync extension',
  failed:'NowSync does not answer',connecting:'Reconnecting to NowSync'};
const primary:{[lead:string]:string} = {signin:'again',connect:'connect',install:'copy',host:'again',open:'open',fields:'show-fields-btn'};

// An element that has moved loses the focus, so it moves only if it has to.
function place(id:string, slot:string) {
  const element = el(id), target = el(slot);
  if (element.parentElement !== target) target.append(element);
}
// A long name may break where a new word starts.
function name(text:string) {
  el('name').replaceChildren(...text.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[_.])/).flatMap((part,i)=>i ? [make('wbr',''),part] : [part]));
}
function title(lead:Lead, view:View) {
  const {page,state,preview} = view;
  const record = lead === 'open' ? state?.script : page?.record;
  const saved = lead === 'open' || lead === 'record' ? preview : undefined;
  el('kind').textContent = el('active').textContent = el('meta').textContent = '';
  el('sentence').textContent = lead === 'connect' ? 'NowSync can then open scripts in your editor, show fields on forms and switch update sets. The browser asks you to allow access to this site only.' : '';
  if (titles[lead] || lead === 'host') el('name').textContent = titles[lead] ?? programs[view.program!] ?? 'NowSync does not answer';
  else if (saved && (!record || saved.id === record.id)) {
    el('kind').textContent = kinds.sys_script_include;
    el('active').textContent = saved.active == null ? '' : saved.active ? ' · Active' : ' · Inactive';
    name(saved.name);
    el('meta').replaceChildren(...[saved.scope,saved.saved].filter(Boolean).map(text=>make('div','',text)));
  } else if (record) {
    const kind = kinds[record.table];
    el('kind').textContent = kind ? `${kind} · ${record.table}` : 'Record';
    el('name').textContent = kind ? kind+' record' : record.table;
    el('meta').textContent = record.id;
  } else el('name').textContent = lead === 'fields' ? 'New record' : '';
  el('meta').className = record && !saved ? 'id' : '';
}
// The preview speaks only where it helps: always about a failure, otherwise where there is no record to talk about.
function savedLine(lead:Lead, view:View) {
  const {page,saved} = view, record = page?.record;
  const quiet = saved === 'other' && lead !== 'none' && lead !== 'signin';
  el('saved').hidden = !(saved === 'failed' || saved === 'reading' && lead === 'wait' || saved === 'away' && lead === 'none'
    || quiet && (!record && lead !== 'fields' || record?.table === 'sys_script_include'));
  place('saved',quiet ? 'foot' : 'about');
}
export function firstPage() {
  const view:View = {host:'',saved:'reading'};
  let placed = false;
  // The focus starts on the first action of a record, and in the search on other pages. It never leaves what the user has chosen.
  // gone: the element that had the focus is no longer there.
  function focusLead(gone = false) {
    const lead = leads(view);
    const at = document.activeElement as HTMLElement|null;
    // The browser needs a moment to take the focus from an element that it no longer shows.
    if (!gone && at !== document.body && !at?.hidden && at?.checkVisibility?.() !== false) return;
    if (lead === 'wait' || lead === 'none' || lead === 'record') return;
    const elsewhere = lead === 'search' || lead === 'connect' && view.page && !view.page.record && !view.page.newRecord;
    if (lead === 'connect' && !view.page) return;
    el(elsewhere ? 'text' : primary[lead]).focus();
    placed = true;
  }
  function arrange() {
    const lead = leads(view), {host,page,state} = view, origin = state?.origin;
    const connected = !!origin && state!.connected;
    el('main').className = 'lead-'+lead;
    const dot = lead === 'none' ? -1 : host.indexOf('.');
    el('instance').textContent = lead === 'none' || !host ? 'NowSync' : dot < 0 ? host : host.slice(0,dot);
    el('domain').textContent = dot < 0 ? '' : host.slice(dot);
    el('address').textContent = origin ?? '';
    el('context').textContent = !origin ? '' : lead === 'signin' ? 'Signed out' : !connected ? 'Not connected' : state!.user ?? '';
    el('production').hidden = !state?.production;
    el('production').textContent = state?.production ? ' · Treat as production' : '';
    title(lead,view);
    savedLine(lead,view);
    el('connection').hidden = lead !== 'connect';
    place('connect',lead === 'connect' ? 'connection' : 'account');
    el('actions').hidden = lead !== 'open';
    place('target',lead === 'open' ? 'split' : 'settings-editor');
    el('show-fields-btn').hidden = !connected || !page?.record && !page?.newRecord && lead !== 'open';
    place('show-fields-btn',lead === 'fields' ? 'lead-fields' : 'row-fields');
    el('again').hidden = lead !== 'host' && lead !== 'signin';
    el('install').hidden = view.program !== 'missing' || !connected;
    el('finder').hidden = lead === 'signin' || lead === 'none' || !view.searchable;
    // Without a session there is nothing to switch, but a result that is not known yet stays on screen.
    el('switcher').hidden = !connected || lead === 'signin' && !state!.recovering;
    el('settings').hidden = !connected && lead !== 'signin';
    el('commands').hidden = el('list-row').hidden = !page?.record;
    el('tools').hidden = !page?.record && !connected && view.saved !== 'shown';
    if (lead === 'signin' && document.activeElement === el('text')) el('again').focus();
    if (!placed) focusLead();
  }
  return {view,arrange,focusLead};
}
// Shows the shortcuts that the browser really uses. The user can change or remove them there.
export async function shortcuts() {
  try {
    const keys = Object.fromEntries((await chrome.commands.getAll()).map(c=>[c.name,c.shortcut]));
    el('key-fields').textContent = keys['show-fields'] ?? '';
    el('key-palette').textContent = keys['command-palette'] ?? '';
    const open = keys['open-in-editor'];
    el('key-open').textContent = open ? open+' uses this choice too.' : '';
  } catch { /* the rows work without them */ }
}
