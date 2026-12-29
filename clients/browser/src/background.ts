import type {Instance,SessionHelloParams,SessionHelloResult,FieldOpenParams,FieldOpenResult} from '../../../contracts/v1/types.js';
import {descriptor,fieldsOf,isOrigin,isRecordId,outcomeOf,Refusal,supports,within} from './contract.js';
import {formDocument,inspect} from './inspect.js';
import {find,findScripts,kinds,values} from './lookup.js';
import {commandsFor,pagePath} from './palette.js';
import type {Look} from './page.js';
import {forgetUnverified,lastUnverified,lastWrite,pendingWrite,readMarker} from './marker.js';
import {capture,identity,inPage,names,read,reviewPage,scope,update,updates} from './provider.js';
import {Session} from './session.js';
import {forgetUndo,history,lastSwitch} from './set-history.js';
import {recoverSwitch,switchUpdateSet,type SwitchResult} from './updatesets.js';
import {explain,paletteProblem,searchNotice,searchProblem} from './wording.js';

// Without a needed operation the service is too old. Without an optional one only that operation is off.
const needed = ['provider.register','provider.read','provider.identity','provider.update','provider.capture','provider.scope','provider.list','provider.updates','field.open'];
const optional = ['provider.reviewPage','provider.find'];
const editors = ['neovim','vscode','emacs'], targets = [...editors,'none'];
const permission = (origin:string) => ({origins:[origin+'/*']});

// The editor only takes the records of supported tables. Any other record is none at all here.
async function editable(tabId:number, origin:string, now = false):Promise<Look> {
  const page = await inspect(tabId,origin,now);
  return page.record && fieldsOf(page.record.table).length ? page : {servicenow:page.servicenow,unsaved:false};
}

