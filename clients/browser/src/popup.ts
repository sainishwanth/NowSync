import type {Instance} from '../../../contracts/v1/types.js';
import {fieldsOf,isOrigin,outcomeOf} from './contract.js';
import {inspect} from './inspect.js';
import {find,values,kinds,type Field} from './lookup.js';
import type {Look} from './page.js';
import {currentDocument,inPage} from './provider.js';
import {probe} from './probe.js';
import {pickerScopes,type PickerCurrent,type SwitchResult,type SwitchTarget} from './updatesets.js';
import {lastSwitch,matches,pair,type Pair} from './set-history.js';
import {setList,deniedText,tableDenied,scopeDenied,currentHidden,type Known} from './set-list.js';
import {firstPage,shortcuts,type View} from './first-page.js';
import {action,el,make,shown} from './popup-dom.js';
import {advice,editorName,explain,moved,paletteProblem,searchNotice,searchProblem,type Outcome} from './wording.js';
const {view,arrange,focusLead} = firstPage();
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
function notice(saved:View['saved'], status:string, message = '') {
  view.saved = saved;
  el('status').textContent = status;
  el('message').textContent = (saved === 'failed' ? 'The saved copy could not be read. ' : '')+message;
  arrange();
}
async function read() {
  refresh.disabled = true;
  el('preview').hidden = true;
  el('source').textContent = '';
  for (const id of ['fact-name','scope','id','updated','revision']) el(id).textContent = '';
  view.preview = undefined;
  notice('reading','Checking…');
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    view.host = tab?.url ? new URL(tab.url).host : '';
    if (tab?.id == null || !tab.url || !/^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com\//i.test(tab.url)) {
      return notice('away','No request','Open your HTTPS ServiceNow instance in this tab, then click NowSync.');
    }
    const url = new URL(tab.url);
    const [injection] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:probe,args:[url.origin]});
    const result = injection?.result;
    if (!result || !injection.documentId) throw Error();
    const [check] = await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[injection.documentId]},func:()=>location.href});
    const [current] = await chrome.tabs.query({active:true,currentWindow:true});
    if (check?.result !== tab.url || current?.id !== tab.id || current.url !== tab.url) return notice('failed','Changed',messages.changed);
    if (result.kind === 'http') return notice('failed',`GET ${result.status}`,http[result.status] ?? 'The instance rejected the request. Check Table API availability.');
    if (result.kind === 'fields') return notice('failed',`GET ${result.status} · Fields omitted`,`The API returned the record but omitted: ${result.missing.join(', ')}. Check field access and record protection.`);
    if (result.kind === 'record' || result.kind === 'api' || result.kind === 'format') {
      const [label,message] = unusable[result.kind === 'format' ? result.subtype : result.kind];
      return notice('failed',`GET ${result.status} · ${label}`,message);
    }
    if (result.kind !== 'ok') return result.kind === 'form' ? notice('other','No request',messages.form) : notice('failed','No preview',messages[result.kind]);
    const r = result.record;
    el('fact-name').textContent = r.name+(r.active == null ? '' : r.active ? ' · Active' : ' · Inactive');
    el('id').textContent = r.id;
    el('scope').textContent = [r.scopeName,r.scope].filter(Boolean).join(' · ') || 'Unavailable';
    el('updated').textContent = [r.updated,r.author].filter(Boolean).join(' · ') || 'Unavailable';
    el('revision').textContent = r.revision || 'Unavailable';
    el('source').textContent = r.script || '(Empty script)';
    view.preview = {id:r.id,name:r.name,active:r.active,scope:[r.scopeName,r.scope].filter(Boolean).join(' · '),
      saved:r.updated && 'Saved '+r.updated+(r.author && ' by '+r.author) || r.author && 'Saved by '+r.author};
    el('preview').hidden = false;
    notice('shown','');
  } catch {
    notice('failed','Tab unavailable','Reopen NowSync on the loaded form and check extension access for this site.');
  } finally { refresh.disabled = false; }
}


