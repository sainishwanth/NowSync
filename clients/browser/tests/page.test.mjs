import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as page from '../dist/page.js';
// Chrome serializes these functions, so they are tested without their module.
const get=(0,eval)('('+page.get+')'), look=(0,eval)('('+page.look+')');
const origin='https://acmedev.service-now.com', id='1'.repeat(32);
const form='/sys_script_include.do?sys_id='+id;
function show(url,more={}) {
  const calls=[];
  globalThis.window={location:new URL(url,origin),document:{querySelectorAll:()=>[]},frames:[],
    fetch:async(u,o)=>{calls.push([u,o]);return more.reply?.(o) ?? Response.json({result:[]})},...more};
  return calls;
}
test('one same-origin GET with the token of the page, which is never returned',async()=>{
  const calls=show('/now/nav/ui/home',{g_ck:'fictional-token',reply:()=>Response.json({result:'λ\r\n'})});
  const r=await get(origin,'/api/now/table/x?a=b',1000,1000);
  assert.deepEqual(r,{kind:'reply',status:200,type:'application/json',body:'{"result":"λ\\r\\n"}'});
  const [[url,o]]=calls;
  assert.equal(url,origin+'/api/now/table/x?a=b');
  assert.equal(o.method,'GET');assert.equal(o.credentials,'same-origin');assert.equal(o.mode,'same-origin');
  assert.equal(o.redirect,'manual');assert.equal(o.cache,'no-store');assert.equal(o.headers['X-UserToken'],'fictional-token');
});
test('GET signals a following page without forwarding the Link header',async()=>{
  show('/',{reply:()=>Response.json({result:[]},{headers:{Link:'</first>;rel="first", </next>; rel="next"'}})});
  const r=await get(origin,'/api/now/table/sys_script',1000,1000);
  assert.equal(r.hasNext,true);
  assert.doesNotMatch(JSON.stringify(r),/\/next/);
});
test('GET exposes only safe unsigned decimal totals',async()=>{
  for(const [value,want] of [['42',42],['0',0],['-1'],['1e2'],['1.2'],[''],['9007199254740992']]) {
    show('/',{reply:()=>Response.json({result:[]},{headers:{'X-Total-Count':value}})});
    assert.equal((await get(origin,'/api/now/table/sys_script',1000,1000)).total,want);
  }
});
test('the token may be in a frame, also beside a frame that cannot be read',async()=>{
  const closed=Object.defineProperty({},'g_ck',{get(){throw Error('cross-origin')}});
  const calls=show('/now/workspace',{frames:[closed,{g_ck:'framed'}]});
  await get(origin,'/api/now/table/x',1000,1000);
  assert.equal(calls[0][1].headers['X-UserToken'],'framed');
});
test('the token may be in the classic frame inside a shadow root',async()=>{
  const patch=(0,eval)('('+page.send+')');
  for (const call of [()=>get(origin,'/api/now/table/x',1000,1000),()=>patch(origin,'/api/now/table/x','{}',1000,Date.now()+1000)]) {
    const calls=show('/now/nav/ui/classic/params/target/x');
    const closed=Object.defineProperty({},'g_ck',{get(){throw Error('cross-origin')}});
    const shell={shadowRoot:{querySelectorAll:s=>s==='*'?[]:[{contentWindow:closed},{contentWindow:{g_ck:'classic'}}]}};
    window.document.querySelectorAll=s=>s==='*'?[shell]:[];
    await call();
    assert.equal(calls[0][1].headers['X-UserToken'],'classic');
  }
});
for (const [name,method] of [['send','PATCH'],['put','PUT']]) test(name+' sends nothing at or after its deadline',async()=>{
  const write=(0,eval)('('+page[name]+')');
  const calls=show('/',{g_ck:'t'});
  assert.deepEqual(await write(origin,'/api/now/x','{}',1000,Date.now()),{kind:'unsent'});
  assert.equal(calls.length,0);
  assert.equal((await write(origin,'/api/now/x','{}',1000,Date.now()+1000)).kind,'reply');
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].method,method);
});
test('no request after the tab went to another origin',async()=>{
  const calls=show('https://example.net/');
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1000),{kind:'gone'});assert.equal(calls.length,0);
});
test('a redirect is reported and not followed',async()=>{
  show('/',{reply:()=>({type:'opaqueredirect',status:0})});
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1000),{kind:'redirect'});
});
test('a reply over the limit is cut off while it arrives',async()=>{
  let sent=0,cancelled=false;
  const endless=new ReadableStream({pull(c){sent++;c.enqueue(new Uint8Array(100))},cancel(){cancelled=true}});
  show('/',{reply:()=>new Response(endless)});
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1000),{kind:'large',status:200});
  assert.ok(cancelled);assert.ok(sent<20,String(sent));
});
test('an oversized reply keeps its HTTP status for send and put',async()=>{
  const patch=(0,eval)('('+page.send+')'), putFn=(0,eval)('('+page.put+')');
  const big=status=>()=>new Response(new Uint8Array(1001),{status});
  for (const [fn,status] of [[patch,504],[patch,200],[putFn,502],[putFn,403]]) {
    show('/',{g_ck:'t',reply:big(status)});
    assert.deepEqual(await fn(origin,'/api/now/x','{}',1000,Date.now()+1000),{kind:'large',status});
  }
});
test('exactly the limit is allowed and characters may span two chunks',async()=>{
  const bytes=new TextEncoder().encode('aλ');
  show('/',{reply:()=>new Response(new ReadableStream({start(c){c.enqueue(bytes.slice(0,2));c.enqueue(bytes.slice(2));c.close()}}))});
  assert.equal((await get(origin,'/api/now/table/x',3,1000)).body,'aλ');
});
test('a reply that is not UTF-8 is not repaired',async()=>{
  show('/',{reply:()=>new Response(new Uint8Array([0x22,0xff,0x22]))});
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1000),{kind:'network'});
});
test('no answer in time and failures carry no detail',async()=>{
  show('/',{reply:o=>new Promise((_,reject)=>o.signal.addEventListener('abort',()=>reject(o.signal.reason)))});
  // The timer of AbortSignal.timeout does not keep Node running.
  const alive=setTimeout(()=>{},10000);
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1),{kind:'timeout'});
  clearTimeout(alive);
  show('/',{reply:()=>{throw Error('secret')}});
  assert.deepEqual(await get(origin,'/api/now/table/x',1000,1000),{kind:'network'});
});

