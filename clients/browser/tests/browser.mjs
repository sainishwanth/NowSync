import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {Instance,ids,origin,token} from './instance.mjs';
import {popupStates} from './popup-states.mjs';
import {supported} from '../dist/contract.js';

// /tmp is a link on macOS, and the service prints real paths.
const root=realpathSync(mkdtempSync(resolve(process.env.TMPDIR || '/tmp','ns-')));
const bin=resolve(root,'nowsync'), profile=resolve(root,'profile'), extension=resolve(root,'extension');
const extensionId='fkkjlbnipecgbggiglbjmjhidjjemmgp';
const env={...process.env,NOWSYNC_ROOT:root,GOPROXY:'off'};
function cli(...args) {
  const r=spawnSync(bin,args,{env,encoding:'utf8',timeout:10000,stdio:args[0]==='host'?'ignore':'pipe'});
  if(r.error || r.status==null) throw Error('CLI unavailable '+(r.error?.code ?? r.signal));
  return r;
}
// Without a display the headless browser cannot reach the clipboard of the person who runs this.
const {DISPLAY,WAYLAND_DISPLAY,...hidden}=env;
let browser;
try {
 const build=spawnSync('go',['build','-o',bin,'../../cmd/nowsync'],{env,stdio:'ignore'});
 assert.equal(build.status,0,'build native host');
 for(const name of ['chrome','chromium','brave']) {
   const install=cli('host','install','--browser',name,'--extension-id',extensionId,'--json');
   assert.equal(install.status,0,'install host');
   if(name==='chromium') cpSync(resolve(root,'browsers/chromium/NativeMessagingHosts/com.nowsync.host.json'),resolve(profile,'NativeMessagingHosts/com.nowsync.host.json'));
 }
 // Headless Chrome has no interactive site permission dialog. Pregrant just the fake
 // site in a disposable copy. popup.test.mjs verifies the permission request itself.
 cpSync(resolve('dist'),extension,{recursive:true});
 const manifestPath=resolve(extension,'manifest.json');
 const manifest=JSON.parse(readFileSync(manifestPath));
 manifest.host_permissions=[origin+'/*'];
 delete manifest.optional_host_permissions;
 writeFileSync(manifestPath,JSON.stringify(manifest));
 browser = await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',executablePath:process.env.BROWSER_PATH,
  env:{...hidden,HOME:root,XDG_CONFIG_HOME:resolve(root,'browsers'),CHROME_CONFIG_HOME:resolve(root,'browsers')},
  ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
 const cdp = await browser.browser().newBrowserCDPSession();
 const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
 console.log('Loaded build',browser.browser()?.version(),id);
 const ctx = browser;
 const tab = ctx.pages()[0];

 const {targetId} = (await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.type==='tab');
 assert.equal(id,extensionId);
 const sys_id=ids.record, remote=new Instance();
 for (const {table} of supported) remote.tables[table] ??= [];
 let integration=false;
 const form='/sys_script_include.do?sys_id='+sys_id;
 const queried='/sys_script_include.do?sysparm_query=name=Greeting', missing='/sys_script_include.do?sysparm_query=name=Missing';
 const source='// Saved version\nfunction welcome() {\n  return "<b>Hello</b>";\n}';
 const calls=[];
 let status=200, reply;
 await ctx.route('**/*',async route=>{
   const req=route.request(), u=new URL(req.url());
   if(u.origin!==origin) return route.abort();
   if(u.pathname.startsWith('/api/')) {
     const credential=req.headers()['x-usertoken'];
     calls.push([req.method(),u.pathname,credential===token]);
     if(integration) {
       const {status,body,type}=remote.reply(u.pathname+u.search,credential??'',req.method(),req.postData()??undefined);
       return route.fulfill({status,body,contentType:type});
     }
     if(reply) return route.fulfill(reply);
     return route.fulfill({status,json:{result:{sys_id,name:'Welcome',active:'true',script:source,sys_scope:'global',sys_mod_count:'7',sys_updated_by:'demo',sys_updated_on:'2026-01-01 12:00:00'}}});
   }
   const inner={'/classic':form,'/classic-query':queried,'/classic-form':'/incident.do?sys_id='+sys_id}[u.pathname];
   if (u.pathname === '/incident.do') {
     const formHtml = `<!doctype html><html><body><script>window.g_ck="${token}";window.g_form={getTableName:()=>"incident",getUniqueValue:()=>"${sys_id}",isNewRecord:()=>false};</script>`
       + `<input type="hidden" id="sys_uniqueValue" value="${sys_id}">`
       + `<div id="element.incident.short_description" class="form-group"><div id="label.incident.short_description"><label for="incident.short_description">Short description</label></div><input id="incident.short_description" value="Printer jam"></div>`
       + `<div id="element.incident.caller_id" class="form-group"><div id="label.incident.caller_id"><label for="incident.caller_id">Caller</label></div><input id="incident.caller_id" value="${ids.user}"><input id="sys_display.incident.caller_id" value="Dev Example"></div>`
       + `<div id="element.incident.active" class="form-group"><div id="label.incident.active"><label for="incident.active">Active</label></div><label id="label.ni.incident.active">Active checkbox</label><input id="incident.active" value="true"></div>`
       + `<div id="element.incident.caller_id.email" class="form-group"><div id="label.incident.caller_id.email"><label for="incident.caller_id.email">Caller email</label></div><input id="sys_readonly.incident.caller_id.email" value="dev@example.com"></div>`
       + `<div id="empty-area" style="height:80px">Empty form area</div></body></html>`;
     return route.fulfill({contentType:'text/html',body:formHtml});
   }
   // A query link shows the form without its ID in the URL. When nothing matches, it shows a new form.
   const loaded=u.searchParams.has('sysparm_query')?`<script>window.g_form={getTableName:()=>"sys_script_include",
     getUniqueValue:()=>"${sys_id}",isNewRecord:()=>${u.search.includes('Missing')}}</script>`:'';
   return route.fulfill({contentType:'text/html',body:inner?`<div><template shadowrootmode="open"><iframe id="gsft_main" src="${inner}" style="width:1000px;height:700px;border:0"></iframe></template></div>`:`<script>window.g_ck="${token}"</script>${loaded}<textarea>Unsaved</textarea>`});
 });
 await tab.goto(origin+'/classic');
 await cdp.send('Extensions.triggerAction',{id,targetId});
 const pause=()=>new Promise(resolve=>setTimeout(resolve,75));
 async function until(fn){
   for(let i=0;i<75;i++){const value=await fn();if(value)return value;await pause()}
   throw Error('Timed out waiting for popup: '+JSON.stringify(calls));
 }
 const findPopup=async()=> (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/popup.html`);
 const attach=async target=>(await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false})).sessionId;
 const popup=await until(findPopup);
 let sessionId=await attach(popup);
 let seq=0;
 function send(method,params){
   const id=++seq, late=Error(method); // made here, so that it names the caller
   return new Promise((resolve,reject)=>{
     const listener=e=>{
       if(e.sessionId!==sessionId)return;
       const msg=JSON.parse(e.message); if(msg.id!==id)return;
       clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',listener);
       if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
     };
     const timer=setTimeout(()=>reject(late),4000);
     cdp.on('Target.receivedMessageFromTarget',listener);
     cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(reject);
   });
 }
 const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,userGesture:true})).result.value;
 const ready=()=>until(()=>evaluate(`!document.querySelector('#refresh')?.disabled && document.querySelector('#status')?.textContent !== 'Checking…' && document.body?.innerText`));
 // Before Connect the title belongs to Connect. The name of the record is with its saved source.
 const previewed=async()=>await evaluate('!document.querySelector("#preview").hidden && document.querySelector("#preview>summary").checkVisibility() && document.querySelector("#fact-name").textContent')==='Welcome · Active';
 const opened=await ready();
 assert.ok(await previewed());
 assert.match(opened,/Saved source/);
 assert.doesNotMatch(opened,/GET|could not be read/,'a success needs no code');
 assert.ok(await evaluate('document.querySelector("pre").textContent')===source,'literal preview');
 assert.equal(await evaluate('document.querySelector("pre").childElementCount'),0);
 assert.deepEqual(calls,[['GET','/api/now/table/sys_script_include/'+sys_id,true]]);
 if(process.env.SCREENSHOT){const {writeFileSync}=await import('node:fs');writeFileSync(process.env.SCREENSHOT,Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'))}
 status=403;
 await evaluate('document.querySelector("button").click()');
 assert.match(await ready(),/GET 403/);
 assert.equal(await evaluate('document.querySelector("pre").textContent'),'');
 assert.equal(calls.length,2);
 const cases=[
   [{json:{error:{message:'No Record found',detail:'fixture-secret'},status:'failure'}},/GET 200 · Record unavailable/,/not found or is not visible/],
   [{json:{error:{message:'fixture-secret',detail:'fixture-secret'},status:'failure'}},/GET 200 · API error/,/reported an error/],
   [{json:{result:{sys_id,name:'fixture-secret'}}},/GET 200 · Fields omitted/,/omitted: script\./],
   [{contentType:'text/html',body:'<title>fixture-secret</title>'},/GET 200 · HTML page/,/sign-in page/],
   [{json:{unexpected:'fixture-secret'}},/GET 200 · Unexpected response/,/matching JSON record/],
 ];
 for(const [next,label,message] of cases){
   reply=next;
   await evaluate('document.querySelector("button").click()');
   const text=await ready();
   assert.match(text,label);assert.match(text,message);assert.doesNotMatch(text,/fixture-secret/);
   assert.equal(await evaluate('document.querySelector("#preview").hidden'),true);
   assert.equal(await evaluate('document.querySelector("pre").textContent'),'');
 }
 assert.equal(calls.length,2+cases.length);
 reply=undefined;status=200;
 await evaluate('document.querySelector("button").click()');
 await ready();
 assert.equal(await evaluate('document.querySelector("#status").textContent'),'','the failure is gone');
 assert.ok(await previewed());
 assert.ok(await evaluate('document.querySelector("pre").textContent')===source,'literal preview');
 // List page: a new toolbar click must explain itself without calling the API.
 const before=calls.length;
 await cdp.send('Target.closeTarget',{targetId:popup.targetId});
 await until(async()=>!(await findPopup()));
 await tab.goto(origin+'/sys_script_include_list.do');
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 assert.match(await ready(),/not a list/);
 assert.equal(await evaluate('document.querySelector("#status").textContent'),'No request');
 assert.equal(await evaluate('document.querySelector("#preview").hidden'),true);
 assert.equal(await evaluate('document.querySelector("#commands").hidden'),true,'a list has no record commands');
 await until(()=>evaluate('document.activeElement.id==="text"')); // ready to type
 assert.equal(calls.length,before);
 console.log('PASS: toolbar, shadow frame, GET, literal preview, refresh, 403, 200 diagnostics, recovery, stale-source clearing and list page');
 async function closePopup() {
   const target=await findPopup();
   // Opening a tab may have closed it already.
   if(target) await cdp.send('Target.closeTarget',{targetId:target.targetId}).catch(()=>{});
   await until(async()=>!(await findPopup()));
 }
 async function show(path) {
   await closePopup();
   await tab.bringToFront();
   await tab.goto(origin+path);
   await cdp.send('Extensions.triggerAction',{id,targetId});
   sessionId=await attach(await until(findPopup));
   await send('Emulation.setFocusEmulationEnabled',{enabled:true});
   return ready();
 }
 // A new form has an ID too, but there is no such record.
 assert.match(await show(missing),/No request/);
 assert.equal(await evaluate('document.querySelector("#commands").hidden'),true,'a new form has no record commands');
 assert.equal(calls.length,before);
 for(const path of [queried,'/classic-query']) {
   calls.length=0;
   await show(path);
   assert.ok(await previewed(),path);
   assert.deepEqual(calls,[['GET','/api/now/table/sys_script_include/'+sys_id,true]]);
   await until(()=>evaluate('!document.querySelector("#commands").hidden'));
 }
 // Nothing is connected yet, so the commands work without the service. A screen reader finds them by name.
 const {nodes}=await send('Accessibility.getFullAXTree',{});
 const named=role=>nodes.filter(n=>!n.ignored && n.role?.value===role).map(n=>n.name?.value);
 for(const name of ['Copy sys_id','Copy link','Copy encoded query','Open list of sys_script_include in a new tab']) assert.ok(named('button').includes(name),name);
 assert.ok(named('region').some(name=>/^record commands$/i.test(name)),'the group has a name: '+JSON.stringify(named('region')));
 const key=async(name,code,more={})=>{
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code:name,windowsVirtualKeyCode:code,...more});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code:name,windowsVirtualKeyCode:code});
 };
 async function reach(button) {
   await evaluate('document.activeElement.blur()');
   for(let i=0;i<40 && await evaluate('document.activeElement.id')!==button;i++) await key('Tab',9);
   assert.equal(await evaluate('document.activeElement.id'),button,'reached with the Tab key');
 }
 async function press(button) {
   await reach(button);
   await key('Enter',13,{text:'\r'});
 }
 // Pasting needs no clipboard permission, so this also shows that copying needs none.
 async function pasted() {
   await evaluate('document.body.append(Object.assign(document.createElement("textarea"),{id:"pasted"}));document.querySelector("#pasted").focus()');
   await key('v',86,{modifiers:2,commands:['paste']});
   const text=await evaluate('document.querySelector("#pasted").value');
   await evaluate('document.querySelector("#pasted").remove()');
   return text;
 }
 for(const [button,text] of [['copy-id',sys_id],['copy-link',origin+form],['copy-query','sys_id='+sys_id]]) {
   await press(button);
   await until(()=>evaluate('/copied/.test(document.querySelector("#done").textContent)'));
   assert.equal(await pasted(),text,button);
 }
 const opening=ctx.waitForEvent('page',{timeout:5000});
 await reach('open-list');
 // The new tab closes the popup, so nothing may be left to answer this key.
 void send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'}).catch(()=>{});
 const list=await opening;
 await list.waitForURL(origin+'/sys_script_include_list.do');
 assert.equal(calls.length,1,'no command calls the API');
 await list.close();
 // Search and values, with the keyboard, still without the service.
 integration=true;
 remote.tables.sys_script=[{sys_id:ids.other,name:'Greeting <b>rule</b>',sys_class_name:'sys_script',sys_scope:'global','sys_scope.scope':'global'}];
 Object.assign(remote.record,{sys_class_name:'sys_script_include',description:'',note:'a\u202eb <i>'});
 await show('/classic');
 await until(()=>evaluate('!document.querySelector("#commands").hidden'));
 await until(()=>evaluate('document.activeElement.id==="connect"')); // the first action of a record
 await reach('text');
 calls.length=remote.calls.length=0;
 await send('Input.insertText',{text:'reeting'});
 assert.equal(calls.length,0,'typing sends nothing');
 await key('Enter',13,{text:'\r'});
 await until(()=>evaluate('document.querySelectorAll("#matches button").length===2'));
 assert.equal(calls.length,18,'16 script tables and two user checks');
 const userPath='/api/now/table/sys_user';
 assert.equal(calls[0][1],userPath);
 assert.equal(calls.at(-1)[1],userPath);
 assert.deepEqual(calls.slice(1,-1).map(c=>c[1]).sort(),[...new Set(supported.map(s=>'/api/now/table/'+s.table))].sort());
 assert.ok(calls.every(([method,,signed])=>method==='GET' && signed));
 assert.ok(!remote.calls.some(c=>/script[,&]|%2Cscript/.test(new URL(c,origin).searchParams.get('sysparm_fields')+'&')),'no script text');
 assert.equal(await evaluate('document.querySelectorAll("#matches b").length'),0);
 assert.ok(await evaluate(`(()=>{const list=document.querySelector('#matches').getBoundingClientRect(),row=document.querySelector('#matches button').getBoundingClientRect();return row.left-list.left>=4 && list.right-row.right>=4})()`),'the focus ring of a result is not cut off');
 assert.match(await evaluate('document.querySelectorAll("#matches button")[1].textContent'),/^Greeting <b>rule<\/b> Business rule · global$/);
 const names=async role=>(await send('Accessibility.getFullAXTree',{})).nodes.filter(n=>!n.ignored && n.role?.value===role).map(n=>n.name?.value);
 assert.ok((await names('textbox')).includes('Find a script'));
 assert.ok((await names('button')).some(n=>/Greeting Script Include · x_acme_app/.test(n)));
 if(process.env.SCREENSHOT) writeFileSync(process.env.SCREENSHOT+'.find.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
 calls.length=0;
 await press('show-values');
 await until(()=>evaluate('!document.querySelector("#values").hidden'));
 assert.deepEqual(calls.map(c=>c[1]),['/api/now/table/sys_user','/api/now/table/sys_script_include/'+sys_id,'/api/now/table/sys_user']);
 const cell=(name,what)=>evaluate(`[...document.querySelectorAll('#rows li')].find(r=>r.querySelector('b').textContent===${JSON.stringify(name)}).${what}`);
 assert.equal(await cell('description','querySelector(".value").textContent'),'(empty)');
 assert.equal(await cell('note','querySelector(".value").textContent'),'a<U+202E>b <i>');
 assert.ok((await names('button')).includes('Copy value of note'));
 if(process.env.SCREENSHOT) writeFileSync(process.env.SCREENSHOT+'.values.png',Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
 await press('filter');
 await send('Input.insertText',{text:'NOTE'});
 assert.equal(await evaluate('[...document.querySelectorAll("#rows li")].filter(r=>!r.hidden).length'),1);
 for(let i=0;i<2;i++) await key('Tab',9);
 assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'Copy value of note');
 await key('Enter',13,{text:'\r'});
 await until(()=>evaluate('/value copied/.test(document.querySelector("#read").textContent)'));
 assert.equal(await pasted(),remote.record.note,'exact stored value');
 assert.equal(calls.length,3,'filter and copy send nothing');
 // The page moves on while the values are on screen.
 await tab.goto(origin+'/sys_script_include_list.do');
 await until(()=>evaluate('document.querySelector("#values").hidden && !document.querySelector("#rows li")'));
 await show('/classic');
 await until(()=>evaluate('document.activeElement.id==="connect"'));
 await reach('text');
 await send('Input.insertText',{text:'rule'});
 await key('Enter',13,{text:'\r'});
 await until(()=>evaluate('document.querySelectorAll("#matches button").length===1'));
 const finding=ctx.waitForEvent('page',{timeout:5000});
 for(let i=0;i<2;i++) await key('Tab',9);
 assert.match(await evaluate('document.activeElement.textContent'),/^Greeting <b>rule/);
 // The new tab closes the popup, so nothing is left to answer this key.
 void send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'}).catch(()=>{});
 const script=await finding;
 await script.waitForURL(origin+'/sys_script.do?sys_id='+ids.other);
 await script.close();
 integration=false;
 console.log('PASS: find a script and open its form, show, filter, copy and clear stored values');
 await closePopup();
 await tab.bringToFront();
 console.log('PASS: query links, new form, and the record commands with keyboard and accessible names');
 integration=true;
 await tab.goto(origin+'/classic');
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Connect' && !document.querySelector('#connection').hidden"));
 await evaluate("document.querySelector('#connect').click()");
 await until(()=>evaluate("document.querySelector('#set-current').textContent==='Greeting work · Acme App' && !document.querySelector('#actions').hidden"));
 async function open(expected) {
   await evaluate("document.querySelector('#editor').value='none';document.querySelector('#editor').onchange();document.querySelector('#open').click()");
   await until(()=>evaluate("!document.querySelector('#open').disabled"));
   assert.ok(expected.test(await evaluate("document.querySelector('#feedback').textContent")),'open result '+expected);
 }
 await open(/File only/);
 const file=await evaluate("document.querySelector('#feedback').textContent.split('File only. ').at(-1)");
 assert.ok(file.startsWith(resolve(root,'workspace')+'/'));
 assert.ok(readFileSync(file).equals(Buffer.from(remote.record.script)),'exact CRLF, Unicode and no trailing newline');
 // The review of the update set, from the command line through the service and this browser to the page and back.
 // Not with cli(): it would stop this process, which also answers for the instance.
 const row=(sys_id,update_set,more)=>({sys_id,name:'sys_script_include_'+ids.record,type:'Script Include',target_name:'Greeting',action:'INSERT_OR_UPDATE',update_set,
   application:ids.scope,'application.name':'Acme App',replace_on_upgrade:'false',sys_updated_by:'dev.example',sys_updated_on:'2026-01-02 03:04:05',payload:'fixture-secret',...more});
 remote.tables.sys_update_xml=[row('a'.repeat(32),ids.set),row('b'.repeat(32),ids.set,{name:'sys_dictionary_x_acme_app_text',type:'Dictionary',target_name:'Text',action:'DELETE'}),
   row('c'.repeat(32),ids.other,{'update_set.name':'Other work','update_set.state':'in progress','update_set.application':'global','update_set.application.name':'Global',sys_updated_by:'other.example'})];
 calls.length=0;
 const review=(await promisify(execFile)(bin,['review',origin],{env,timeout:20000})).stdout;
 for(const part of ['Update set: Greeting work (in progress), application Acme App','Entries: 2; hidden from you: 0','1 entry has the action DELETE.','1 entry names no single record',
   'in Other work, application Global, changed by other.example on 2026-01-02 03:04:05 UTC','\nDictionary (1)\n','\nScript Include (1)\n']) assert.ok(review.includes(part),part+' in\n'+review);
 assert.ok(calls.length>0 && calls.every(([method])=>method==='GET'),'the review only reads');
 assert.ok(!remote.calls.some(c=>/payload/.test(c)),'the review asks for no payload');
 console.log('PASS review of the update set through the command line');
 // A developer without an administrator role usually gets this answer.
 remote.denied.add('sys_update_set');remote.denied.add('sys_update_xml');
 const refused=await promisify(execFile)(bin,['review',origin],{env,timeout:20000}).then(()=>assert.fail('a denied review succeeded'),e=>e);
 assert.equal(refused.code,9);
 assert.match(refused.stderr,/your account may not read update sets on this instance; this usually needs an administrator role/);
 remote.denied.clear();
 console.log('PASS review without access to update sets');
 remote.signedIn=false;
 await open(/Sign in/);
 remote.signedIn=true;
 remote.denied.add('sys_script_include');
 await open(/Access denied/);
 remote.denied.clear();
 remote.hidden.add('sys_script_include.script');
 await open(/hid this field/);
 remote.hidden.clear();
 const doctor=()=>JSON.parse(cli('doctor','--json').stdout);
 const pid=doctor().service.pid;
 assert.ok(Number.isInteger(pid) && pid>1);
 process.kill(pid,'SIGKILL');
 await until(()=>{
   const report=doctor();
   return report.service.pid!==pid && report.browsers.some(b=>b.instances.some(i=>i.instance.origin===origin));
 });
 await open(/File only/);

 // Feature A (form fields on classic form inside shadow-root iframe#gsft_main) and Feature B (cross-scope update set switch)
 remote.tables.incident=[{
   sys_id,short_description:'Printer jam',caller_id:ids.user,active:'true',description:'',notes:'a^b',extra_field:'not on form'
 }];
 remote.shown['incident.caller_id']='Dev Example';
 remote.links['incident.caller_id']=`${origin}/api/now/table/sys_user/${ids.user}`;
 const globalDef='7'.repeat(32), globalWork='8'.repeat(32);
 remote.tables.sys_update_set.push(
   {sys_id:globalDef,name:'Default',state:'in progress',is_default:'true',application:'global','application.name':'Global','application.scope':'global',sys_updated_on:'2026-01-01 00:00:00'},
   {sys_id:globalWork,name:'Global work',state:'in progress',is_default:'false',application:'global','application.name':'Global','application.scope':'global',parent:globalDef,'parent.name':'Default',sys_updated_on:'2026-01-03 04:05:06'}
 );
 await closePopup();
 await tab.setViewportSize({width:1020,height:760});
 await tab.bringToFront();
 await tab.goto(origin+'/classic-form');
 const formFrame=await until(async()=>tab.frames().find(f=>f.url().includes('/incident.do')));
 // Create an unsaved change on the form before double-clicking.
 await formFrame.fill('[id="incident.short_description"]','Edited printer');
 // Untrusted synthetic dblclick must do nothing.
 await formFrame.evaluate(()=>document.getElementById('empty-area').dispatchEvent(new MouseEvent('dblclick',{bubbles:true})));
 await pause();
 assert.equal(await formFrame.locator('[data-nowsync-panel]').count(),0,'untrusted dblclick ignored');
 // Real trusted double-click on empty area opens panel and decorates labels (ignoring label.ni.*).
 await formFrame.locator('#empty-area').dblclick();
 await until(async()=>(await formFrame.locator('[data-nowsync-panel]').count())===1);
 assert.equal(await formFrame.locator('[data-nowsync-badge]').count(),4,'four form labels decorated, checkbox label.ni ignored');
 assert.equal(await formFrame.evaluate(()=>document.querySelector('[data-nowsync-panel]').shadowRoot),null,'closed shadow root');
 // Inspect accessible tree of the form iframe via CDP to verify panel content, changed value, and reference link.
 const tabCdp=await ctx.newCDPSession(tab);
 await tabCdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
 const {frameTree}=await tabCdp.send('Page.getFrameTree');
 const iframeId=frameTree.childFrames?.find(f=>f.frame.url.includes('/incident.do'))?.frame.id;
 const axText=async()=>{
   const {nodes}=await tabCdp.send('Accessibility.getFullAXTree',iframeId?{frameId:iframeId}:{});
   return nodes.filter(n=>!n.ignored).map(n=>n.name?.value).filter(Boolean);
 };
 await until(async()=>(await axText()).some(t=>t.includes('Printer jam')));
 const axNames=await axText();
 assert.ok(axNames.includes('Record fields'),'panel region labelled');
 assert.ok(axNames.some(t=>t.includes('Printer jam')),'stored value shown');
 const staticText=(await tabCdp.send('Accessibility.getFullAXTree',{frameId:iframeId})).nodes
   .filter(n=>n.role?.value==='StaticText').map(n=>n.name?.value).join(' ');
 assert.match(staticText,/Form \(unsaved\):\s*Edited printer/,'unsaved form value shown');
 assert.ok(axNames.includes('Open sys_user'),'reference link shown for same-origin link');
 assert.ok(!axNames.some(t=>t.startsWith('Copy query notes')),'encoded query omitted when value has ^');
 // Click a label badge to copy column name (Playwright pierces closed shadow root? No — use real mouse click at badge bounding box).
 const badgeBox=await formFrame.locator('[data-nowsync-badge]').first().boundingBox();
 assert.ok(badgeBox,'badge visible');
 await tab.mouse.click(badgeBox.x+badgeBox.width/2,badgeBox.y+badgeBox.height/2);
 await until(async()=>(await axText()).some(t=>/short_description copied\./.test(t)));
 await formFrame.locator('[id="incident.short_description"]').focus();
 await tab.keyboard.press('Control+a');
 await tab.keyboard.press('Control+v');
 assert.equal(await formFrame.locator('[id="incident.short_description"]').inputValue(),'short_description','badge clipboard text');
 // Escape closes the panel and removes label badges.
 await tab.keyboard.press('Escape');
 await until(async()=>(await formFrame.locator('[data-nowsync-panel]').count())===0 && (await formFrame.locator('[data-nowsync-badge]').count())===0);

 // The panel on a large record: 350 fields, six of them scripts of 100 KB.
 const script100=i=>('// script '+i+' example\r\nreturn "<b>λ</b>";\r\n').repeat(3000).slice(0,102400)+'needle';
 const small=remote.tables.incident[0], large={...small};
 for(let i=0;i<6;i++) large['u_script_'+i]=script100(i);
 for(let i=0;Object.keys(large).length<350;i++) large['u_field_'+i]='Value '+i+(i%3?'':' example');
 remote.tables.incident=[large];
 const big=await ctx.newPage();
 await big.setViewportSize({width:1000,height:760});
 const bigCdp=await ctx.newCDPSession(big);
 // Only the debugger can look into the closed shadow root.
 async function panelNode(marker) {
   const {root}=await bigCdp.send('DOM.getDocument',{depth:-1,pierce:true});
   const find=node=>node.attributes?.includes(marker) ? node.shadowRoots[0]
     : (node.children ?? []).map(find).find(Boolean);
   return find(root);
 }
 async function inShadow(marker,fn,...args) {
   const node=await panelNode(marker);
   if(!node) return;
   const {object}=await bigCdp.send('DOM.resolveNode',{backendNodeId:node.backendNodeId});
   const {result,exceptionDetails}=await bigCdp.send('Runtime.callFunctionOn',{objectId:object.objectId,returnByValue:true,
     functionDeclaration:fn.toString(),arguments:args.map(value=>({value}))});
   assert.ok(!exceptionDetails,exceptionDetails?.exception?.description);
   return result.value;
 }
 const inPanel=(fn,...args)=>inShadow('data-nowsync-panel',fn,...args), inBadge=(fn,...args)=>inShadow('data-nowsync-badge',fn,...args);
 const look=function(selector){const s=getComputedStyle(this.querySelector(selector));return [s.backgroundColor,s.color,s.webkitTextFillColor]};
 const drawn=async selector=>{
   const [x,y,width,height]=await inPanel(function(selector){const b=this.querySelector(selector).getBoundingClientRect();return [b.x-4,b.y-4,b.width+8,Math.min(b.height+8,200)]},selector);
   return (await big.screenshot({clip:{x,y:Math.max(y,0),width,height}})).toString('base64');
 };
 const visibleRows=()=>inPanel(function(){return [...this.querySelectorAll('li')].filter(li=>li.checkVisibility()).length});
 async function pressPanel(name) {
   const [x,y]=await inPanel(function(name){
     const button=[...this.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===name && b.checkVisibility());
     button.scrollIntoView({block:'center'});
     const box=button.getBoundingClientRect();
     return [box.x+box.width/2,box.y+box.height/2];
   },name);
   await big.mouse.click(x,y);
 }
 await big.goto(origin+'/incident.do?sys_id='+sys_id);
 await big.locator('#empty-area').dblclick();
 // 350 fields of the record and the dot-walked one of the form.
 await until(async()=>await visibleRows()===351);
 // Time from a key to the picture that shows its result.
 await inPanel(function(){this.querySelector('input').focus()});
 await big.evaluate(()=>{
   window.times=[];
   addEventListener('keydown',()=>{
     const start=performance.now(), channel=new MessageChannel();
     channel.port1.onmessage=()=>times.push(Math.round(performance.now()-start));
     requestAnimationFrame(()=>channel.port2.postMessage(0));
   });
 });
 let typed=0;
 for(const letter of ['e','x','a','m','p','l','e','Backspace','Backspace']) {
   await big.keyboard.press(letter);
   typed++;
   await until(()=>big.evaluate(n=>times.length===n,typed));
 }
 const times=(await big.evaluate(()=>times)).sort((a,b)=>a-b);
 console.log('Filter key to picture, 350 fields, ms:',times.join(' '));
 assert.ok(times[times.length>>1]<50,'filter keys are quick');
 const typeFilter=async text=>{await inPanel(function(){this.querySelector('input').select()});await big.keyboard.insertText(text)};
 await typeFilter('needle');
 assert.equal(await visibleRows(),6,'the filter reads the hidden end of long values');
 const textLength=()=>inPanel(function(){return this.querySelector('ul').textContent.length});
 assert.ok(await textLength()<60000,'long values are shortened');
 await pressPanel('Copy value of u_script_3');
 await until(()=>inPanel(function(){return /u_script_3 copied/.test(this.textContent)}));
 await big.evaluate(()=>{const area=document.createElement('textarea');area.id='pasted';document.body.append(area);area.focus();
   area.onpaste=e=>{window.pasted=e.clipboardData.getData('text/plain')}});
 await big.keyboard.press('Control+v');
 assert.ok(await big.evaluate(()=>window.pasted)===large.u_script_3,'copy gives the full value');
 await pressPanel('Show all of u_script_3');
 assert.ok(await textLength()>100000);
 await pressPanel('Show less of u_script_3');
 assert.ok(await textLength()<60000);
 // Resize with the mouse and with the keyboard.
 const edge=()=>inPanel(function(){const e=this.querySelector('[role=separator]');return [e.getBoundingClientRect().x,Number(e.getAttribute('aria-valuenow'))]});
 assert.deepEqual(await edge(),[620,380]);
 await big.mouse.move(624,400);await big.mouse.down();await big.mouse.move(524,300,{steps:4});await big.mouse.up();
 assert.deepEqual(await edge(),[520,480]);
 await big.keyboard.press('ArrowLeft');
 assert.deepEqual(await edge(),[500,500],'dragging leaves the focus on the edge');
 await big.keyboard.press('End');
 assert.deepEqual(await edge(),[100,900]);
 await big.setViewportSize({width:800,height:760});
 await until(async()=>(await edge())[1]===720);
 await big.keyboard.press('Home');
 assert.deepEqual(await edge(),[520,280]);
 const {nodes:bigNodes}=await bigCdp.send('Accessibility.getFullAXTree');
 assert.equal(bigNodes.find(n=>n.name?.value==='Resize fields panel')?.role?.value,'separator');
 // A label that the form adds later gets its mark with Refresh, once. The keyboard focus stays on the button.
 await typeFilter('');
 await big.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<div id="label.incident.u_field_1"><label><span class="read_only label_description" aria-label="Read Only"></span><a target="_blank"><span class="label-text">Late label</span><span class="sr-only">Opens in new tab</span></a></label></div>'));
 // High contrast removes backgrounds. The keyboard focus must still differ from the state without it.
 // The picture counts, because computed styles do not tell what these colours replace.
 await big.mouse.move(5,5);
 await bigCdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
 await big.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
 for(const place of ['[role=separator]','[aria-pressed=true]']) {
   await inPanel(function(){this.querySelector('input').focus()});
   const before=await drawn(place);
   await inPanel(function(place){this.querySelector(place).focus()},place);
   assert.ok(await inPanel(function(place){return this.querySelector(place).matches(':focus-visible')},place),place);
   const after=await drawn(place);
   assert.notEqual(after,before,'focus shows in forced colors: '+place);
 }
 await big.emulateMedia({forcedColors:'none',reducedMotion:'no-preference'});
 await inPanel(function(){[...this.querySelectorAll('button')].find(b=>b.textContent==='Refresh').focus()});
 for(let i=0;i<2;i++) {
   await big.keyboard.press('Enter');
   await until(()=>inPanel(function(){return /Late label/.test(this.textContent) && /read at/.test(this.textContent)}));
 }
 assert.equal(await big.locator('[data-nowsync-badge]').count(),5);
 assert.equal(await inPanel(function(){return /Opens in new tab/.test(this.textContent)}),false);
 assert.equal(await inPanel(function(){return this.activeElement?.textContent}),'Refresh');
 // A new record: names only, and no request.
 calls.length=0;
 await big.goto(origin+'/incident.do?sys_id=-1');
 await big.locator('#empty-area').dblclick();
 await until(async()=>await visibleRows()===4);
 assert.deepEqual(await inPanel(function(){return [...new Set([...this.querySelectorAll('button')].filter(b=>b.checkVisibility()).map(b=>b.textContent))]}),
   ['Refresh','Close','Copy column']);
 // Each surface has the light look on its own, also where the page turns its text white.
 await big.addStyleTag({content:'body,label{-webkit-text-fill-color:#fff}'});
 assert.deepEqual(await inPanel(look,'aside'),['rgb(243, 245, 246)','rgb(20, 33, 43)','rgb(20, 33, 43)']);
 assert.deepEqual(await inBadge(look,'button'),['rgb(220, 240, 234)','rgb(8, 112, 90)','rgb(8, 112, 90)']);
 assert.equal(await inPanel(function(){
   const title=this.querySelector('.title'), old=title.textContent, body=this.querySelector('.body');
   title.textContent='x_'+'w'.repeat(60);
   const fits=body.scrollWidth<=body.clientWidth;
   title.textContent=old;
   return fits;
 }),true,'a long table name wraps');
 assert.equal(calls.filter(call=>call[1].includes('/incident')).length,0);
 await big.close();
 remote.tables.incident=[small];
 console.log('PASS fields panel: quick filter, long values, resizing, late labels and new records');

 // Feature B: open popup and switch update set across scopes (Acme App -> Global).
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("!document.querySelector('#switcher').hidden && [...document.querySelectorAll('#set-list li')].some(li=>li.textContent.includes('Global work') && li.textContent.includes('Switch to Global and this set'))"));
 const shots=process.env.SWITCHER_SHOTS;
 async function picture(name) {
   if (!shots) return;
   assert.equal(await evaluate('document.body.offsetWidth'),360);
   for (const value of ['light','dark']) {
     await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value}]});
     await pause();
     const width=await evaluate(`[innerWidth,document.documentElement.scrollWidth,document.body.scrollWidth,...[...document.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth && e.clientWidth).map(e=>[e.id,e.tagName,e.scrollWidth,e.clientWidth])]`);
     assert.ok(await evaluate('document.body.scrollWidth<=360 && document.querySelector("#set-results").scrollWidth<=document.querySelector("#set-results").clientWidth'),JSON.stringify(width));
     const image=await send('Page.captureScreenshot',{format:'png'});
     writeFileSync(resolve(shots,`${name}-${value}.png`),Buffer.from(image.data,'base64'));
   }
 }
 assert.ok(await evaluate(`[...document.querySelectorAll('#set-note,#set-status,#set-current,#set-warning')].every(e=>e.role==='status' && e.getAttribute('aria-live')==='polite')`));
 await evaluate("document.querySelector('#set-open').click()");
 assert.equal(await evaluate("document.querySelector('#set-view').checkVisibility()"),true,'the list opens from the row of the current set');
 await picture('normal');
 if (shots) {
   remote.tables.sys_update_set[0].is_default='true';
   await evaluate("document.querySelector('#set-reload-list').click()");
   await until(()=>evaluate("document.querySelector('#set-warning').textContent.startsWith('Default:')"));
   await picture('default');
   remote.tables.sys_update_set[0].is_default='false';
   remote.unavailableScopes.add('global');
   await evaluate("document.querySelector('#refresh').click()");
   await until(()=>evaluate("!!document.querySelector('.set-denied')"));
   await picture('denied');
   remote.unavailableScopes.clear();
   await evaluate("document.querySelector('#refresh').click()");
   await until(()=>evaluate("document.querySelector('#set-list').textContent.includes('Switch to Global')"));
 }
 await evaluate(`(()=>{const b=[...document.querySelectorAll('#set-list li')].find(li=>li.textContent.includes('Global work')).querySelectorAll('button')[1];b.focus();b.click()})()`);
 await until(()=>evaluate("document.querySelector('#set-status').textContent.startsWith('Now in Global work, Global.')"));
 // The pressed button is gone. The focus goes on to the way back, as soon as the list is ready.
 await until(()=>evaluate("document.activeElement.getAttribute('aria-label')==='Undo: back to Greeting work, Acme App'"));
 assert.equal(await evaluate("document.querySelector('#set-current').textContent"),'Global work · Global');
 assert.ok(await evaluate("[...document.querySelectorAll('#set-actions button')].some(b=>b.textContent==='Undo')"),'Undo offered');
 assert.ok(await evaluate("[...document.querySelectorAll('#set-actions button')].some(b=>b.textContent==='Reload active tab')"),'Reload offered');
 assert.match(await evaluate("document.querySelector('#set-status').textContent"),/keep the old scope until they are reloaded/);

 assert.doesNotMatch(await evaluate("document.querySelector('header').innerText+document.querySelector('#context').innerText"),/Read only|No request|Greeting work|Acme App/);
 await until(()=>evaluate("document.querySelector('#set-quick').textContent.includes('Global work')"));
 await picture('switched');
 await closePopup();
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("document.querySelector('#set-actions')?.innerText.includes('Undo')"));
 if (shots) {
   remote.before=(path,method)=>{ if (method==='PUT') remote.signedIn=false; };
   await evaluate("document.querySelector('#set-actions button').click()");
   await until(()=>evaluate("document.querySelector('#set-status').innerText.includes('may have changed')"));
   await picture('unknown');
   remote.signedIn=true;
   remote.before=()=>{};
 }
 // Disconnect tears down form-fields content script so double-click no longer opens the panel.
 await evaluate("document.querySelector('#connect').click()");
 await until(()=>evaluate("document.querySelector('#connect').textContent==='Connect'"));
 await closePopup();
 await tab.bringToFront();
 await formFrame.locator('#empty-area').dblclick();
 await pause();
 await pause();
 assert.equal(await formFrame.locator('[data-nowsync-panel]').count(),0,'double-click does nothing after disconnect');
 console.log('PASS form fields (shadow iframe, double-click, copy, changed value, Escape, disconnect) and cross-scope update set switch');

 // Reconnect for the existing closed-tab native host check.
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Connect' && !document.querySelector('#connection').hidden"));
 await evaluate("document.querySelector('#connect').click()");
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Disconnect'"));
 await closePopup();

 // Browser settings can withhold even the pregranted site. Use a new tab without activeTab.
 const fresh=await ctx.newPage();
 await fresh.goto(origin+'/incident.do?sys_id='+sys_id);
 await fresh.locator('#empty-area').dblclick();
 await until(async()=>await fresh.locator('[data-nowsync-panel]').count()===1);
 const loadedPanel=async()=>{
   const ax=await freshCdp.send('Accessibility.getFullAXTree');
   return ax.nodes.some(n=>n.role?.value==='StaticText' && n.name?.value==='Printer jam' && ax.nodes.some(m=>m.name?.value==='Copy value of caller_id'));
 };
 const freshCdp=await ctx.newCDPSession(fresh);
 await until(loadedPanel);
 const activeWorker=()=>ctx.serviceWorkers().find(w=>w.url().includes(id));
 const settings=await ctx.newPage();
 await settings.goto('chrome://extensions/');
 const oldWorker=activeWorker();
 await oldWorker.evaluate(()=>{
   globalThis.beforeReload=true;
 });
 const reloaded=await cdp.send('Extensions.loadUnpacked',{path:extension});
 assert.equal(reloaded.id,id);
 await fresh.bringToFront();
 await until(async()=>await fresh.locator('[data-nowsync-panel],[data-nowsync-badge]').count()===0);
 // Playwright can reuse its Worker object. Check the execution context instead.
 await until(()=>activeWorker()?.evaluate(()=>!globalThis.beforeReload && !!chrome.runtime.id).catch(()=>false));
 await fresh.locator('#empty-area').dblclick();
 await until(loadedPanel);
 assert.equal(await fresh.locator('[data-nowsync-panel]').count(),1);
 assert.equal(await fresh.locator('[data-nowsync-badge]').count(),4);
 const access=hostAccess=>settings.evaluate(({id,hostAccess})=>chrome.developerPrivate.updateExtensionConfiguration({extensionId:id,hostAccess}),{id,hostAccess});
 const worker=activeWorker();
 const granted=()=>worker.evaluate(origin=>chrome.permissions.contains({origins:[origin+'/*']}),origin);
 assert.equal(await granted(),true);
 await access('ON_CLICK');
 await until(async()=>!await granted());
 const found=await worker.evaluate(async origin=>(await chrome.tabs.query({url:origin+'/*'})).map(t=>t.url),origin);
 assert.ok(!found.includes(fresh.url()),'revoked tab is no longer visible by URL');
 await fresh.bringToFront();
 await until(async()=>await fresh.locator('[data-nowsync-panel],[data-nowsync-badge]').count()===0);
 await fresh.locator('#empty-area').dblclick();await pause();
 assert.equal(await fresh.locator('[data-nowsync-panel]').count(),0);
 await access('ON_ALL_SITES');
 await until(granted);
 await fresh.close();
 await tab.bringToFront();
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Connect' && !document.querySelector('#connection').hidden"));
 await evaluate("document.querySelector('#connect').click()");
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Disconnect'"));
 console.log('PASS extension reload and site access removed while panel open');

 // The command palette. Each click and each shortcut is sent once, because the first one has to work.
 const palettes=()=>tab.locator('[data-nowsync-palette]').count();
 const opens=()=>until(async()=>await palettes()===1);
 const closes=()=>until(async()=>await palettes()===0);
 async function clickPalette() {
   // The element is missing while the popup loads. Only false means that the user can see the button.
   await until(()=>evaluate("document.querySelector('#palette-btn')?.hidden===false"));
   await evaluate("document.querySelector('#palette-btn').click()");
   await opens();
   await until(async()=>!(await findPopup()));
 }
 async function openPalette() {
   await tab.bringToFront();
   await cdp.send('Extensions.triggerAction',{id,targetId});
   sessionId=await attach(await until(findPopup));
   await clickPalette();
 }
 // The debugger cannot press a browser shortcut, so the worker gets its event.
 const shortcut=(name='command-palette')=>activeWorker().evaluate(async ({origin,name})=>{
   const [current]=await chrome.tabs.query({active:true,url:origin+'/*'});
   chrome.commands.onCommand.dispatch(name,current);
 },{origin,name});
 const pageCdp=await ctx.newCDPSession(tab);
 await pageCdp.send('Emulation.setFocusEmulationEnabled',{enabled:true});
 async function inPalette(fn,marker='data-nowsync-palette') {
   const {root}=await pageCdp.send('DOM.getDocument',{depth:-1,pierce:true});
   const find=node=>node.attributes?.includes(marker) ? node.shadowRoots[0] : [...node.children ?? [],...node.contentDocument ? [node.contentDocument] : []].map(find).find(Boolean);
   const node=find(root);
   if(!node) return;
   const {object}=await pageCdp.send('DOM.resolveNode',{backendNodeId:node.backendNodeId});
   const {result,exceptionDetails}=await pageCdp.send('Runtime.callFunctionOn',{objectId:object.objectId,returnByValue:true,functionDeclaration:fn.toString()});
   assert.ok(!exceptionDetails,exceptionDetails?.exception?.description);
   return result.value;
 }
 const paletteRows=async()=>await inPalette(function(){return [...this.querySelectorAll('[role=option]')].map(row=>row.textContent)}) ?? [];
 const paletteStatus=()=>inPalette(function(){return this.querySelector('[role=status]').textContent});
 // A tab in the background can start to load before Playwright serves it, so this asks the browser for its URL.
 async function opensTab(keys,path,active) {
   const opened=ctx.waitForEvent('page',{timeout:8000});
   await tab.keyboard.press(keys);
   const page=await opened;
   const found=await until(()=>activeWorker().evaluate(async url=>(await chrome.tabs.query({})).find(t=>(t.pendingUrl || t.url)===url),origin+path));
   assert.equal(found.active,active,path);
   await closes();
   await page.close();
 }
 async function shot(name) {
   if(!process.env.PALETTE_SHOTS) return;
   const image=await pageCdp.send('Page.captureScreenshot',{format:'png'});
   writeFileSync(resolve(process.env.PALETTE_SHOTS,name+'.png'),Buffer.from(image.data,'base64'));
 }

 // Right after Connect, in the page that was already open.
 await clickPalette();
 await shortcut();
 await closes();
 // A page that still loads, with the popup and with the shortcut.
 let finish;
 await ctx.route('**/slow.js',async route=>{await new Promise(resolve=>{finish=resolve});await route.fulfill({contentType:'text/javascript',body:''})});
 await ctx.route('**/slow.do',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body><p>Loading</p><script src="/slow.js"></script></body>'}));
 for(const open of [openPalette,shortcut]) {
   await tab.goto(origin+'/slow.do',{waitUntil:'commit'});
   await tab.locator('p').waitFor();
   await open();
   await opens();
   assert.equal(await tab.evaluate(()=>document.readyState),'loading');
   finish();
   await tab.waitForLoadState();
   await tab.keyboard.press('Escape');
   await closes();
 }
 // Right after an extension update, in a page that was already open and had the palette on screen.
 await tab.goto(origin+'/classic-form');
 await shortcut();
 await opens();
 await activeWorker().evaluate(()=>{globalThis.beforeReload=true});
 await cdp.send('Extensions.loadUnpacked',{path:extension});
 await until(()=>activeWorker()?.evaluate(()=>!globalThis.beforeReload && !!chrome.runtime.id).catch(()=>false));
 await closes();
 await shortcut();
 await opens();
 await tab.keyboard.press('Escape');
 await closes();
 console.log('PASS command palette: the first click or shortcut after Connect, during loading and after an extension update');

 // Keyboard only, over the classic form inside the shell.
 await tab.setViewportSize({width:1100,height:800});
 await tab.goto(origin+'/classic-form');
 await tab.evaluate(()=>{document.documentElement.style.background='#f4f7fb'});
 const paletteFrame=await until(async()=>tab.frames().find(f=>f.url().includes('/incident.do')));
 const inForm=paletteFrame.locator('[id="incident.short_description"]');
 await inForm.fill('');
 await openPalette();
 await until(async()=>(await paletteRows())[0]==='Copy sys_id');
 assert.equal(await paletteFrame.locator('[data-nowsync-palette]').count(),0,'only in the top page');
 const paletteNodes=(await pageCdp.send('Accessibility.getFullAXTree')).nodes.filter(n=>!n.ignored);
 for(const [role,name] of [['dialog','Command palette'],['combobox','Command'],['listbox','Commands'],['group','This record'],['option','Copy sys_id']])
   assert.ok(paletteNodes.some(n=>n.role?.value===role && n.name?.value===name),role+' '+name);
 await shot('light-form');
 calls.length=0;
 await tab.keyboard.press('Enter');
 await until(async()=>await paletteStatus()==='Copied');
 await closes();
 await tab.keyboard.press('Control+v');
 assert.equal(await inForm.inputValue(),sys_id,'the copied sys_id, pasted where the focus was');
 await openPalette();
 // The keys come faster than the answers. Enter still means the text on screen.
 await tab.keyboard.type('show fields');
 await tab.keyboard.press('Enter');
 await until(async()=>await paletteFrame.locator('[data-nowsync-panel]').count()===1);
 await closes();
 assert.ok(await paletteFrame.evaluate(()=>document.activeElement.hasAttribute('data-nowsync-panel')),'the keyboard goes on in the panel');
 await tab.keyboard.press('Escape');
 await until(async()=>await paletteFrame.locator('[data-nowsync-panel]').count()===0);
 assert.equal(await paletteFrame.evaluate(()=>document.activeElement.id),'incident.short_description','the panel gives the focus back');

 // A script form with the parts that identify a classic form.
 await ctx.route('**'+form.replace('?','\\?'),route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body><script>window.g_ck="${token}";
   window.g_form={getTableName:()=>"sys_script_include",getUniqueValue:()=>"${sys_id}",isNewRecord:()=>false}</script>
   <input type="hidden" id="sys_uniqueValue" value="${sys_id}"><div id="label.sys_script_include.script"><label>Script</label></div></body>`}));
 await tab.goto(origin+form);
 await openPalette();
 await tab.keyboard.type('open in editor');
 await tab.keyboard.press('Enter');
 await until(async()=>/^File only\. .*Greeting/.test(await paletteStatus()));
 await tab.keyboard.press('Escape');
 await closes();

 // A page without a form.
 await tab.goto(origin+'/sys_script_include_list.do');
 await tab.evaluate(()=>{
   document.documentElement.style.background=document.body.style.background='#10141c';
   document.body.insertAdjacentHTML('beforeend','<button id="below" style="position:fixed;left:20px;top:300px" onclick="window.pressed=true">Delete</button>');
   window.heard=[];
   for(const type of ['keydown','keypress','keyup']) document.addEventListener(type,e=>heard.push(e.key),true);
 });
 calls.length=0;
 await openPalette();
 await until(async()=>(await paletteRows()).length>0);
 assert.ok(!(await paletteRows()).includes('Copy sys_id'),'no record commands');
 assert.deepEqual(await inPalette(function(){
   const color=(selector,name)=>getComputedStyle(this.querySelector(selector))[name];
   return [color('.box','backgroundColor'),color('.box','color'),color('[aria-selected=true]','backgroundColor'),color('[aria-selected=true]','color')];
 }),['rgb(255, 255, 255)','rgb(20, 33, 43)','rgb(8, 112, 90)','rgb(255, 255, 255)']);
 const footer=await inPalette(function(){const box=this.querySelector('footer').getBoundingClientRect();return [box.x+20,box.y+box.height/2]});
 await tab.mouse.click(...footer);
 await tab.keyboard.type('system log');
 await until(async()=>(await paletteRows())[0]==='System log');
 assert.deepEqual(await tab.evaluate(()=>heard),[],'the page has no shortcut for these keys');
 await shot('dark-commands');
 await tab.mouse.click(40,310);
 await closes();
 assert.equal(await tab.evaluate(()=>window.pressed),undefined,'the click that closes does nothing else');
 await openPalette();
 await tab.keyboard.type('system log');
 await opensTab('Enter','/syslog_list.do',true);

 await openPalette();
 await tab.keyboard.type('Greeting');
 await until(async()=>(await paletteRows()).at(-1)==='Search scripts for "Greeting"');
 assert.equal(calls.filter(call=>supported.some(s=>call[1].endsWith('/'+s.table))).length,0,'nothing is searched before Enter');
 await tab.keyboard.press('Enter');
 await until(async()=>await paletteStatus()==='2 scripts.');
 assert.deepEqual(await paletteRows(),['Greeting Script Include · x_acme_app','Greeting <b>rule</b> Business rule · global']);
 await shot('results');
 await tab.setViewportSize({width:400,height:400});
 assert.ok(await inPalette(function(){
   const box=this.querySelector('[role=dialog]').getBoundingClientRect(), list=this.querySelector('[role=listbox]');
   return box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight && list.scrollHeight<=list.clientHeight && list.scrollWidth<=list.clientWidth;
 }),'fits 800 by 800 at 200 % zoom');
 await shot('narrow');
 await tab.setViewportSize({width:1100,height:800});
 await tab.keyboard.press('ArrowDown');
 await opensTab('Control+Enter','/sys_script.do?sys_id='+ids.other,false);
 console.log('PASS command palette: keyboard, focus, copy, fields, editor, list page, script search and outside click');

