import type {FieldOpenResult,Instance} from '../../../contracts/v1/types.js';
import {fieldsOf,isOrigin,outcomeOf} from './contract.js';
import {inspect} from './inspect.js';
import {find,values,kinds,type Field} from './lookup.js';
import type {Look} from './page.js';
import {currentDocument,inPage} from './provider.js';
import {probe} from './probe.js';
import {currentPicker,listUpdateSets,pickerScopes,PickerError,pruneSaved,recordRecent,togglePin,type PickerCurrent,type SavedSets,type SwitchResult,type UpdateSetItem} from './updatesets.js';

const el = (id:string) => document.getElementById(id)!;
const refresh = el('refresh') as HTMLButtonElement;
const wrap = el('wrap') as HTMLInputElement;
wrap.onchange = () => el('source').classList.toggle('nowrap', !wrap.checked);
const http:Record<number,string> = {
  401:'Session not accepted. Sign in to the instance and reopen the form.',
  403:'Access denied. Check your account’s Table API and Script Include permissions.',
  404:'This record was not found or is not visible to your account.',
  429:'The instance is rate limiting requests. Wait before refreshing.'
};
const messages = {
  form:'The preview only shows a saved Script Include, not a list or another record. If the form is embedded, try opening it in a new tab.',
  changed:'The form changed during the read. Refresh to check the current record.',
  network:'The request failed or redirected. Check your connection and sign-in.',
  large:'The saved record is too large for preview.',
  timeout:'The instance did not respond in time. Try again.'
};
// Successful HTTP responses that still contain no usable record.
const unusable = {
  record:['Record unavailable','The API responded, but this record was not found or is not visible to your account. Check record access.'],
  api:['API error','The API responded but reported an error instead of the record. Try again, then check Table API access.'],
  html:['HTML page','The instance returned a web page instead of JSON, usually a sign-in page. Sign in and reopen the form.'],
  unexpected:['Unexpected response','The response was not a matching JSON record. Check Table API availability.']
};
function notice(status:string, message:string) {
  el('status').textContent = status;
  el('message').hidden = false;
  el('message').textContent = message;
}
async function read() {
  refresh.disabled = true;
  el('preview').hidden = true;
  el('source').textContent = '';
  el('host').textContent = 'Active tab';
  el('status').className = '';
  notice('Checking…','Looking for a saved Script Include…');
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (tab?.id == null || !tab.url || !/^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com\//i.test(tab.url)) {
      return notice('No request','Open your HTTPS ServiceNow instance in this tab, then click NowSync.');
    }
    const url = new URL(tab.url);
    el('host').textContent = url.hostname;
    const [injection] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:probe,args:[url.origin]});
    const result = injection?.result;
    if (!result || !injection.documentId) throw Error();
    const [check] = await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[injection.documentId]},func:()=>location.href});
    const [current] = await chrome.tabs.query({active:true,currentWindow:true});
    if (check?.result !== tab.url || current?.id !== tab.id || current.url !== tab.url) return notice('Changed',messages.changed);
    if (result.kind === 'http') return notice(`GET ${result.status}`,http[result.status] ?? 'The instance rejected the request. Check Table API availability.');
    if (result.kind === 'fields') return notice(`GET ${result.status} · Fields omitted`,`The API returned the record but omitted: ${result.missing.join(', ')}. Check field access and record protection.`);
    if (result.kind === 'record' || result.kind === 'api' || result.kind === 'format') {
      const [label,message] = unusable[result.kind === 'format' ? result.subtype : result.kind];
      return notice(`GET ${result.status} · ${label}`,message);
    }
    if (result.kind !== 'ok') return notice(result.kind === 'form' ? 'No request' : 'No preview',messages[result.kind]);
    const r = result.record;
    el('name').textContent = r.name;
    el('active').textContent = r.active == null ? '' : r.active ? 'Active' : 'Inactive';
    el('id').textContent = r.id;
    el('scope').textContent = [r.scopeName,r.scope].filter(Boolean).join(' · ') || 'Unavailable';
    el('updated').textContent = [r.updated,r.author].filter(Boolean).join(' · ') || 'Unavailable';
    el('revision').textContent = r.revision || 'Unavailable';
    el('source').textContent = r.script || '(Empty script)';
    el('message').hidden = true;
    el('status').textContent = `GET ${result.status}`;
    el('status').className = 'ok';
    el('preview').hidden = false;
  } catch {
    notice('Tab unavailable','Reopen NowSync on the loaded form and check extension access for this site.');
  } finally { refresh.disabled = false; }
}


