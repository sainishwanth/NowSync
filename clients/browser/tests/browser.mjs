import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const browser = await chromium.launchPersistentContext('',{channel:'chromium',executablePath:process.env.BROWSER_PATH,
  ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
try {
 const cdp = await browser.browser().newBrowserCDPSession();
 const {id} = await cdp.send('Extensions.loadUnpacked',{path:resolve('dist')});
 console.log('Loaded build',browser.browser()?.version(),id);
 const ctx = browser;
 const tab = ctx.pages()[0];

 const {targetId} = (await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos.find(t=>t.type==='tab');
 const origin='https://demo.service-now.com', sys_id='a'.repeat(32);
 const form='/sys_script_include.do?sys_id='+sys_id;
 const source='// Saved version\nfunction welcome() {\n  return "<b>Hello</b>";\n}';
 const calls=[];
 let status=200, reply;
 await ctx.route('**/*',async route=>{
   const req=route.request(), u=new URL(req.url());
   if(u.origin!==origin) return route.abort();
   if(u.pathname.startsWith('/api/')) {
     calls.push([req.method(),u.pathname,req.headers()['x-usertoken']]);
     if(reply) return route.fulfill(reply);
     return route.fulfill({status,json:{result:{sys_id,name:'Welcome',active:'true',script:source,sys_scope:'global',sys_mod_count:'7',sys_updated_by:'demo',sys_updated_on:'2026-01-01 12:00:00'}}});
   }
   return route.fulfill({contentType:'text/html',body:u.pathname==='/classic'?`<div><template shadowrootmode="open"><iframe id="gsft_main" src="${form}"></iframe></template></div>`:`<script>window.g_ck="fixture"</script><textarea>Unsaved</textarea>`});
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
 const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 const ready=()=>until(()=>evaluate(`!document.querySelector('#refresh')?.disabled && document.querySelector('#status')?.textContent !== 'Checking…' && document.body?.innerText`));
 assert.match(await ready(),/GET 200/);
 assert.equal(await evaluate('document.querySelector("pre").textContent'),source);
 assert.equal(await evaluate('document.querySelector("pre").childElementCount'),0);
 assert.deepEqual(calls,[['GET','/api/now/table/sys_script_include/'+sys_id,'fixture']]);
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
 assert.equal(await evaluate('document.querySelector("pre").textContent'),source);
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
} finally {await browser.close()}