// The form in the frame goes away while the palette is open.
const typedText=()=>inPalette(function(){return this.querySelector('input').value});
await tab.bringToFront();
await tab.goto(origin+'/classic-form');
await shortcut();
await until(async()=>(await paletteRows())[0]==='Copy sys_id');
await tab.frames().find(f=>f.url().includes('/incident.do')).goto(origin+'/syslog_list.do');
await closes();

// A page that listens on the window before anything else, takes the focus, and keeps it in its own dialog.
await ctx.route('**/greedy.do',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><head><script>
  window.heard=[];for(const type of ['keydown','keypress','keyup']) window.addEventListener(type,e=>heard.push(e.key),true);
  document.addEventListener('focusin',e=>{if(e.target.id!=='own') document.querySelector('#own').focus()});
  </script></head><body><input id="own"><input id="other"><iframe srcdoc="<input>"></iframe></body>`}));
await tab.goto(origin+'/greedy.do');
await shortcut();
await until(async()=>(await paletteRows()).length>0);
await tab.keyboard.type('sys');
await tab.evaluate(()=>document.querySelector('#own').focus());
await tab.keyboard.type('tem');
await tab.evaluate(()=>document.querySelector('iframe').contentDocument.querySelector('input').focus());
await tab.keyboard.type(' lo');
await tab.evaluate(()=>document.activeElement.blur());
await tab.keyboard.type('g');
assert.equal(await typedText(),'system log','the box keeps the focus');
assert.deepEqual(await tab.evaluate(()=>[heard,document.querySelector('#own').value,document.querySelector('iframe').contentDocument.querySelector('input').value]),[[],'','']);
// A field that never gives up the focus cannot hang the page. It gets the keyboard, and the button says why.
const reason=()=>activeWorker().evaluate(async origin=>{
  const [{id:tabId}]=await chrome.tabs.query({active:true,url:origin+'/*'});
  return await chrome.action.getBadgeText({tabId})+await chrome.action.getTitle({tabId});
},origin);
const paletteRefused=()=>until(async()=>/^!NowSync: This page keeps the keyboard/.test(await reason()));
await tab.evaluate(()=>{const own=document.querySelector('#own');own.onblur=()=>own.focus();own.focus()});
await closes();
await paletteRefused();
await shortcut();
await paletteRefused();
assert.equal(await palettes(),0);

// The page's own modal dialog makes everything else inert, before and after the palette opens.
const serve=(path,body)=>ctx.route('**'+path,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body>'+body+'</body>'}));
await serve('/dialog.do','<dialog><input id="own"></dialog>');
await tab.goto(origin+'/dialog.do');
await tab.evaluate(()=>document.querySelector('dialog').showModal());
await shortcut();
await paletteRefused();
assert.equal(await palettes(),0);
await tab.keyboard.type('sys');
assert.equal(await tab.evaluate(()=>document.querySelector('#own').value),'sys');
await tab.evaluate(()=>document.querySelector('dialog').close());
await shortcut();
await opens();
assert.equal(await reason(),'NowSync');
await tab.evaluate(()=>document.querySelector('dialog').showModal());
await closes();
await paletteRefused();

// The page replaces its body. The next shortcut opens a new palette, and the page has its Escape back.
await serve('/boot.do','<p>Loading</p>');
await tab.goto(origin+'/boot.do');
await shortcut();
await opens();
await tab.evaluate(()=>{document.body.innerHTML='<input id="own">';window.heard=[];document.addEventListener('keydown',e=>heard.push(e.key))});
await tab.keyboard.press('Escape');
assert.deepEqual(await tab.evaluate(()=>heard),['Escape']);
await shortcut();
await opens();
await tab.keyboard.press('Escape');
await closes();

// Only the URL of the shell changes. The palette stays, with its text.
await serve('/polar.do*',`<iframe id="gsft_main" src="/incident.do?sys_id=${sys_id}" style="width:900px;height:600px"></iframe>`);
await tab.goto(origin+'/polar.do');
await shortcut();
await until(async()=>(await paletteRows())[0]==='Copy sys_id');
await tab.keyboard.type('co');
await tab.evaluate(()=>history.replaceState(null,'','/polar.do?target=incident'));
await new Promise(resolve=>setTimeout(resolve,700));
await tab.evaluate(()=>{location.hash='section'});
await tab.keyboard.type('py');
await until(async()=>{const rows=await paletteRows();return rows[0]==='Copy sys_id' && rows.at(-1)==='Search scripts for "copy"'});
assert.equal(await typedText(),'copy');
// The rest of the key that closes it is heard neither by the form in the frame nor by its panel.
const polar=tab.frames().find(f=>f.url().includes('/incident.do'));
await tab.keyboard.press('Escape');
await closes();
await polar.locator('[id="incident.short_description"]').focus();
await shortcut('show-fields');
await polar.locator('[data-nowsync-panel]').waitFor({state:'attached'});
await polar.evaluate(()=>{window.heard=[];for(const type of ['keydown','keyup']) document.addEventListener(type,e=>heard.push(e.key))});
await shortcut();
await opens();
for(let i=0;i<3;i++) await tab.keyboard.down('Escape');
await tab.keyboard.up('Escape');
await closes();
assert.deepEqual(await polar.evaluate(()=>heard),[]);
assert.equal(await polar.locator('[data-nowsync-panel]').count(),1);
await tab.keyboard.press('Escape');
await until(async()=>await polar.locator('[data-nowsync-panel]').count()===0);

// Alt+Shift+F while the palette is open, and a key right after Enter on Show fields. The keyboard goes to the panel.
for(const path of ['/incident.do?sys_id='+sys_id,'/polar.do']) for(const way of ['shortcut','row']) {
  await tab.goto(origin+path);
  const frame=await until(async()=>tab.frames().find(f=>f.url().includes('/incident.do')));
  await frame.locator('[id="incident.short_description"]').focus();
  await shortcut();
  await until(async()=>(await paletteRows())[0]==='Copy sys_id');
  if(way==='shortcut') await shortcut('show-fields');
  else {
    await tab.keyboard.type('show fields');
    await until(async()=>(await paletteRows())[0]==='Show fields');
    await tab.keyboard.press('Enter');
    await tab.keyboard.type('x');
  }
  await closes();
  await tab.keyboard.type('caller');
  assert.match(await inPalette(function(){return this.querySelector('input').value},'data-nowsync-panel'),/caller$/,path+way);
  await tab.keyboard.press('Escape');
  await until(async()=>await frame.locator('[data-nowsync-panel]').count()===0);
  assert.equal(await frame.evaluate(()=>document.activeElement.id),'incident.short_description','the panel gives the focus back');
}

// The button in the popup leaves an open palette open.
await tab.goto(origin+'/boot.do');
await shortcut();
await opens();
await openPalette();
assert.equal(await palettes(),1);
await tab.keyboard.press('Escape');
await closes();

// Text that is longer than any command is not cut down to one.
await tab.goto(origin+'/sys_script_include_list.do');
await shortcut();
await until(async()=>(await paletteRows()).length>0);
await tab.keyboard.insertText('incident'+' '.repeat(200)+'INC0010001');
await until(async()=>(await paletteRows()).join()==='Find incident with number INC0010001');
await tab.keyboard.press('Escape');
await closes();

// The panel in the page itself gets the focus back, on the control that had it.
await tab.goto(origin+'/incident.do?sys_id='+sys_id);
await tab.locator('[id="incident.short_description"]').focus();
await shortcut();
await until(async()=>(await paletteRows())[0]==='Copy sys_id');
await tab.keyboard.type('show fields');
await tab.keyboard.press('Enter');
await closes();
const panelFocus=()=>inPalette(function(){return this.activeElement?.getAttribute('aria-label')},'data-nowsync-panel');
await until(async()=>await panelFocus()==='Filter fields');
for(const back of [false,true]) {
  if(back) await tab.keyboard.press('Shift+Tab');
  const name=await panelFocus();
  assert.equal(name==='Filter fields',!back);
  await shortcut();
  await opens();
  await tab.keyboard.press('Escape');
  await closes();
  assert.equal(await panelFocus(),name);
}
await tab.keyboard.press('Escape');
await until(async()=>await tab.locator('[data-nowsync-panel]').count()===0);
assert.equal(await tab.evaluate(()=>document.activeElement.id),'incident.short_description');

// A form whose page is still loading. In the second one the form gets ready only at the end.
const problemForm=`<script>window.g_form={getTableName:()=>"problem",getUniqueValue:()=>"${sys_id}",isNewRecord:()=>false}</script>`;
let late=false;
await ctx.route('**/problem.do*',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body>${late?'':problemForm}<input type="hidden" id="sys_uniqueValue" value="${sys_id}">
  <div id="label.problem.number"><label>Number</label></div><script src="/slow.js"></script>${late?problemForm:''}</body>`}));
