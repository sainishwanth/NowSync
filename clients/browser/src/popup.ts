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
  form:'Open a saved Script Include, not a list or REST API Explorer. If the form is embedded, try opening it in a new tab.',
  changed:'The form changed during the read. Refresh to check the current record.',
  network:'The request failed or redirected. Check your connection and sign-in.',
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
refresh.onclick = read;
void read();