export function start(offers = {needed,optional}) {
  const origins = new Set<string>();
  const sets = history(origins);
  const registered = new Map<string,Instance>();
  // Claim an origin before the first await. Never queue a write behind another one.
  const writing = new Map<string,'push'|'switch'>();
  // Counts the started writes and the Disconnects of each origin.
  const changes = new Map<string,number>();
  const changed = (origin:string) => { changes.set(origin,(changes.get(origin) ?? 0) + 1); };
  // unchanged returns a check for later: no write has started and no Disconnect has come since now. A new Connect hides neither.
  function unchanged(origin:string) {
    const count = changes.get(origin);
    return ()=>changes.get(origin) === count;
  }
  // begin claims the origin. Its check fails only after Disconnect, because no other write can start meanwhile.
  function begin(origin:string, kind:'push'|'switch') {
    writing.set(origin,kind);
    changed(origin);
    return unchanged(origin);
  }
  function running(origin:string):SwitchResult|undefined {
    const kind = writing.get(origin);
    return kind && {ok:false,problem:kind+'_in_progress'};
  }
  let session:Session|undefined, host = 'connecting';

  function contentScripts() {
    const matches = [...origins].map(origin => origin+'/*');
    const world = 'ISOLATED' as const;
    return [
      {id:'nowsync-form-fields', js:['form-fields.js'], matches, allFrames:true, world, runAt:'document_idle' as const},
      // Before the page's own scripts, so that the palette hears its keys first and can keep them from the page's shortcuts.
      {id:'nowsync-command-palette', js:['command-palette.js'], matches, allFrames:false, world, runAt:'document_start' as const},
    ];
  }
  async function syncContentScripts() {
    if (!chrome.scripting?.registerContentScripts) return;
    const defs = contentScripts(), ids = defs.map(script=>script.id);
    if (!origins.size) {
      await chrome.scripting.unregisterContentScripts({ids}).catch(()=>{});
      return;
    }
    const existing = await chrome.scripting.getRegisteredContentScripts({ids}).catch(()=>[]);
    const have = new Set(existing.map(script => script.id));
    const update = defs.filter(script => have.has(script.id));
    const insert = defs.filter(script => !have.has(script.id));
    if (update.length) await chrome.scripting.updateContentScripts(update).catch(()=>{});
    if (insert.length) await chrome.scripting.registerContentScripts(insert).catch(()=>{});
  }
  async function injectOpenTabs(origin:string) {
    const all = await chrome.tabs.query({url:origin+'/*'}).catch(()=>[]);
    for (const tab of all) {
      if (tab.id != null && !tab.discarded && tab.url && new URL(tab.url).origin === origin) {
        void chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:['form-fields.js'],world:'ISOLATED'}).catch(()=>{});
        void chrome.scripting.executeScript({target:{tabId:tab.id},files:['command-palette.js'],world:'ISOLATED'}).catch(()=>{});
      }
    }
  }
  async function teardownOpenTabs(origin:string) {
    const all = await chrome.tabs.query({url:origin+'/*'}).catch(()=>[]);
    for (const tab of all) {
      if (tab.id != null) {
        await chrome.tabs.sendMessage(tab.id,{do:'fields-disconnect'}).catch(()=>{});
        await chrome.tabs.sendMessage(tab.id,{do:'palette-disconnect'}).catch(()=>{});
      }
    }
  }

  let retry = 0, timer:ReturnType<typeof setTimeout>|undefined;
  let handshake:Promise<Session>|undefined;
  const refresh = async (origin:string) => register(await identity(origin));
  async function restore() {
    for (const origin of origins) {
      if (!registered.has(origin)) await refresh(origin).catch(()=>{});
      if (!session && host !== 'connecting') break;
    }
  }
  function reset() {
    clearTimeout(timer);
    registered.clear();
    session = undefined;
    handshake = undefined;
    host = 'connecting';
  }
  function connect() {
    return handshake ??= introduce();
  }
  async function introduce() {
    clearTimeout(timer);
    const current = session = new Session(chrome.runtime.connectNative('com.nowsync.host'),answer);
    void current.closed.then(reason=>{
      if (session !== current) return;
      const live = host === 'ready';
      reset();
      if (!origins.size) return;
      if (/not found|failed to start|forbidden/i.test(reason)) host = 'missing';
      else if (!live) host = 'failed';
      const delay = [1000,3000,10000][retry++];
      if (delay && host !== 'missing') timer = setTimeout(restore,delay);
    });
    const hello:SessionHelloParams = {major:1,minor:1,clientId:chrome.runtime.id,kind:'browser',
      wanted:[...offers.needed,...offers.optional].map(name => ({name,version:1}))};
    try {
      const result:SessionHelloResult = await current.call('session.hello',hello,5000);
      const lacks = (name:string) => !result.enabled.some(c=>c.name===name && c.version===1);
      if (result.major !== 1 || offers.needed.some(lacks)) throw new Refusal('unsupported');
      current.off = new Set(offers.optional.filter(lacks));
    } catch (e) {
      if (session === current) {
        reset();
        current.close();
        host = e instanceof Refusal && e.data.upgrade === 'client' ? 'extension_old'
          : ['unsupported','incompatible_major'].includes(outcomeOf(e)) ? 'service_old' : 'failed';
      }
      throw e;
    }
    retry = 0;
    host = 'ready';
    return current;
  }

  // The permission event and the popup can both finish the same Connect click.
  const registering = new Map<string,Promise<void>>();
  async function register(instance:Instance) {
    const {origin} = instance;
    const prior = registering.get(origin);
    const work = prior ? prior.catch(()=>{}).then(()=>publish(instance)) : publish(instance);
    registering.set(origin,work);
    try { await work; }
    finally { if (registering.get(origin) === work) registering.delete(origin); }
  }

  async function publish(instance:Instance) {
    const {origin} = instance;
    if (!origins.has(origin) || JSON.stringify(registered.get(origin)) === JSON.stringify(instance)) return;
    const current = await connect();
    await current.call('provider.register',instance,5000);
    if (session === current) registered.set(origin,instance);
  }

  async function answer(method:string,p:any):Promise<unknown> {
    const previous = registered.get(p.origin);
    if (!previous || !origins.has(p.origin)) throw new Refusal('provider_unavailable');
    if (method === 'provider.identity') {
      const instance = await identity(p.origin);
      void register(instance).catch(()=>{});
      return instance;
    }
    if (method === 'provider.update') {
      const field = descriptor(p.table,p.field);
      if (!field) throw new Refusal('unsupported_field');
      if (!field.writable) throw new Refusal('field_read_only');
      if (writing.has(p.origin)) throw new Refusal('provider_unavailable');
      const connected = begin(p.origin,'push');
      try {
        if (await pendingWrite(p.origin).catch(()=>true)) throw new Refusal('provider_unavailable');
        return await update(p,connected);
      } finally { writing.delete(p.origin); }
    }
    if (method === 'provider.capture') {
      if (!fieldsOf(p.table).length) throw new Refusal('unsupported_field');
      return capture(p);
    }
    if (method === 'provider.list' && !fieldsOf(p.table).length) throw new Refusal('unsupported_field');
    if (method === 'provider.read' && !p.fields.every((field:string)=>supports(p.table,field))) throw new Refusal('unsupported_field');
    const value = method === 'provider.find' ? await findScripts(p) : method === 'provider.scope' ? await scope(p) : method === 'provider.list' ? await names(p)
      : method === 'provider.updates' ? await updates(p) : method === 'provider.reviewPage' ? await reviewPage(p) : await read(p);
    if (previous.user.id !== value.userId) void identity(p.origin).then(register).catch(()=>{});
    return value;
  }

  async function open({origin,table,recordId,field=fieldsOf(table)[0],editor,tabId}:any, now = false) {
    if (!origins.has(origin)) return {problem:'not_connected'};
    if (!supports(table,field) || !isRecordId(recordId)) return {problem:'unsupported_field'};
    const page = await editable(tabId,origin,now);
    if (page.record?.id !== recordId || page.record.table !== table) return {problem:'no_record'};
    try {
      await refresh(origin);
      if (!session || !registered.has(origin)) throw new Refusal('provider_disconnected');
      const params:FieldOpenParams = {origin,table,recordId,field,...(editor && {preferredEditor:editor})};
      const result:FieldOpenResult = await session.call('field.open',params,35000);
      if (!['delivered','launched','choose','none','not_configured','not_found','no_answer'].includes(result?.route)
        || typeof result.path !== 'string' || !Array.isArray(result.choices)) throw new Refusal('invalid_reply');
      const {handle,path,revision,remoteRevision,state,remoteChanged,route,choices,production,editor:chosen,cause} = result;
      if (![handle,revision,remoteRevision].every(s=>typeof s === 'string') ||
        !['created','updated','unchanged','local_changes'].includes(state) ||
        typeof production !== 'boolean' || typeof remoteChanged !== 'boolean' ||
        !choices.every(c=>editors.includes(c)) ||
        chosen !== undefined && !editors.includes(chosen) ||
        cause !== undefined && !['disk','unsaved','no_answer'].includes(cause)) throw new Refusal('invalid_reply');
      return {result:{handle,path,revision,remoteRevision,state,remoteChanged,route,choices,production,
        ...(chosen && {editor:chosen}),...(cause && {cause})}};
    } catch (e) {
      const problem = outcomeOf(e);
      const access = e instanceof Refusal && e.data.access;
      return {problem,...(access && {access}),...(host !== 'ready' && {host})};
    }
  }
  // Empty means the default editor of the nowsync settings.
  async function chosenEditor():Promise<string> {
    const {editor} = await chrome.storage.local.get('editor');
    return targets.includes(editor as string) ? editor as string : '';
  }
  async function doubleClickEnabled():Promise<boolean> {
    const {doubleClickFields} = await chrome.storage.local.get('doubleClickFields');
    return doubleClickFields !== false;
  }

  // The page that asked for something from the palette, as the browser names it.
  type Page = {tabId:number; origin:string; documentId:string};
  async function topPage(tabId:number, origin:string, late?:()=>void):Promise<Page|undefined> {
    try {
      const [found] = await within(1500,chrome.scripting.executeScript({target:{tabId},injectImmediately:true,func:()=>location.href}),()=>{ late?.(); return []; });
      if (found?.documentId && found.result && new URL(found.result).origin === origin) return {tabId,origin,documentId:found.documentId};
    } catch { return; }
  }
  // A page can change its URL at any time. The palette itself checks that its form is still the same.
  async function samePage({tabId,origin,documentId}:Page) {
    const now = await topPage(tabId,origin);
    return origins.has(origin) && now?.documentId === documentId;
  }
  async function askingPage({tab,frameId,documentId,url}:chrome.runtime.MessageSender) {
    if (tab?.id == null || frameId !== 0 || !url) return;
    const {origin} = new URL(url);
    if (!origins.has(origin)) return;
    const page = await topPage(tab.id,origin);
    if (page?.documentId === documentId) return page;
  }
  // nameOf names one loaded form with one saved record. The palette sends it back, so an action cannot run on another one.
  type Form = NonNullable<Awaited<ReturnType<typeof formDocument>>>;
  const nameOf = ({documentId,url,record}:Form) => record && [documentId,url,record.table,record.id].join(' ');
  async function savedForm(tabId:number, origin:string) {
    const form = await formDocument(tabId,origin,true);
    return {record:form?.record,name:form && nameOf(form)};
  }
  // The message only chooses among the actions here. Its table, id and text are checked before use, and it has no URL.
  async function palette(m:any, sender:chrome.runtime.MessageSender) {
    const page = await askingPage(sender);
    if (!page) return {problem:'not_connected'};
    const {tabId,origin} = page;
    if (m.do === 'palette-query') {
      const {record,name} = await savedForm(tabId,origin);
      if (!await samePage(page)) return {dropped:true};
      return {form:name,rows:commandsFor(record && {...record,origin,editor:fieldsOf(record.table).length > 0},String(m.text))};
    }
    if (m.do === 'palette-find') {
      let answer;
      try {
        const found = await inPage(tabId,origin,(fetch,end)=>find(fetch,String(m.text),end));
        answer = {notice:searchNotice(found),matches:found.matches.map(({table,id,name,scope})=>
          ({name,scope,kind:kinds[table],open:{kind:'record',table,id}}))};
      } catch (e) { answer = {notice:searchProblem(outcomeOf(e))}; }
      return await samePage(page) ? answer : {dropped:true};
    }
    if (m.do === 'palette-open') {
      const wanted = {kind:m.kind,table:m.table,id:m.id,value:m.value,key:m.key};
      const path = pagePath(wanted) ?? pagePath(wanted,(await savedForm(tabId,origin)).record?.table);
      if (!path) return {problem:'not_allowed'};
      if (!await samePage(page)) return {dropped:true};
      await chrome.tabs.create({url:origin+path,active:m.background !== true});
      return {};
    }
    if (m.do === 'palette-fields') {
      const form = await formDocument(tabId,origin,true);
      if (!form) return {status:'Could not identify a classic form in this tab.'};
      if (nameOf(form) !== m.form) return {dropped:true};
      return await showFields(tabId,origin,form.documentId,'palette') ? {} : {status:'The fields panel did not open. Try again, or reload the page.'};
    }
    if (m.do === 'palette-editor') {
      const {record,name} = await savedForm(tabId,origin);
      if (!record || name !== m.form || !await samePage(page)) return {dropped:true};
      const last = fieldsOf(record.table).length ? await open({origin,tabId,table:record.table,recordId:record.id,editor:await chosenEditor()},true)
        : {problem:'no_record'};
      const choose = ['choose','not_found','not_configured'].includes(last.result?.route ?? '');
      return {status:explain(last)+(choose ? ' The NowSync popup has the list of editors.' : '')};
    }
    if (m.do === 'palette-lost') {
      await markPalette(tabId,'focus_taken');
      return {};
    }
    return {problem:'not_allowed'};
  }
  async function openPalette(tabId:number, origin:string, message:'toggle-palette'|'open-palette'):Promise<{problem?:string}> {
    if (!origins.has(origin)) return {problem:'not_connected'};
    let problem = 'tab_unavailable';
    const late = ()=>{ problem = 'page_busy'; };
    const page = await topPage(tabId,origin,late);
    const reply = page && await tell(tabId,origin,page.documentId,'command-palette.js',{do:message},late);
    if (reply?.palette) return {};
    return {problem:!origins.has(origin) ? 'not_connected' : reply?.problem === 'focus_taken' ? 'focus_taken' : problem};
  }
  // After the shortcut there is no page to tell it in. So the button gets a mark, and its tooltip has the reason.
  async function markPalette(tabId:number, problem?:string) {
    await chrome.action.setBadgeText({tabId,text:problem ? '!' : ''});
    await chrome.action.setTitle({tabId,title:problem ? 'NowSync: '+paletteProblem(problem) : 'NowSync'});
  }
  // tell starts the script first, because the registered one can be missing or still wait for the page. A second copy ends itself.
  // The other script hears the message too, so only the right answer means that it worked.
  async function tell(tabId:number, origin:string, documentId:string, file:string, message:object, late?:()=>void) {
    try {
      await within(1500,chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},files:[file],world:'ISOLATED',
        injectImmediately:true}),()=>{ late?.(); throw new Refusal('tab_unavailable'); });
      if (origins.has(origin)) return await chrome.tabs.sendMessage(tabId,message,{documentId});
    } catch { return; }
  }
  async function handleContentMessage(m:any, sender:chrome.runtime.MessageSender) {
    if (typeof m?.do === 'string' && m.do.startsWith('palette-')) return palette(m,sender);
    if (m?.do !== 'form-fields') return {problem:'not_allowed'};
    const tabId = sender.tab?.id;
    if (tabId == null || !sender.url) return {problem:'not_connected'};
    let origin:string, tabOrigin:string;
    try {
      origin = new URL(sender.url).origin;
      tabOrigin = new URL(sender.tab?.url ?? '').origin;
    } catch { return {problem:'not_connected'}; }
    if (!isOrigin(origin) || origin !== tabOrigin || !origins.has(origin)) return {problem:'not_connected'};
    // A page that is not read to its end can still get a password field, so it gets no values.
    const current = async () => {
      const form = await formDocument(tabId,origin);
      if (form && !form.loading && form.frameId === sender.frameId && form.documentId === sender.documentId) return form;
    };
    const form = await current();
    if (!form) return {problem:'no_record'};
    const {record} = form;
    if (!record) return {unsaved:true};
    const passwords = new Set<string>([...form.passwords,...(Array.isArray(m.passwords) ? m.passwords : [])]);
    const fields = await inPage(tabId,origin,fetch=>values(fetch,record.table,record.id,origin,passwords));
    const after = await current();
    if (!origins.has(origin) || after?.record?.table !== record.table || after.record.id !== record.id) return {problem:'no_record'};
    // The form can add a password field during the read.
    return {record,fields:fields.map(field=>after.passwords.includes(field.name) ? {name:field.name,hidden:true} : field),readAt:Date.now()};
  }
  const showFields = async (tabId:number,origin:string,documentId:string,via:'keyboard'|'popup'|'palette') =>
    (await tell(tabId,origin,documentId,'form-fields.js',{do:'toggle-fields',via}))?.fields === true;
  async function toggleFields(tabId:number,origin:string,via:'keyboard'|'popup') {
    const form = await formDocument(tabId,origin);
    return form && await showFields(tabId,origin,form.documentId,via) ? {} : {problem:'no_record'};
  }
  // Without a saved Undo there is none. An older one would lead somewhere else.
  async function remember(origin:string,res:SwitchResult,same:()=>boolean) {
    try { await sets.remember(origin,res,same); }
    catch {
      res.historyFailed = true;
      await forgetUndo(origin).catch(()=>{});
    }
  }
  // Two popups can ask at once. Both get the same answer, so neither takes the other's read for a switch.
  const recovering = new Map<string,Promise<SwitchResult|undefined>>();
  function recovery(origin:string) {
    const work = recovering.get(origin) ?? recover(origin).finally(()=>recovering.delete(origin));
    recovering.set(origin,work);
    return work;
  }
  async function recover(origin:string):Promise<SwitchResult|undefined> {
    const same = unchanged(origin);
    const marker = running(origin) ? undefined : await readMarker(origin);
    const active = running(origin);
    if (active) return active;
    if (marker) {
      writing.set(origin,'switch');
      try {
        // Only a switch can make Undo wrong. A late push does not change the selection.
        if (marker.phase !== 'push') await forgetUndo(origin);
        const res = await recoverSwitch(origin,lastWrite);
        if (res && !res.problem) await remember(origin,res,same);
        if (res) return res;
      }
      finally { writing.delete(origin); }
    }
    // The unverified record blocks nothing, so a write can start during this read. Then the result is out of date:
    // the record stays for the next check, and the popup asks once more.
    const res = await recoverSwitch(origin,lastUnverified);
    if (res && !res.problem) await remember(origin,res,same);
    if (!same()) return running(origin) ?? {ok:false,problem:'overtaken'};
    if (res?.problem) return res;
    await forgetUnverified(origin);
    return res;
  }
  async function handle(m:any) {
    if (m.do === 'editor') {
      await chrome.storage.local.set({editor:targets.includes(m.editor) ? m.editor : ''});
      return {};
    }
    if (m.do === 'double-click') {
      await chrome.storage.local.set({doubleClickFields:m.enabled !== false});
      return {};
    }
    if (m.do === 'state') {
      if (!m.url) return {};
      const origin = new URL(m.url).origin;
      if (!isOrigin(origin)) return {};
      const page = await editable(m.tabId,origin);
      const connected = origins.has(origin);
      if (!connected && !page.servicenow && !origin.endsWith('.service-now.com')) return {};
      await chrome.action.setBadgeText({tabId:m.tabId,text:''});
      await chrome.action.setTitle({tabId:m.tabId,title:'NowSync'});
      const saved = (await chrome.storage.session.get(origin))[origin] as {tabId:number,id?:string,last:unknown}|undefined;
      const last = saved?.tabId === m.tabId && saved?.id === page.record?.id ? saved?.last : undefined;
      const state = {origin,connected,look:page,last,editor:await chosenEditor(),doubleClick:await doubleClickEnabled(),
        recovery:connected ? await recovery(origin) : undefined};
      if (!connected) {
        if (new URL(m.url).pathname === '/login.do') return {...state,problem:'not_signed_in'};
        return state;
      }
      let instance;
      try {
        instance = await identity(origin);
        await register(instance);
        return {...state,instance,host};
      } catch (e) { return {...state,instance,host:instance ? host : undefined,problem:outcomeOf(e)}; }
    }
    const {origin} = m;
    if (!isOrigin(origin)) return {};
    if (m.do === 'open') {
      const last = await open(m);
      await chrome.storage.session.set({[origin]:{tabId:m.tabId,id:m.recordId,last}});
      return last;
    }
    if (m.do === 'toggle-fields') {
      if (!origins.has(origin) || typeof m.tabId !== 'number') return {problem:'not_connected'};
      return toggleFields(m.tabId,origin,m.via === 'keyboard' ? 'keyboard' : 'popup');
    }
    if (m.do === 'command-palette') return openPalette(m.tabId,origin,'open-palette');
    if (m.do === 'pin-set') return sets.pin(origin,m.item);
    if (m.do === 'prune-sets' && Array.isArray(m.closed)) return sets.prune(origin,m.closed);
    if (m.do === 'recover-sets') {
      if (!origins.has(origin)) return {problem:'not_connected'};
      const found = await recovery(origin);
      // Without access to the picker the popup shows the set of this instance. So read it for this click.
      return {recovery:found,instance:await identity(origin).catch(()=>undefined)};
    }
    if (m.do === 'switch-set') {
      if (!origins.has(origin)) return {ok:false,problem:'not_connected'};
      const active = running(origin);
      if (active) return active;
      // Even a new Connect must not let a disconnected switch go on.
      const connected = begin(origin,'switch');
      try {
        const until = await pendingWrite(origin);
        if (until) return {ok:false,problem:'pending',until};
        const undo = m.expected && await lastSwitch(origin);
        if (m.expected && (!undo || undo.current.sys_id !== m.expected.sys_id || undo.current.scope !== m.expected.scope
          || undo.previous.sys_id !== m.target.id || undo.previous.scope !== m.target.scopeId)) {
          return {ok:false,reason:'changed'};
        }
        const res = await switchUpdateSet(origin,m.target,m.allowScopeChange,undo?.current,connected);
        // The previous set is gone or has moved, or the selection changed. This Undo can never work.
        if (undo && res.reason) await forgetUndo(origin).catch(()=>{});
        // A storage failure cannot change the verified result of a write.
        await remember(origin,res,connected);
        // Re-register the instance so the service sees the new update set and scope.
        await refresh(origin).catch(()=>{});
        return res;
      } finally { writing.delete(origin); }
    }
    if (m.do === 'expect') {
      await chrome.storage.session.set({expected:origin});
    }
    if (m.do === 'disconnect') {
      await forget(origin);
      await chrome.permissions.remove(permission(origin));
    }
    if (m.do === 'connect' && await chrome.permissions.contains(permission(origin))) {
      await chrome.storage.session.remove('expected');
      if (!origins.size) await chrome.alarms.create('reconnect',{periodInMinutes:1});
      origins.add(origin);
      await chrome.storage.local.set({origins:[...origins]});
      await syncContentScripts();
      void injectOpenTabs(origin);
      await register(await identity(origin));
    }
    return {};
  }
  // v1 has no unregister. Closing the port withdraws all registrations.
  async function forget(origin:string) {
    if (!origins.delete(origin)) return;
    changed(origin);
    await sets.forget(origin);
    await chrome.storage.session.remove(origin);
    session?.close();
    reset();
    await chrome.storage.local.set({origins:[...origins]});
    await syncContentScripts();
    await teardownOpenTabs(origin);
    if (!origins.size) await chrome.alarms.clear('reconnect');
    else await restore();
  }
  const ready = chrome.storage.local.get('origins').then(async saved=>{
    for (const origin of Array.isArray(saved.origins) ? saved.origins : []) {
      if (!isOrigin(origin)) continue;
      if (await chrome.permissions.contains(permission(origin))) origins.add(origin);
      else {
        await sets.forget(origin);
        await chrome.storage.session.remove(origin);
      }
    }
    // Revocation can wake a stopped worker. Its in-memory set never contained the lost origin.
    if (Array.isArray(saved.origins) && saved.origins.length !== origins.size) {
      await chrome.storage.local.set({origins:[...origins]});
    }
    await syncContentScripts();
    if (origins.size) {
      for (const origin of origins) void injectOpenTabs(origin);
      await chrome.alarms.create('reconnect',{periodInMinutes:1});
      await restore();
    } else await chrome.alarms.clear('reconnect');
  });
  chrome.alarms.onAlarm.addListener(a=>{ if (a.name === 'reconnect') void ready.then(restore); });
  chrome.runtime.onInstalled.addListener(()=>{ void ready; });
  chrome.runtime.onStartup.addListener(()=>{ void ready; });
  chrome.permissions.onAdded.addListener(async p=>{
    await ready;
    const {expected} = await chrome.storage.session.get('expected');
    if (expected && p.origins?.includes(expected+'/*')) await handle({do:'connect',origin:expected}).catch(()=>{});
  });
  chrome.permissions.onRemoved.addListener(async ()=>{
    await ready;
    for (const origin of origins) if (!await chrome.permissions.contains(permission(origin))) await forget(origin);
  });
  chrome.tabs.onUpdated.addListener(async (_,change,tab)=>{
    if (change.status !== 'complete' || !tab.url) return;
    await ready;
    const origin = new URL(tab.url).origin;
    if (origins.has(origin) && !registered.has(origin)) await refresh(origin).catch(()=>{});
  });
  chrome.commands.onCommand.addListener(async (command,tab)=>{
    if (!tab?.url || tab.id == null) return;
    await ready;
    const origin = new URL(tab.url).origin, tabId = tab.id;
    if (!isOrigin(origin)) return;
    if (command === 'show-fields') {
      if (!origins.has(origin)) return;
      await toggleFields(tabId,origin,'keyboard');
      return;
    }
    if (command === 'command-palette') {
      const {problem} = await openPalette(tabId,origin,'toggle-palette');
      return markPalette(tabId,problem);
    }
    if (command !== 'open-in-editor') return;
    const {record,unsaved} = await editable(tabId,origin);
    const last = record ? await open({origin,tabId,table:record.table,recordId:record.id,editor:await chosenEditor()}) : {problem:'no_record'};
    await chrome.storage.session.set({[origin]:{tabId,id:record?.id,last}});
    const ok = last.result && ['delivered','launched','none'].includes(last.result.route);
    await chrome.action.setBadgeText({tabId,text:ok && !unsaved ? '' : '!'});
  });
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if (sender.id !== chrome.runtime.id) return;
    const run = ():Promise<unknown> => sender.tab != null ? handleContentMessage(m,sender) : handle(m);
    ready.then(run).then(reply,e=>reply({problem:outcomeOf(e)}));
    return true;
  });
}
