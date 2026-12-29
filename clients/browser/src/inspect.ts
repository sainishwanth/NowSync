import {isRecordId,supported,within} from './contract.js';
import {look,type Look} from './page.js';

// inspect makes no request. The page can change what look returns, so every part of it is checked here.
// It waits a little for a page that still loads, unless now is set.
export async function inspect(tabId:number, origin:string, now = false):Promise<Look> {
  try {
    const [item] = await within(1500,chrome.scripting.executeScript({target:{tabId},world:'MAIN',injectImmediately:now,func:look,
      args:[origin,supported.map(s=>s.table)]}),()=>[]);
    const page = item?.result, r = page?.record;
    return {servicenow:page?.servicenow === true,unsaved:page?.unsaved === true,
      ...(page?.newRecord === true && {newRecord:true}),
      ...(page?.clean === true && page.unsaved === false && {clean:true}),
      ...(r && typeof r.table === 'string' && /^[a-z0-9_]{1,80}$/.test(r.table) && isRecordId(r.id) && {record:{table:r.table,id:r.id}})};
  } catch { return {servicenow:false,unsaved:false}; }
}

// Read the browser URL and classic controls outside the page's JavaScript world.
// A dialog in a second frame is not the form selected by look().
function classicForm(origin:string) {
  if (location.origin !== origin) return;
  if (window !== window.top && (window.parent !== window.top ||
    window.frameElement?.id !== 'gsft_main' && window.frameElement?.getAttribute('name') !== 'gsft_main')) return;
  const url = new URL(location.href);
  const table = /^\/([a-z0-9_]+)\.do$/.exec(url.pathname)?.[1];
  const ids = url.searchParams.getAll('sys_id');
  const unique = window.document.querySelectorAll<HTMLInputElement>('[id="sys_uniqueValue"]');
  if (!table || ids.length > 1 || unique.length !== 1) return;
  const id = unique[0].value.toLowerCase();
  const asked = /^sys_id=([a-f0-9]{32})$/i.exec(url.searchParams.get('sysparm_query') ?? '');
  if (ids.length && ids[0] !== '-1' && ids[0].toLowerCase() !== id || asked && asked[1].toLowerCase() !== id) return;
  const labels = [...window.document.querySelectorAll('div[id^="label."]')].filter(l=>!l.id.startsWith('label.ni.'));
  if (!labels.length || labels.some(l=>!l.id.startsWith(`label.${table}.`))) return;
  // In one step: is the page read to its end, and which fields hold passwords? The type of the label or of the input tells.
  const passwords = labels.filter(l=>/^password2?$/i.test(l.getAttribute('type') ?? '')).map(l=>l.id.slice(`label.${table}.`.length));
  for (const input of window.document.querySelectorAll('input[type="password"]')) {
    const name = input.id.replace(/^sys_readonly\./,'');
    if (name.startsWith(table+'.')) passwords.push(name.slice(table.length + 1));
  }
  return {url:url.href,table,id,newUrl:ids[0] === '-1',loading:window.document.readyState === 'loading',passwords};
}

// The form can be there long before its page has loaded. Without now, a page that shows none yet gets time to load.
export async function formDocument(tabId:number, origin:string, now = false) {
  let page = await inspect(tabId,origin,true);
  if (!page.record && !page.newRecord && !now) page = await inspect(tabId,origin);
  if (!page.record && !page.newRecord) return;
  try {
    const frames = await within(1500,chrome.scripting.executeScript({target:{tabId,allFrames:true},
      injectImmediately:true,world:'ISOLATED',func:classicForm,args:[origin]}),()=>[]);
    const forms = frames.filter(f=>f.result);
    if (forms.length !== 1) return;
    const {frameId,documentId,result:form} = forms[0];
    if (!form || !documentId) return;
    if (page.record && (form.newUrl || form.table !== page.record.table || form.id !== page.record.id)) return;
    if (!page.record && !form.newUrl && new URL(form.url).searchParams.has('sys_id')) return;
    return {frameId,documentId,url:form.url,record:page.record,loading:form.loading,passwords:form.passwords};
  } catch { return; }
}
