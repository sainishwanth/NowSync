import type {FieldOpenResult,Instance} from '../../../contracts/v1/types.js';
import {fieldsOf,isOrigin,outcomeOf} from './contract.js';
import {inspect} from './inspect.js';
import {find,values,kinds,type Field} from './lookup.js';
import type {Look} from './page.js';
import {currentDocument,inPage} from './provider.js';
import {probe} from './probe.js';
import {pickerScopes,type PickerCurrent,type SwitchResult,type SwitchTarget} from './updatesets.js';
import {lastSwitch,matches,pair,type Pair} from './set-history.js';
import {setList,deniedText,tableDenied,scopeDenied,currentHidden,type Known} from './set-list.js';
import {action,el,make,shown} from './popup-dom.js';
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
  el('tools').hidden = el('connection').hidden = !origin;
  el('switcher').hidden = !origin || !connected;
  if (!origin) return;
  const {record,unsaved} = state.look;
  el('instance').textContent = origin;
  connect.textContent = connected ? 'Disconnect' : 'Connect';
  el('context').textContent = instance ? [instance.user.name,instance.production && 'Treat as production'].filter(Boolean).join(' · ') : '';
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
  const paletteBtn = el('palette-btn') as HTMLButtonElement;
  paletteBtn.hidden = !connected;
  paletteBtn.onclick = async ()=>{
    if (tabId == null) return;
    const reply = await send({do:'command-palette',origin,tabId}).catch(()=>undefined);
    if (!reply || reply.problem) feedback.textContent = 'Could not open the command palette.';
  };
  editor.value = state.editor ?? '';
  label();
  el('actions').hidden = !connected || !record;
  offer(record?.table);
  feedback.textContent = explain(state.problem || state.host && state.host !== 'ready' ? state : state.last ?? state);
  ++switcherTurn;
  if (connected && tabId != null) void setupSwitcher(tabId, origin, state.recovery, instance);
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