const connect = el('connect') as HTMLButtonElement, open = el('open') as HTMLButtonElement;
const feedback = el('feedback');
const send = (message:object)=>chrome.runtime.sendMessage(message);
type State = Outcome & {origin?:string,editor?:string,doubleClick?:boolean,connected:boolean,look:Look,instance?:Instance,last?:Outcome,recovery?:SwitchResult};
function tell(outcome:Outcome) {
  view.program = outcome.host === 'ready' ? undefined : outcome.host;
  arrange();
  // The title and the command already say that the program is missing.
  feedback.textContent = el('main').className === 'lead-install' ? '' : explain(outcome);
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
  view.state = {origin,connected,signedOut:state.problem === 'not_signed_in',recovering:!!state.recovery,
    user:instance?.user.name,production:instance?.production,script:state.look?.record};
  if (!origin) return tell({});
  const {record,unsaved} = state.look;
  view.host = new URL(origin).host;
  connect.textContent = connected ? 'Disconnect' : 'Connect';
  el('draft').textContent = unsaved ? 'Unsaved changes stay here. NowSync opens the saved version.' : '';
  el('target').hidden = !connected;
  el('dblclick-wrap').hidden = !connected;
  dblclick.checked = state.doubleClick !== false;
  showFieldsBtn.onclick = async ()=>{
    if (tabId == null) return;
    const reply = await send({do:'toggle-fields',origin,tabId,via:'popup'}).catch(()=>undefined);
    if (!reply || reply.problem) feedback.textContent = 'Could not identify a classic form in this tab.';
  };
  const paletteBtn = el('palette-btn') as HTMLButtonElement;
  paletteBtn.hidden = !connected;
  paletteBtn.onclick = async ()=>{
    const reply = await send({do:'command-palette',origin,tabId}).catch(()=>undefined);
    // While the popup is open, it gets the keys and not the palette.
    if (reply && !reply.problem) window.close();
    else feedback.textContent = paletteProblem(reply?.problem);
  };
  editor.value = state.editor ?? '';
  label();
  offer(record?.table);
  // An earlier result can still name a problem of the local program that is over.
  const last = state.last?.host && state.last.host !== 'ready' ? undefined : state.last;
  tell(state.problem || state.host && state.host !== 'ready' ? state : last ?? state);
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
    finally {
      connect.disabled = false;
      // After Connect this button is in the settings, and the page has a new first action.
      if (!connected && el('connection').hidden) focusLead(true); else connect.focus();
    }
  };
  open.onclick = async ()=>{
    if (!record) return;
    open.disabled = true;
    feedback.textContent = 'Opening saved version…';
    try {
      tell(await send({do:'open',origin,tabId,recordId:record.id,table:record.table,field:field.value,
        editor:editor.value}));
    } catch { feedback.textContent = 'Refresh NowSync and try again.'; }
    finally { open.disabled = false; if (el('actions').hidden) focusLead(true); else open.focus(); }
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
  // A calm message needs no warning sign.
  const calm = (yes:boolean)=>statusEl.classList.toggle('calm',yes);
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
    calm(false);
    statusEl.textContent = until ? notKnown(until,known?.pair)+' Sign in first if needed.' : 'The scope or set may have changed. Sign in and refresh to check.';
    reloadListBtn.onclick = () => void connection();
  }

  async function doSwitch(target:SwitchTarget,expected?:Pair) {
    if (!live() || busy || !canEnter(target.scopeId)) return;
    setBusy(true);
    calm(true);
    statusEl.textContent = 'Switching…';
    clearActions();
    try {
      const allowScopeChange = scopes?.has(target.scopeId) ?? false;
      const res:SwitchResult = await send({do:'switch-set', origin, target, allowScopeChange, expected});
      if (mine !== switcherTurn) return;
      if (!res || res.problem === 'unknown') return unknownResult(res?.until);
      calm(!!res.ok && !res.historyFailed);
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
    for (const next of [...buttons,el('set-filter'),reloadListBtn,el('set-open')]) {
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
    calm(!rec?.historyFailed);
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
        calm(false);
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
      calm(false);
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

let setsOpen = false;
el('set-open').onclick = ()=>{
  setsOpen = !setsOpen;
  el('set-view').hidden = !setsOpen;
  el('set-open').setAttribute('aria-expanded',String(setsOpen));
};

// Search and values ask the page directly too. A new turn drops what is still on its way.
let turn = 0, watch:ReturnType<typeof setInterval>|undefined;
const text = el('text') as HTMLInputElement, search = el('search') as HTMLButtonElement;
const filter = el('filter') as HTMLInputElement, show = el('show-values') as HTMLButtonElement;
function forget() {
  clearInterval(watch);
  el('values').hidden = true;
  show.setAttribute('aria-expanded','false');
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
  let generation = 0;
  el('find').onsubmit = async event=>{
    event.preventDefault();
    const mine = turn, run = ++generation, query = text.value;
    const stale = () => mine !== turn || run !== generation;
    search.disabled = true;
    el('matches').replaceChildren();
    el('found').textContent = 'Searching…';
    let message = '';
    try {
      const found = await inPage(tabId,origin,(fetch,end)=>find(async (...args)=>{
        if (stale()) throw new Error('cancelled');
        return fetch(...args);
      },query,end));
      if (stale()) return;
      message = searchNotice(found);
      el('matches').replaceChildren(...found.matches.map(({table,id,name,scope})=>{
        const button = action('',()=>chrome.tabs.create({url:`${origin}/${table}.do?sys_id=${id}`}));
        button.replaceChildren(make('span','',...name == null ? ['Name not shown to you'] : shown(name)),' ',
          make('span','kind',kinds[table]+' · ',...scope == null ? ['Scope not shown to you'] : shown(scope)));
        return make('li','',button);
      }));
    } catch (e) { message = searchProblem(outcomeOf(e)); }
    if (stale()) return;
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
    const mine = turn, status = el('read'), shown = !el('values').hidden;
    forget();
    if (shown) return;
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
        show.setAttribute('aria-expanded','true');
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
  done.textContent = '';
  reset();
  view.page = undefined;
  arrange();
  const mine = turn;
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  const tabId = tab?.id, origin = tab?.url && new URL(tab.url).origin;
  const looked = (page:View['page'], searchable:boolean)=>{ Object.assign(view,{page,searchable});arrange(); };
  if (tabId == null || !isOrigin(origin)) return looked({servicenow:false},false);
  const instance = /^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com$/.test(origin);
  if (instance) {
    finder(tabId,origin);
    looked(undefined,true);
  }
  const page = await inspect(tabId,origin), record = page.servicenow ? page.record : undefined;
  if (mine !== turn) return;
  if (!instance && page.servicenow) finder(tabId,origin);
  if (!record) return looked({servicenow:instance || page.servicenow,newRecord:page.servicenow && page.newRecord},instance || page.servicenow);
  const {table,id} = record;
  const same = async ()=>{
    const now = await inspect(tabId,origin);
    return now.servicenow && now.record?.table === table && now.record.id === id;
  };
  const command = (button:string, run:()=>Promise<unknown>, success:string)=>{
    el(button).onclick = async ()=>{
      done.className = 'note';
      // An emptied status is read out again when the same command runs twice.
      done.textContent = '';
      if (!await same()) { done.textContent = moved; return; }
      try {
        await run();
        done.className = 'sr'; // the button itself shows it
        done.textContent = success;
        el(button).classList.toggle('copied',button !== 'open-list');
        setTimeout(()=>el(button).classList.toggle('copied',false),1200);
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
  looked({servicenow:true,record},true);
}
async function update() {
  await Promise.all([read(),commands().catch(()=>{}),connection().catch(()=>{ feedback.textContent = 'Reload the extension and try again.'; })]);
}
refresh.onclick = update;
el('again').onclick = async ()=>{
  await update();
  focusLead();
};
void shortcuts();
void update();