const connect = el('connect') as HTMLButtonElement, open = el('open') as HTMLButtonElement;
const feedback = el('feedback');
const send = (message:object)=>chrome.runtime.sendMessage(message);
const advice:Record<string,string> = {
  missing:'Native host unavailable. Install NowSync for this browser.',
  failed:'The native host failed. Run nowsync doctor and refresh.',
  connecting:'Reconnecting to NowSync. Try again.',
  extension_old:'Update the NowSync extension and reload it.',
  service_old:'Update the NowSync service and restart it.',
  invalid_params:'The service refused this request. Check the supported instance domain and update NowSync.',
  not_signed_in:'Sign in to the instance and refresh.',
  tab_unavailable:'Open a tab on the instance and refresh.',
  instance_unavailable:'Check the instance and Table API access.',
  not_connected:'Connect this instance first.',
  no_record:'Open the form of a saved script or widget and refresh.',
  identity_changed:'Your account changed. Refresh and open again.',
  timeout:'The request timed out. Try again.',
  too_large:'The record exceeds the size limit.',
  invalid_reply:'Unexpected response. Nothing from it is shown.'
};
type Outcome = {result?:FieldOpenResult,problem?:string,host?:string,access?:string};
type State = Outcome & {origin?:string,editor?:string,doubleClick?:boolean,connected:boolean,look:Look,instance?:Instance,last?:Outcome,recovery?:SwitchResult};
const editorName = (name?:string)=>name === 'neovim' ? 'Neovim' : name === 'vscode' ? 'VS Code' : name === 'emacs' ? 'Emacs' : 'the editor';
function explain({result:r,problem,host,access}:Outcome) {
  el('install').hidden = host !== 'missing';
  if (host && host !== 'ready') return advice[host];
  if (problem === 'field_unavailable') return access === 'hidden' ? 'The API hid this field. Check field permissions.'
    : access === 'denied' ? 'Access denied. Check Table API permissions.' : 'Record or field missing. Refresh the form.';
  if (problem) return advice[problem] ?? 'NowSync refused the request. Run nowsync doctor and try again.';
  if (!r) return '';
  const name = editorName(r.editor);
  const route = {
    delivered:'Opened in '+name+'.', launched:'Started '+name+'. Waiting for it to open the file.',
    choose:'Choose an editor and open again.', none:'File only.',
    not_found:'Editor not found. Choose another editor.', not_configured:'Editor not configured. Choose another editor.',
    no_answer:'The editor did not confirm. Check the editor or choose another.'
  };
  return [r.state === 'local_changes' && 'Local changes kept.',route[r.route],
    r.choices.length && 'Available editors include '+r.choices.map(editorName).join(', ')+'.',r.path].filter(Boolean).join(' ');
}
el('command').textContent = 'nowsync host install --browser chrome --extension-id '+chrome.runtime.id;
el('copy').onclick = async ()=>{
  try {
    await navigator.clipboard.writeText(el('command').textContent!);
    feedback.textContent = 'Command copied.';
  } catch { feedback.textContent = 'Select and copy the command manually.'; }
};
// Each field is a file of its own, so a record with several of them needs a choice.
const field = el('field') as HTMLSelectElement;
let offered = '';
function offer(table = '') {
  const names = fieldsOf(table);
  el('fields').hidden = names.length < 2;
  if (table !== offered) field.replaceChildren(...names.map(name=>new Option(name)));
  offered = table;
}
const editor = el('editor') as HTMLSelectElement;
const dblclick = el('dblclick') as HTMLInputElement;
const showFieldsBtn = el('show-fields-btn') as HTMLButtonElement;
function label() {
  open.textContent = editor.value === 'none' ? 'Save file only' : 'Open in '+(editor.value ? editorName(editor.value) : 'editor');
}
// The keyboard shortcut uses the choice too, so the worker keeps it.
editor.onchange = async ()=>{
  label();
  try { await send({do:'editor',editor:editor.value}); }
  catch { feedback.textContent = 'Could not save this choice. Reload the extension and try again.'; }
};
dblclick.onchange = async ()=>{
  try { await send({do:'double-click',enabled:dblclick.checked}); }
  catch { feedback.textContent = 'Could not save this choice. Reload the extension and try again.'; }
};
async function connection() {
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  const tabId = tab?.id;
  const state:State = await send({do:'state',tabId,url:tab?.url});
  const {origin,connected,instance} = state;
  el('connection').hidden = !origin;
  el('switcher').hidden = !origin || !connected;
  if (!origin) return;
  const {record,unsaved} = state.look;
  el('instance').textContent = origin;
  connect.textContent = connected ? 'Disconnect' : 'Connect';
  el('context').textContent = instance ? [instance.user.name,'Scope '+(instance.scope?.name ?? 'unknown'),
    'Update set '+(instance.updateSet?.name ?? 'unknown'),instance.production && 'Treat as production'].filter(Boolean).join(' · ') : '';
  el('draft').textContent = unsaved ? 'Unsaved changes stay here. NowSync opens the saved version.' : '';
  el('target').hidden = !connected;
  el('dblclick-wrap').hidden = !connected;
  dblclick.checked = state.doubleClick !== false;
  showFieldsBtn.hidden = !connected;
  showFieldsBtn.onclick = async ()=>{
    if (tabId == null) return;
    const reply = await send({do:'toggle-fields',origin,tabId,via:'popup'}).catch(()=>undefined);
    if (!reply || reply.problem) feedback.textContent = 'Could not identify a classic form in this tab.';
  };
  editor.value = state.editor ?? '';
  label();
  el('actions').hidden = !connected || !record;
  offer(record?.table);
  feedback.textContent = explain(state.problem || state.host && state.host !== 'ready' ? state : state.last ?? state);
  if (connected && tabId != null) void setupSwitcher(tabId, origin, instance, unsaved, state.recovery);
  connect.onclick = async ()=>{
    connect.disabled = true;
    try {
      if (!connected) {
        const expected = send({do:'expect',origin});
        const granted = await chrome.permissions.request({origins:[origin+'/*']});
        await expected;
        if (!granted) { feedback.textContent = 'Site access was declined.'; return; }
      }
      await send({do:connected?'disconnect':'connect',origin});
      await connection();
    } catch { feedback.textContent = 'Could not change site access. Check browser permissions.'; }
    finally { connect.disabled = false; connect.focus(); }
  };
  open.onclick = async ()=>{
    if (!record) return;
    open.disabled = true;
    feedback.textContent = 'Opening saved version…';
    try {
      feedback.textContent = explain(await send({do:'open',origin,tabId,recordId:record.id,table:record.table,field:field.value,
        editor:editor.value}));
    } catch { feedback.textContent = 'Refresh NowSync and try again.'; }
    finally { open.disabled = false; open.focus(); }
  };
}

