import type {FieldOpenResult,Instance} from '../../../contracts/v1/types.js';
import {isOrigin,supported} from './contract.js';
import {inspect} from './inspect.js';
import type {Look} from './page.js';
import {probe} from './probe.js';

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
  too_large:'The record exceeds the size limit.'
};
type Outcome = {result?:FieldOpenResult,problem?:string,host?:string,access?:string};
type State = Outcome & {origin?:string,editor?:string,connected:boolean,look:Look,instance?:Instance,last?:Outcome};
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
  const names = supported.filter(s=>s.table === table).map(s=>s.field);
  el('fields').hidden = names.length < 2;
  if (table !== offered) field.replaceChildren(...names.map(name=>new Option(name)));
  offered = table;
}
const editor = el('editor') as HTMLSelectElement;
function label() {
  open.textContent = editor.value === 'none' ? 'Save file only' : 'Open in '+(editor.value ? editorName(editor.value) : 'editor');
}
// The keyboard shortcut uses the choice too, so the worker keeps it.
editor.onchange = async ()=>{
  label();
  try { await send({do:'editor',editor:editor.value}); }
  catch { feedback.textContent = 'Could not save this choice. Reload the extension and try again.'; }
};
async function connection() {
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  const tabId = tab?.id;
  const state:State = await send({do:'state',tabId,url:tab?.url});
  const {origin,connected,instance} = state;
  el('connection').hidden = !origin;
  if (!origin) return;
  const {record,unsaved} = state.look;
  el('instance').textContent = origin;
  connect.textContent = connected ? 'Disconnect' : 'Connect';
  el('context').textContent = instance ? [instance.user.name,'Scope '+(instance.scope?.name ?? 'unknown'),
    'Update set '+(instance.updateSet?.name ?? 'unknown'),instance.production && 'Treat as production'].filter(Boolean).join(' · ') : '';
  el('draft').textContent = unsaved ? 'Unsaved changes stay here. NowSync opens the saved version.' : '';
  el('target').hidden = !connected;
  editor.value = state.editor ?? '';
  label();
  el('actions').hidden = !connected || !record;
  offer(record?.table);
  feedback.textContent = explain(state.problem || state.host && state.host !== 'ready' ? state : state.last ?? state);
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
// The commands ask the page directly, because they have to work without the service and before Connect.
const done = el('done');
async function commands() {
  el('commands').hidden = true;
  done.textContent = '';
  const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
  const tabId = tab?.id, origin = tab?.url && new URL(tab.url).origin;
  if (tabId == null || !isOrigin(origin)) return;
  const saved = async ()=>{
    const page = await inspect(tabId,origin);
    return page.servicenow ? page.record : undefined;
  };
  const record = await saved();
  if (!record) return;
  const {table,id} = record;
  const command = (button:string, run:()=>Promise<unknown>, success:string)=>{
    el(button).onclick = async ()=>{
      // An emptied status is read out again when the same command runs twice.
      done.textContent = '';
      const now = await saved();
      if (now?.table !== table || now.id !== id) { done.textContent = 'The page changed. Refresh NowSync.'; return; }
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
  el('table').textContent = table;
  el('commands').hidden = false;
}
async function update() {
  await Promise.all([read(),commands().catch(()=>{}),connection().catch(()=>{ feedback.textContent = 'Reload the extension and try again.'; })]);
}
refresh.onclick = update;
void update();