// What the worker has just read about the session. It needs no access to the picker.
function knownPair({updateSet:set,scope}:Partial<Instance> = {}):Known|undefined {
  return set && scope && {pair:{setId:set.id,setName:set.name,scopeId:scope.id,scopeName:scope.name},isDefault:set.isDefault};
}
let switcherTurn = 0;
async function setupSwitcher(tabId:number, origin:string, recovery?:SwitchResult, instance?:Instance) {
  if (typeof document.createElement !== 'function') return;
  const mine = switcherTurn;
  const live = ()=>mine === switcherTurn;
  const statusEl = el('set-status'), actionsEl = el('set-actions');
  const reloadListBtn = el('set-reload-list') as HTMLButtonElement;
  let busy = false;
  let current:PickerCurrent|undefined;
  let buttons:HTMLButtonElement[] = []; // Undo or Go back, then Reload
  // The list of scopes can take long. The current choice is shown before it arrives.
  let scopes:Set<string>|undefined;
  const readScopes = inPage(tabId,origin,pickerScopes).catch(()=>undefined).then(found=>scopes = found);
  const canEnter = (id:string) => current?.scopeId === id || scopes?.has(id) === true;
  const list = setList(tabId,origin,live,readScopes,doSwitch,advice);
  const notKnown = (until?:number, last?:PickerCurrent) => ['The result of the last push or switch is not known yet.',
    last && `Last read: ${last.setName}, ${last.scopeName}.`,
    until && `New pushes and switches wait until ${new Date(until).toLocaleTimeString()}.`, 'Refresh to check.'].filter(Boolean).join(' ');
  const nowIn = (p:PickerCurrent) => `Now in ${p.setName}, ${p.scopeName}.`;
  function setBusy(value:boolean) {
    busy = value;
    reloadListBtn.disabled = value;
    for (const button of buttons) button.disabled = value;
    list.busy(value);
  }
  function clearActions() {
    buttons = [];
    actionsEl.replaceChildren();
    actionsEl.hidden = true;
  }
  // An earlier write can still arrive. Only the worker can tell when the wait is over.
  function wait() {
    list.hold();
    reloadListBtn.onclick = () => void connection();
  }

  function unknownResult(until?:number, known?:Known) {
    // Discard any list reads started before the switch. Refresh starts a new turn.
    ++switcherTurn;
    reloadListBtn.disabled = false;
    current = undefined;
    list.clear();
    if (known) {
      list.header(known.pair);
      list.showFlag(known.isDefault);
    }
    clearActions();
    statusEl.textContent = until ? notKnown(until,known?.pair)+' Sign in first if needed.' : 'The scope or set may have changed. Sign in and refresh to check.';
    reloadListBtn.onclick = () => void connection();
  }

  async function doSwitch(target:SwitchTarget,expected?:Pair) {
    if (!live() || busy || !canEnter(target.scopeId)) return;
    setBusy(true);
    statusEl.textContent = 'Switching…';
    clearActions();
    try {
      const allowScopeChange = scopes?.has(target.scopeId) ?? false;
      const res:SwitchResult = await send({do:'switch-set', origin, target, allowScopeChange, expected});
      if (mine !== switcherTurn) return;
      if (!res || res.problem === 'unknown') return unknownResult(res?.until);
      if (res.current) {
        current = res.current;
        list.header(current);
        const prev = res.previous;
        const changed = prev && !matches(pair(prev),current);
        const destination = `${current.setName}, ${current.scopeName}.`;
        if (res.ok) {
          statusEl.textContent = nowIn(current);
        } else if (res.problem === 'scope_denied') {
          scopes?.delete(target.scopeId);
          statusEl.textContent = `${scopeDenied} Current: ${destination}`;
        } else if (res.problem === 'pending') {
          statusEl.textContent = notKnown(res.until,current);
        } else if (res.scopeChanged) {
          statusEl.textContent = `Scope changed to ${current.scopeName}, but update set is now ${current.setName}.`;
        } else {
          statusEl.textContent = `Could not switch. Current: ${destination}`;
        }
        if (res.historyFailed) statusEl.textContent += ' Could not save switch history.';
        if (prev && changed && res.problem !== 'pending') await offerReturn(res.historyFailed ? undefined : pair(prev),pair(current),res.ok);
      } else if (res.reason === 'changed') {
        statusEl.textContent = 'The scope or set changed since the switch. Nothing was written.';
      } else if (res.reason === 'missing') {
        statusEl.textContent = 'Could not switch: this update set no longer exists.';
      } else if (res.reason === 'not_in_progress') {
        statusEl.textContent = 'Could not switch: this update set is no longer in progress.';
      } else if (res.reason === 'scope_mismatch') {
        statusEl.textContent = 'Could not switch: this update set belongs to another scope.';
      } else if (res.problem === 'pending') {
        statusEl.textContent = notKnown(res.until);
      } else if (['access_denied','table_denied','not_signed_in'].includes(res.problem ?? '')) {
        list.clear();
        list.header(res.previous);
        list.showFlag();
        statusEl.textContent = res.problem === 'table_denied' ? tableDenied : res.problem === 'access_denied' ? deniedText : advice.not_signed_in;
        return;
      } else if (res.problem === 'switch_in_progress') {
        statusEl.textContent = 'A switch is already running.';
      } else if (res.problem === 'push_in_progress') {
        statusEl.textContent = 'A push is running. Wait for it to finish before switching.';
      } else if (res.problem === 'scope_denied') {
        statusEl.textContent = scopeDenied;
      } else if (res.problem === 'current_unreadable') {
        statusEl.textContent = currentHidden+' Nothing was written.';
      } else {
        statusEl.textContent = advice[res.problem ?? ''] ?? 'Could not switch update set.';
      }
      if (res.problem === 'pending') wait();
      if (live()) current = await list.load(res.current);
    } catch {
      if (mine === switcherTurn) unknownResult();
    } finally {
      if (mine === switcherTurn) setBusy(false);
      keepFocus();
    }
  }
  // The button that was pressed is gone. Without a new place, a keyboard user would start at the top again.
  function keepFocus() {
    for (const next of [...buttons,el('set-filter'),reloadListBtn]) {
      if (document.activeElement !== document.body) return;
      next.focus();
    }
  }

  // Without previous there is no saved way back, only the reload.
  async function offerReturn(previous:Pair|undefined, expected:Pair, ok:boolean) {
    const page = await inspect(tabId,origin);
    if (!live() || !current || !matches(expected,current)) return;
    statusEl.textContent += ' Open forms can keep the old scope until they are reloaded.';
    if (previous && canEnter(previous.scope)) {
      const target = {id:previous.sys_id,name:previous.name,scopeId:previous.scope,scopeName:previous.scopeName};
      const label = ok ? 'Undo' : 'Go back', place = `${target.name}, ${target.scopeName}`;
      buttons.push(action(label,()=>doSwitch(target,expected),`${label}: back to ${place}`));
      statusEl.textContent += ` ${label} returns to ${place}.`;
    }
    const warn = make('span','warn');
    function check(page:Look) {
      warn.hidden = !!(page.servicenow && page.record && page.clean && !page.newRecord);
      warn.textContent = page.unsaved ? 'Reloading will discard unsaved changes.' : 'Reloading may discard unsaved changes.';
    }
    check(page);
    let confirmed = false;
    const reload = action('Reload active tab',async()=>{
      reload.disabled = true;
      try {
        check(await inspect(tabId,origin));
        if (!live() || busy) return;
        if (!confirmed && !warn.hidden) {
          confirmed = true;
          reload.textContent = 'Reload and lose changes';
          statusEl.textContent = `${warn.textContent} Choose "Reload and lose changes" to go on.`;
          return;
        }
        await chrome.tabs.reload(tabId);
        statusEl.textContent = 'Active tab reloaded.';
        warn.hidden = reload.hidden = true;
      } finally { reload.disabled = busy; }
    });
    buttons.push(reload);
    // They work once the list is ready.
    for (const button of buttons) button.disabled = busy;
    actionsEl.append(...buttons,warn);
    actionsEl.hidden = false;
  }

  // landed is the pair that the worker has just found after a write without an answer. It does not say who chose it.
  async function refreshSets(rec?:SwitchResult, known?:Known) {
    const landed = rec?.current;
    clearActions();
    statusEl.textContent = !landed ? '' : nowIn(landed) + (rec?.historyFailed ? ' Could not save switch history.' : '');
    const selected = await list.load(landed,{known});
    if (!live() || busy || !selected) return;
    current = selected;
    // The worker could not tell, but this popup has just read the pair. Ask the worker once more, or Undo could be missing.
    if (rec?.problem === 'unread' || rec?.problem === 'overtaken') {
      const reply = await send({do:'recover-sets',origin}).catch(()=>undefined);
      if (!live() || busy || current !== selected) return;
      // A write has finished meanwhile, so the pair on screen can be old. Only the pair in this reply is fresh.
      if (reply?.recovery?.problem === 'overtaken') {
        unknownResult(undefined,knownPair(reply.instance));
        statusEl.textContent = 'The scope or set may have changed. Refresh to check.';
        return;
      }
      if (reply?.recovery && reply.recovery.problem !== 'unread') return show(reply.recovery,knownPair(reply.instance));
    }
    const undo = await lastSwitch(origin).catch(()=>undefined);
    if (!live() || busy || current !== selected || !undo || !matches(undo.current,selected)) return;
    statusEl.textContent = nowIn(selected);
    await offerReturn(undo.previous,undo.current,undo.ok);
  }
  async function show(rec?:SwitchResult, known?:Known) {
    if (!live()) return;
    if (rec?.problem === 'unknown') return unknownResult(rec.until,known);
    reloadListBtn.disabled = false;
    const held = rec?.problem === 'pending' ? notKnown(rec.until,rec.current)
      : rec?.problem === 'switch_in_progress' ? 'A switch is still running, so this can change. Refresh to check.'
      : rec?.problem === 'push_in_progress' ? 'A push is still running. Refresh to check.' : '';
    if (held) {
      clearActions();
      wait();
      statusEl.textContent = held;
      current = await list.load(rec?.current,{known});
      return;
    }
    await refreshSets(rec,known);
  }
  let reloadTurn = 0;
  reloadListBtn.onclick = async () => {
    if (!live() || busy) return;
    const turn = ++reloadTurn;
    const reply = await send({do:'recover-sets',origin}).catch(()=>undefined);
    if (!live() || busy || turn !== reloadTurn) return;
    if (!reply || reply.problem === 'not_connected') return void connection();
    await show(reply.recovery,knownPair(reply.instance));
  };
  await show(recovery,knownPair(instance));
}
const moved = 'The page changed. Refresh NowSync.';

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