const tables=['sys_script_include'];
const nothing={servicenow:false,unsaved:false};
test('a page without a ServiceNow token is not taken for an instance',()=>{
  show('https://example.net/');
  assert.deepEqual(look('https://example.net',tables),nothing);
  show('/',{g_ck:'t'});
  assert.deepEqual(look(origin,tables),{servicenow:true,unsaved:false});
});
test('finds the saved record of a form, directly and in the classic frame',()=>{
  show(form,{g_ck:'t'});
  assert.deepEqual(look(origin,tables),{servicenow:true,unsaved:false,record:{table:'sys_script_include',id}});
  const frame={location:new URL(form,origin),g_form:{getTableName:()=>'sys_script_include',getUniqueValue:()=>id,modified:true}};
  show('/now/nav/ui/classic/params/target/x',{g_ck:'t'});
  // The frame is inside an open shadow root of the navigation shell.
  const shell={shadowRoot:{querySelectorAll:s=>s==='*'?[]:[{contentWindow:frame}]}};
  window.document.querySelectorAll=s=>s==='*'?[shell]:[];
  assert.deepEqual(look(origin,tables),{servicenow:true,unsaved:true,record:{table:'sys_script_include',id}});
});
test('look reports edits on a new record',()=>{
  show('/sys_script_include.do?sys_id=-1',{g_ck:'t',g_form:loaded({isNewRecord:()=>true,modified:true})});
  assert.deepEqual(look(origin,tables),{servicenow:true,newRecord:true,unsaved:true});
});
test('a form claiming to be new with a saved URL is neither saved nor new',()=>{
  show(form,{g_ck:'t',g_form:loaded({isNewRecord:()=>true})});
  assert.deepEqual(look(origin,tables),{servicenow:true,unsaved:false});
});
const query='/sys_script_include.do?sysparm_query=name=Greeting';
const loaded=(more={})=>({getTableName:()=>'sys_script_include',getUniqueValue:()=>id,isNewRecord:()=>false,...more});
test('finds the saved record of a form that was opened with a query link',()=>{
  show(query,{g_ck:'t',g_form:loaded()});
  assert.deepEqual(look(origin,tables).record,{table:'sys_script_include',id});
});
test('a query link is recognised in the classic frame, also inside a shadow root',()=>{
  const frames=[{contentWindow:{location:new URL(query,origin),g_form:loaded()}}];
  const shell={shadowRoot:{querySelectorAll:s=>s==='*'?[]:frames}};
  for (const find of [s=>s==='*'?[]:frames, s=>s==='*'?[shell]:[]]) {
    show('/now/nav/ui/classic/params/target/x',{g_ck:'t'});
    window.document.querySelectorAll=find;
    assert.deepEqual(look(origin,tables).record,{table:'sys_script_include',id});
  }
});
test('a loaded form names a record of any table; a URL alone only one of a known table',()=>{
  const incident=loaded({getTableName:()=>'incident'});
  for (const url of ['/incident.do?sys_id='+id,'/incident.do?sysparm_query=number=INC0000001']) {
    show(url,{g_ck:'t',g_form:incident});
    assert.deepEqual(look(origin,tables).record,{table:'incident',id});
    window.g_form=undefined;
    assert.equal(look(origin,tables).record,undefined);
  }
});
for (const [name,url,g_form] of [
  ['a list','/sys_script_include_list.do'],['a new record','/sys_script_include.do?sys_id=-1'],
  ['another table','/incident.do?sys_id='+id],['two IDs',form+'&sys_id='+id],
  ['a form that moved on',form,{getTableName:()=>'sys_script_include',getUniqueValue:()=>'2'.repeat(32)}],
  ['an unsaved copy',form,{getTableName:()=>'sys_script_include',getUniqueValue:()=>id,isNewRecord:()=>true}],
  ['a query link while the form loads',query],
  ['a query link that opened a new form, which already has an ID',query,loaded({isNewRecord:()=>true})],
  ['a query link whose form does not say that it is saved',query,loaded({isNewRecord:undefined})],
  ['a query link that opened a form of another table',query,loaded({getTableName:()=>'incident'})],
  ['a new form in the URL and a saved one on the page','/sys_script_include.do?sys_id=-1',loaded()],
  ['a query link that names another record','/sys_script_include.do?sysparm_query=sys_id='+'2'.repeat(32),loaded()],
]) test('no record: '+name,()=>{
  show(url,{g_ck:'t',g_form});
  assert.equal(look(origin,tables).record,undefined);
});