for(late of [false,true]) {
  finish=undefined;
  await tab.goto(origin+'/problem.do?sys_id='+sys_id,{waitUntil:'commit'});
  await tab.locator('label').first().waitFor();
  await until(()=>finish);
  await shortcut();
  await until(async()=>(await paletteRows()).length>0);
  assert.equal((await paletteRows())[0]==='Copy sys_id',!late);
  assert.equal(await tab.evaluate(()=>document.readyState),'loading');
  if(!late) {
    await tab.keyboard.type('show fields');
    await tab.keyboard.press('Enter');
    await tab.locator('[data-nowsync-panel]').waitFor({state:'attached'});
  }
  finish();
  if(late) await until(async()=>(await paletteRows())[0]==='Copy sys_id');
  await tab.waitForLoadState();
  await tab.keyboard.press('Escape');
  await closes();
}

// A form of which only the first label has arrived. No value may appear before the password fields are known.
remote.tables.task_x=[{sys_id,number:'T1',u_note:'later',u_pin:'stored-secret'}];
await ctx.route('**/task_x.do*',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><body><script>window.g_ck="${token}";
  window.g_form={getTableName:()=>"task_x",getUniqueValue:()=>"${sys_id}",isNewRecord:()=>false}</script>
  <input type="hidden" id="sys_uniqueValue" value="${sys_id}"><div id="label.task_x.number"><label>Number</label></div><script src="/slow.js"></script>
  <div id="label.task_x.u_note"><label>Note</label></div><input id="task_x.u_note" value="later">
  <div id="label.task_x.u_pin" type="password2"><label>PIN</label></div><input id="task_x.u_pin"></body>`}));
const panelText=()=>inPalette(function(){return this.querySelector('aside').textContent},'data-nowsync-panel');
for(const way of ['shortcut','palette']) {
  finish=undefined;
  await tab.goto(origin+'/task_x.do?sys_id='+sys_id,{waitUntil:'commit'});
  await tab.locator('label').first().waitFor();
  await until(()=>finish);
  if(way==='shortcut') await shortcut('show-fields');
  else {
    await shortcut();
    await until(async()=>(await paletteRows())[0]==='Copy sys_id');
    await tab.keyboard.type('show fields');
    await tab.keyboard.press('Enter');
  }
  await until(async()=>/Waiting for the form/.test(await panelText()));
  calls.length=0;
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(await tab.evaluate(()=>document.readyState),'loading');
  assert.deepEqual(calls,[],'nothing is read yet');
  finish();
  await until(async()=>/later/.test(await panelText()));
  assert.doesNotMatch(await panelText(),/stored-secret/);
  assert.match(await panelText(),/u_pinPINhidden/);
  assert.equal(await tab.locator('[data-nowsync-badge]').count(),3);
  await tab.keyboard.press('Escape');
}
console.log('PASS fields panel and palette: half-loaded form with a password field, dialogs, a new body, a new URL, and the keys between palette and panel');
console.log('PASS command palette: a form that moves, loads or takes the focus, early page shortcuts, long text and the way back to the panel');
 await popupStates(ctx,process.env.POPUP_SHOTS);
 console.log('PASS every state of the first page of the popup');
 await tab.close();
 const closed=cli('open',origin,sys_id,'--json');
 assert.ok(closed.status!==0 && (closed.stdout+closed.stderr).includes('tab_unavailable'),'closed tab');
 console.log('PASS native host, connection, file bytes, sign-out, denied, hidden, reconnect and closed tab');
} finally {
 try { await browser?.close(); }
 finally {
   spawnSync(bin,['stop'],{env,timeout:10000,stdio:'ignore'});
   rmSync(root,{recursive:true,force:true});
 }
}