let switcherTurn = 0;
async function loadSavedSets(origin:string): Promise<SavedSets> {
  if (!chrome.storage?.local) return {pinned:[], recent:[]};
  const all = (await chrome.storage.local.get('updateSets')).updateSets as Record<string,SavedSets>|undefined;
  const entry = all?.[origin];
  return {
    pinned: Array.isArray(entry?.pinned) ? entry.pinned : [],
    recent: Array.isArray(entry?.recent) ? entry.recent : []
  };
}
async function storeSavedSets(origin:string, saved:SavedSets) {
  if (!chrome.storage?.local) return;
  const all = ((await chrome.storage.local.get('updateSets')).updateSets as Record<string,SavedSets>|undefined) ?? {};
  await chrome.storage.local.set({updateSets:{...all, [origin]:saved}});
}

async function setupSwitcher(tabId:number, origin:string, instance?:Instance, initialUnsaved = false, recovery?:SwitchResult) {
  if (typeof document.createElement !== 'function') return;
  const mine = ++switcherTurn;
  const currentEl = el('set-current'), warningEl = el('set-warning'), filterEl = el('set-filter') as HTMLInputElement;
  const noteEl = el('set-note'), statusEl = el('set-status'), actionsEl = el('set-actions');
  const quickEl = el('set-quick'), listEl = el('set-list'), reloadListBtn = el('set-reload-list') as HTMLButtonElement;

  let current:PickerCurrent|undefined = recovery?.current;
  const scopeDenied = 'ServiceNow does not let you enter this scope.';
  let scopes:Set<string>|undefined;
  const canEnter = (id:string) => current?.scopeId === id || scopes?.has(id) === true;
  let allSets:UpdateSetItem[] = [];
  let hasMore = false;
  let busy = false;
  let saved:SavedSets = {pinned:[], recent:[]};

  const deniedText = 'Access denied. ServiceNow only lets administrators use the update set picker by default.';
  const notKnown = (until?:number, last?:string) => ['The result of the last push or switch is not known yet.', last && `Last read: ${last}`,
    until && `New pushes and switches wait until ${new Date(until).toLocaleTimeString()}.`, 'Refresh to check.'].filter(Boolean).join(' ');

  function updateHeader() {
    if (current) {
      currentEl.textContent = `${current.setName} · ${current.scopeName}`;
      const match = allSets.find(s => s.id === current!.setId);
      const isDef = match ? match.isDefault : instance?.updateSet?.id === current.setId && instance?.updateSet?.isDefault === true;
      warningEl.hidden = !isDef;
    } else if (instance?.updateSet || instance?.scope) {
      currentEl.textContent = `${instance.updateSet?.name ?? 'Unknown set'} · ${instance.scope?.name ?? 'Unknown scope'}`;
      warningEl.hidden = instance.updateSet?.isDefault !== true;
    } else {
      currentEl.textContent = '';
      warningEl.hidden = true;
    }
  }

  function setBusy(v:boolean) {
    busy = v;
    reloadListBtn.disabled = v;
    renderAll();
  }

  function unknownResult(until?:number) {
    // Discard any list reads started before the switch. Refresh starts a new turn.
    ++switcherTurn;
    reloadListBtn.disabled = false;
    current = undefined;
    instance = undefined;
    allSets = [];
    hasMore = false;
    clearTimeout(searchTimer);
    el('context').textContent = '';
    noteEl.textContent = '';
    actionsEl.replaceChildren();
    actionsEl.hidden = true;
    statusEl.textContent = until ? notKnown(until)+' Sign in first if needed.' : 'The scope or set may have changed. Sign in and refresh to check.';
    reloadListBtn.onclick = () => void connection();
    updateHeader();
    renderAll();
  }

  async function doSwitch(target:{id:string; name:string; scopeId:string; scopeName:string}) {
    if (busy || !canEnter(target.scopeId)) return;
    setBusy(true);
    statusEl.textContent = 'Switching…';
    actionsEl.hidden = true;
    actionsEl.replaceChildren();
    try {
      const allowScopeChange = scopes?.has(target.scopeId) ?? false;
      const res:SwitchResult = await send({do:'switch-set', origin, target, allowScopeChange});
      if (mine !== switcherTurn) return;
      if (!res || res.problem === 'unknown') return unknownResult(res?.until);
      if (res.current) {
        current = res.current;
        updateHeader();
        const prev = res.previous;
        const changed = prev && (prev.scopeId !== current.scopeId || prev.setId !== current.setId);
        const destination = `${current.setName}, ${current.scopeName}.`;
        if (res.ok) {
          statusEl.textContent = `Now in ${destination}`;
          saved = recordRecent(saved, {sys_id:target.id, name:target.name, scope:target.scopeName});
          await storeSavedSets(origin, saved);
        } else if (res.problem === 'scope_denied') {
          scopes?.delete(target.scopeId);
          statusEl.textContent = `${scopeDenied} Current: ${destination}`;
        } else if (res.problem === 'pending') {
          statusEl.textContent = notKnown(res.until, destination);
        } else if (res.scopeChanged) {
          statusEl.textContent = `Scope changed to ${current.scopeName}, but update set is now ${current.setName}.`;
        } else {
          statusEl.textContent = `Could not switch. Current: ${destination}`;
        }
        if (res.ok || changed && res.problem !== 'pending') {
          statusEl.textContent += ' Forms that are already open can keep the old scope until they are reloaded.';
          if (prev && canEnter(prev.scopeId)) {
            actionsEl.append(action(res.ok ? 'Undo' : 'Go back', () => doSwitch({
              id:prev.setId, name:prev.setName, scopeId:prev.scopeId, scopeName:prev.scopeName
            })));
          }
          await appendReloadButton();
          actionsEl.hidden = false;
        }
      } else if (res.reason === 'missing') {
        statusEl.textContent = 'Could not switch: this update set no longer exists.';
      } else if (res.reason === 'not_in_progress') {
        statusEl.textContent = 'Could not switch: this update set is no longer in progress.';
      } else if (res.reason === 'scope_mismatch') {
        statusEl.textContent = 'Could not switch: this update set belongs to another scope.';
      } else if (res.problem === 'access_denied') {
        statusEl.textContent = deniedText;
      } else if (res.problem === 'not_signed_in') {
        statusEl.textContent = advice.not_signed_in;
      } else if (res.problem === 'pending') {
        statusEl.textContent = notKnown(res.until);
      } else if (res.problem === 'switch_in_progress') {
        statusEl.textContent = 'A switch is already running.';
      } else if (res.problem === 'push_in_progress') {
        statusEl.textContent = 'A push is running. Wait for it to finish before switching.';
      } else if (res.problem === 'scope_denied') {
        statusEl.textContent = scopeDenied;
      } else {
        statusEl.textContent = advice[res.problem ?? ''] ?? 'Could not switch update set.';
      }
      if (res.problem === 'pending') {
        reloadListBtn.onclick = () => void connection();
        return;
      }
      await loadList(filterEl.value);
    } catch {
      if (mine === switcherTurn) unknownResult();
    } finally {
      if (mine === switcherTurn) setBusy(false);
    }
  }

  async function appendReloadButton() {
    const page = await inspect(tabId, origin).catch(() => ({servicenow:false, unsaved:initialUnsaved}));
    if (page.unsaved) {
      actionsEl.append(make('span', 'warn', 'This form has unsaved changes. Reloading will discard them.'));
    }
    actionsEl.append(action('Reload active tab', async () => {
      await chrome.tabs.reload(tabId);
      statusEl.textContent = 'Active tab reloaded.';
    }));
  }

  function makeSetRow(item:UpdateSetItem) {
    const isCurrent = current?.setId === item.id;
    const otherScope = Boolean(current && item.scopeId !== current.scopeId);
    const isPinned = saved.pinned.some(p => p.sys_id === item.id);
    const pinBtn = action(isPinned ? '★' : '☆', async () => {
      saved = togglePin(saved, {sys_id:item.id, name:item.name, scope:item.scopeName});
      await storeSavedSets(origin, saved);
      renderAll();
    }, (isPinned ? 'Unpin ' : 'Pin ') + item.name);
    pinBtn.className = 'pin';
    const switchLabel = isCurrent ? 'Current' : otherScope ? `Switch to ${item.scopeName} and this set` : 'Switch';
    const switchBtn = action(switchLabel, () => doSwitch({id:item.id, name:item.name, scopeId:item.scopeId, scopeName:item.scopeName}));
    switchBtn.disabled = busy || isCurrent;
    const meta = [
      item.scopeName,
      item.isDefault ? 'Default' : '',
      item.parentName ? `Parent: ${item.parentName}` : '',
      item.updatedOn ?? ''
    ].filter(Boolean).join(' · ');
    return make('li', '',
      make('div', 'bar', make('b', '', ...shown(item.name)), pinBtn),
      make('span', 'set-meta', meta),
      make('div', 'list', canEnter(item.scopeId) ? switchBtn : scopes ? scopeDenied : 'Could not check access to this scope.')
    );
  }

  function renderAll() {
    const q = filterEl.value.trim().toLowerCase();
    const filtered = !q || hasMore ? allSets : allSets.filter(s =>
      s.name.toLowerCase().includes(q) || s.scopeName.toLowerCase().includes(q) || (s.scope ?? '').toLowerCase().includes(q)
    );
    // Quick pinned & recent lists (only items that exist in loaded sets)
    const byId = new Map(allSets.map(s => [s.id, s]));
    const quickNodes:Node[] = [];
    const pinItems = saved.pinned.map(p => byId.get(p.sys_id)).filter((x):x is UpdateSetItem => Boolean(x));
    if (pinItems.length && !q) {
      quickNodes.push(make('div', 'note', 'Pinned'), make('ul', '', ...pinItems.map(makeSetRow)));
    }
    const recItems = saved.recent.map(r => byId.get(r.sys_id)).filter((x):x is UpdateSetItem => x != null && !pinItems.some(p => p.id === x.id));
    if (recItems.length && !q) {
      quickNodes.push(make('div', 'note', 'Recent'), make('ul', '', ...recItems.map(makeSetRow)));
    }
    quickEl.replaceChildren(...quickNodes);
    listEl.replaceChildren(...filtered.map(makeSetRow));
  }

  async function loadList(search?:string) {
    noteEl.textContent = 'Loading update sets…';
    try {
      const [cur, listed] = await inPage(tabId, origin, async fetch => {
        const c = await currentPicker(fetch);
        const l = await listUpdateSets(fetch, c.scopeId, search);
        return [c, l] as const;
      });
      if (mine !== switcherTurn) return;
      current = cur;
      allSets = listed.sets;
      hasMore = listed.more;
      // Drop pinned/recent sets that are no longer in progress when we have the full list.
      if (!hasMore && (!search || !search.trim())) {
        const liveIds = new Set(allSets.map(s => s.id));
        const pruned = pruneSaved(saved, liveIds);
        if (JSON.stringify(pruned) !== JSON.stringify(saved)) {
          saved = pruned;
          await storeSavedSets(origin, saved);
        }
      }
      updateHeader();
      noteEl.textContent = hasMore
        ? 'Showing the first 200 sets. More exist — type to search on the instance.'
        : `${allSets.length} in-progress ${allSets.length === 1 ? 'set' : 'sets'}.`;
      renderAll();
    } catch (e) {
      if (mine !== switcherTurn) return;
      updateHeader();
      const outcome = e instanceof PickerError ? e.outcome : outcomeOf(e);
      noteEl.textContent = outcome === 'access_denied' ? deniedText
        : outcome === 'invalid_params' ? 'Type letters, digits, spaces or _ . -'
        : advice[outcome] ?? 'Could not read update sets.';
      listEl.replaceChildren();
      quickEl.replaceChildren();
    }
  }

  let searchTimer:ReturnType<typeof setTimeout>|undefined;
  filterEl.oninput = () => {
    clearTimeout(searchTimer);
    if (hasMore) {
      searchTimer = setTimeout(() => void loadList(filterEl.value), 250);
    } else {
      renderAll();
    }
  };
  if (recovery?.problem === 'unknown') return unknownResult(recovery.until);
  statusEl.textContent = recovery?.problem === 'pending' && current ? notKnown(recovery.until,`${current.setName}, ${current.scopeName}.`)
    : recovery ? 'The switch was interrupted. Check the current scope and set below before continuing.' : '';
  reloadListBtn.onclick = () => void (recovery?.problem ? connection() : loadList(filterEl.value));
  updateHeader();
  // The list of scopes can take long. The current choice is already shown.
  scopes = await inPage(tabId,origin,pickerScopes).catch(()=>undefined);
  saved = await loadSavedSets(origin);
  if (mine !== switcherTurn) return;
  await loadList();
}
const moved = 'The page changed. Refresh NowSync.';
function make(tag:string, className:string, ...content:(string|Node)[]) {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...content);
  return element;
}
function action(label:string, run:()=>unknown, name?:string) {
  const button = document.createElement('button');
  button.textContent = label;
  if (name) button.setAttribute('aria-label',name);
  button.onclick = run;
  return button;
}
// Characters that hide or reorder text appear as codes, as in nowsync diff. Tabs and line endings stay.
const shown = (text:string)=>text.replaceAll('\r\n','\n').split(/([^\P{C}\n\t]|[\p{Zl}\p{Zp}])/u).map((part,i)=>
  i % 2 ? make('i','',`<U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4,'0')}>`) : part);

