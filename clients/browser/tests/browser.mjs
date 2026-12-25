import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {Instance,ids,origin,token} from './instance.mjs';

const root=mkdtempSync('/tmp/ns-');
const bin=resolve(root,'nowsync'), profile=resolve(root,'profile'), extension=resolve(root,'extension');
const extensionId='fkkjlbnipecgbggiglbjmjhidjjemmgp';
const env={...process.env,NOWSYNC_ROOT:root,GOPROXY:'off'};
function cli(...args) {
  const r=spawnSync(bin,args,{env,encoding:'utf8',timeout:10000,stdio:args[0]==='host'?'ignore':'pipe'});
  if(r.error || r.status==null) throw Error('CLI unavailable '+(r.error?.code ?? r.signal));
  return r;
}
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
  env:{...env,HOME:root,XDG_CONFIG_HOME:resolve(root,'browsers'),CHROME_CONFIG_HOME:resolve(root,'browsers')},
  ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
 const cdp = await browser.browser().newBrowserCDPSession();
 const {id} = await cdp.send('Extensions.loadUnpacked',{path:extension});
 console.log('Loaded build',browser.browser()?.version(),id);
 const ctx = browser;
 const tab = ctx.pages()[0];

 const {targetId} = (await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.type==='tab');
 assert.equal(id,extensionId);
 const sys_id=ids.record, remote=new Instance();
 let integration=false;
 const form='/sys_script_include.do?sys_id='+sys_id;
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
       const {status,body,type}=remote.reply(u.pathname+u.search,credential??'');
       return route.fulfill({status,body,contentType:type});
     }
     if(reply) return route.fulfill(reply);
     return route.fulfill({status,json:{result:{sys_id,name:'Welcome',active:'true',script:source,sys_scope:'global',sys_mod_count:'7',sys_updated_by:'demo',sys_updated_on:'2026-01-01 12:00:00'}}});
   }
   return route.fulfill({contentType:'text/html',body:u.pathname==='/classic'?`<div><template shadowrootmode="open"><iframe id="gsft_main" src="${form}"></iframe></template></div>`:`<script>window.g_ck="${token}"</script><textarea>Unsaved</textarea>`});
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
   const id=++seq;
   return new Promise((resolve,reject)=>{
     const listener=e=>{
       if(e.sessionId!==sessionId)return;
       const msg=JSON.parse(e.message); if(msg.id!==id)return;
       clearTimeout(timer);cdp.off('Target.receivedMessageFromTarget',listener);
       if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);
     };
     const timer=setTimeout(()=>reject(Error(method)),4000);
     cdp.on('Target.receivedMessageFromTarget',listener);
     cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(reject);
   });
 }
 const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,userGesture:true})).result.value;
 const ready=()=>until(()=>evaluate(`!document.querySelector('#refresh')?.disabled && document.querySelector('#status')?.textContent !== 'Checking…' && document.body?.innerText`));
 assert.ok(/GET 200/.test(await ready()));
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
 assert.equal(await evaluate('document.querySelector("#status").textContent'),'GET 200');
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
 assert.equal(calls.length,before);
 console.log('PASS: toolbar, shadow frame, GET, literal preview, refresh, 403, 200 diagnostics, recovery, stale-source clearing and list page');
 await cdp.send('Target.closeTarget',{targetId:(await findPopup()).targetId});
 await until(async()=>!(await findPopup()));
 integration=true;
 await tab.goto(origin+'/classic');
 await cdp.send('Extensions.triggerAction',{id,targetId});
 sessionId=await attach(await until(findPopup));
 await until(()=>evaluate("document.querySelector('#connect')?.textContent==='Connect' && !document.querySelector('#connection').hidden"));
 await evaluate("document.querySelector('#connect').click()");
 await until(()=>evaluate("document.querySelector('#context').textContent.includes('Greeting work') && !document.querySelector('#actions').hidden"));
 async function open(expected) {
   await evaluate("document.querySelector('#editor').value='none';document.querySelector('#open').click()");
   await until(()=>evaluate("!document.querySelector('#open').disabled"));
   assert.ok(expected.test(await evaluate("document.querySelector('#feedback').textContent")),'open result '+expected);
 }
 await open(/File only/);
 const file=await evaluate("document.querySelector('#feedback').textContent.split('File only. ').at(-1)");
 assert.ok(file.startsWith(resolve(root,'workspace')+'/'));
 assert.ok(readFileSync(file).equals(Buffer.from(remote.record.script)),'exact CRLF, Unicode and no trailing newline');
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
 await ctx.newPage();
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