// Search and values ask the page directly too. A new turn drops what is still on its way.
let turn = 0, watch:ReturnType<typeof setInterval>|undefined, opened = false;
const text = el('text') as HTMLInputElement, search = el('search') as HTMLButtonElement;
const filter = el('filter') as HTMLInputElement, show = el('show-values') as HTMLButtonElement;
function forget() {
  clearInterval(watch);
  el('values').hidden = true;
  el('rows').replaceChildren();
  el('read').textContent = el('count').textContent = filter.value = '';
  filter.oninput = null;
}
function reset() {
  turn++;
  forget();
  el('found').textContent = '';
  el('matches').replaceChildren();
  search.disabled = show.disabled = false;
}
function finder(tabId:number, origin:string) {
  el('finder').hidden = false;
  if (!opened && document.activeElement === document.body) text.focus();
  opened = true;
  el('find').onsubmit = async event=>{
    event.preventDefault();
    const mine = turn;
    search.disabled = true;
    el('matches').replaceChildren();
    el('found').textContent = 'Searching…';
    let message = '';
    try {
      const {matches,denied,missing,more} = await inPage(tabId,origin,fetch=>find(fetch,text.value));
      if (mine !== turn) return;
      const names = (tables:string[])=>tables.map(t=>kinds[t]).join(', ')+'.';
      message = denied.length === Object.keys(kinds).length ? 'Access denied. No script table could be read.' : [
        matches.length ? matches.length+(matches.length === 1 ? ' script.' : ' scripts.') : 'None that your account can see.',
        more.length && 'Only the first 50 are shown and more exist: '+names(more),
        missing.length && 'Not on this instance: '+names(missing),
        denied.length && 'Could not be read: '+names(denied)].filter(Boolean).join(' ');
      el('matches').replaceChildren(...matches.map(({table,id,name,scope})=>{
        const button = action('',()=>chrome.tabs.create({url:`${origin}/${table}.do?sys_id=${id}`}));
        button.replaceChildren(make('span','',...name == null ? ['Name not shown to you'] : shown(name)),' ',
          make('span','kind',kinds[table]+' · ',...scope == null ? ['Scope not shown to you'] : shown(scope)));
        return make('li','',button);
      }));
    } catch (e) {
      const outcome = outcomeOf(e);
      message = outcome === 'invalid_params' ? 'Type 2 to 80 letters, digits, spaces or _ . -'
        : outcome === 'tab_unavailable' ? moved : advice[outcome] ?? 'The search failed. Try again.';
      // Reads from workspace pages are not proven to work.
      if (outcome === 'not_signed_in' || outcome === 'instance_unavailable') message += ' If you are signed in, try again from a classic form.';
    }
    if (mine !== turn) return;
    el('found').textContent = message;
    search.disabled = false;
  };
}
// brief keeps a row small: 200 characters and 5 lines.
function brief(value:string) {
  const cut = value.slice(0,200).split('\n').slice(0,5).join('\n');
  // Neither half a character nor half a line ending.
  return cut.length < value.length ? cut.replace(/[\r\ud800-\udbff]$/,'')+'…' : value;
}
function fieldRow(field:Field, copy:(what:string,text:string)=>unknown) {
  const {name} = field;
  const title = make('b','',...shown(name)), label = title.textContent;
  const buttons = make('div','list',action('Copy name',()=>copy('Name',name),'Copy name of '+label));
  if (!('value' in field)) return make('li','',title,' ',make('i','','hidden' in field ? 'hidden' : 'unavailable'),buttons);
  const {value,display} = field;
  const stored = make('div','value'), other = make('span','value');
  const fill = (target:HTMLElement, whole:string, all:boolean)=>target.replaceChildren(
    ...whole === '' ? [make('i','','(empty)')] : shown(all ? whole : brief(whole)),
    ...whole === '(empty)' ? [' ',make('i','','(7 characters of text)')] : []);
  const draw = (all:boolean)=>{ fill(stored,value,all); if (display !== undefined) fill(other,display,all); };
  draw(false);
  buttons.append(action('Copy value',()=>copy('Stored value',value),'Copy value of '+label));
  if ([value,display ?? ''].some(whole=>brief(whole) !== whole)) {
    let all = false;
    const more = action('',()=>{
      all = !all;
      draw(all);
      update();
    });
    const update = ()=>{
      more.textContent = all ? 'Show less' : `Show all (${value.length} characters)`;
      more.setAttribute('aria-label',`${more.textContent} of ${label}`);
      more.setAttribute('aria-expanded',String(all));
    };
    update();
    buttons.append(more);
  }
  return make('li','',title,stored,...display === undefined ? [] : [make('div','',make('span','kind','Shown as '),other)],buttons);
}
function fieldValues(tabId:number, origin:string, table:string, id:string, same:()=>Promise<boolean>) {
  show.onclick = async ()=>{
    const mine = turn, status = el('read');
    forget();
    show.disabled = true;
    status.textContent = 'Reading…';
    let message = '';
    try {
      const page = await currentDocument(tabId,origin);
      const still = async ()=>await same() && await currentDocument(tabId,origin) === page;
      const fields = await still() ? await inPage(tabId,origin,fetch=>values(fetch,table,id)) : undefined;
      const current = fields && await still();
      if (mine !== turn) return;
      if (!fields || !current) message = moved;
      else {
        // Values of a page that is gone must not stay on screen.
        const check = async ()=>{
          const kept = await still();
          if (mine !== turn) return false;
          if (!kept) { forget(); status.textContent = moved; }
          return kept;
        };
        const copy = async (what:string, text:string)=>{
          status.textContent = '';
          if (!await check()) return;
          // The clipboard would replace half a surrogate pair.
          if (/\p{Surrogate}/u.test(text)) { status.textContent = 'This text is not valid Unicode and cannot be copied exactly.'; return; }
          try {
            await navigator.clipboard.writeText(text);
            status.textContent = what+' copied.';
          } catch { status.textContent = 'The browser could not copy this. Try again.'; }
        };
        const rows = fields.map(field=>fieldRow(field,copy));
        filter.oninput = ()=>{
          const wanted = filter.value.toLowerCase();
          let count = 0;
          fields.forEach((field,i)=>{
            const texts = 'value' in field ? [field.name,field.value,field.display ?? ''] : [field.name];
            rows[i].hidden = !texts.some(s=>s.toLowerCase().includes(wanted));
            if (!rows[i].hidden) count++;
          });
          el('count').textContent = `${count} of ${rows.length} fields`;
        };
        el('rows').replaceChildren(...rows);
        el('count').textContent = `${rows.length} of ${rows.length} fields`;
        el('values').hidden = false;
        watch = setInterval(check,1000);
      }
    } catch (e) {
      const outcome = outcomeOf(e);
      message = outcome === 'field_unavailable' ? 'This record was not found or your account may not read it.'
        : outcome === 'tab_unavailable' ? moved : advice[outcome] ?? 'The read failed. Try again.';
    }
    if (mine !== turn) return;
    status.textContent = message;
    show.disabled = false;
    if (document.activeElement === document.body) show.focus();
  };
}
// The commands ask the page directly, because they have to work without the service and before Connect.
const done = el('done');
async function commands() {
  el('commands').hidden = el('finder').hidden = true;
  done.textContent = '';
  reset();
  const mine = turn;
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  const tabId = tab?.id, origin = tab?.url && new URL(tab.url).origin;
  if (tabId == null || !isOrigin(origin)) return;
  const instance = /^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com$/.test(origin);
  if (instance) finder(tabId,origin);
  const page = await inspect(tabId,origin), record = page.record;
  if (mine !== turn || !page.servicenow) return;
  if (!instance) finder(tabId,origin);
  if (!record) return;
  const {table,id} = record;
  const same = async ()=>{
    const now = await inspect(tabId,origin);
    return now.servicenow && now.record?.table === table && now.record.id === id;
  };
  const command = (button:string, run:()=>Promise<unknown>, success:string)=>{
    el(button).onclick = async ()=>{
      // An emptied status is read out again when the same command runs twice.
      done.textContent = '';
      if (!await same()) { done.textContent = moved; return; }
      try {
        await run();
        done.textContent = success;
      } catch { done.textContent = 'The browser could not do this. Try again.'; }
    };
  };
  const copy = (text:string)=>()=>navigator.clipboard.writeText(text);
  command('copy-id',copy(id),'Sys ID copied.');
  command('copy-link',copy(`${origin}/${table}.do?sys_id=${id}`),'Link copied.');
  command('copy-query',copy('sys_id='+id),'Encoded query copied.');
  command('open-list',()=>chrome.tabs.create({url:`${origin}/${table}_list.do`}),'List opened in a new tab.');
  fieldValues(tabId,origin,table,id,same);
  el('table').textContent = table;
  el('commands').hidden = false;
}
async function update() {
  await Promise.all([read(),commands().catch(()=>{}),connection().catch(()=>{ feedback.textContent = 'Reload the extension and try again.'; })]);
}
refresh.onclick = update;
void update();
