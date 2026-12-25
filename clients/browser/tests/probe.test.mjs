import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe } from '../src/probe.ts';
const id='a'.repeat(32), host='https://demo.service-now.com';
const path='/sys_script_include.do?sys_id='+id;
const saved={sys_id:id,name:'Greeting',script:'// hello\r\n',sys_scope:'b'.repeat(32),active:'false',sys_mod_count:'214',sys_updated_on:'2026-01-01 01:01:01'};
function page(url=host+path,reply=()=>Response.json({result:saved})) {
  const calls=[];
  globalThis.window={location:new URL(url),document:{querySelectorAll:()=>[]},g_ck:'fictional-only',fetch:async (u,o)=>{calls.push([u,o]);return reply()}};
  return calls;
}
test('one same-origin GET, exact saved source, never export page credential',async()=>{
 const calls=page(); const r=await probe(host);
 assert.equal(r.kind,'ok'); assert.equal(r.record.script,saved.script);assert.equal(r.record.active,false);
 assert.equal(r.record.revision,'214');assert.equal(r.record.scope,saved.sys_scope);
 assert.ok(!JSON.stringify(r).includes('fictional-only'));assert.equal(calls.length,1);
 const [u,o]=calls[0];assert.equal(new URL(u).pathname,'/api/now/table/sys_script_include/'+id);
 assert.equal(new URL(u).origin,host); assert.equal(o.method,'GET');assert.equal(o.redirect,'error');assert.equal(o.credentials,'same-origin');assert.equal(o.headers['X-UserToken'],'fictional-only');
});
for (const url of [host+path+'&sys_id='+id,host+'/incident.do?sys_id='+id,host+'/sys_script_include.do?sys_id=-1',host+'.invalid'+path,'http://demo.service-now.com'+path,host+path+'0']) {
 test('no request: '+url, async()=>{const calls=page(url);assert.notEqual((await probe(window.location.origin)).kind,'ok');assert.equal(calls.length,0)});
}
for(const status of [401,403,404,429,500]) test('safe HTTP '+status,async()=>{
 page(undefined,()=>new Response('secret',{status}));const r=await probe(host);
 assert.deepEqual(r,{kind:'http',status});
});
test('classic frame and form identity',async()=>{
 const calls=page(host+'/now/nav/ui/classic/params/target/'+encodeURIComponent(path));
 const frame={location:new URL(host+path),g_ck:'frame'};
 window.document.querySelectorAll=()=>[{contentWindow:frame}];
 assert.equal((await probe(host)).kind,'ok');assert.equal(calls[0][1].headers['X-UserToken'],'frame');
 frame.g_form={getTableName:()=>'incident',getUniqueValue:()=>id};await probe(host);assert.equal(calls.length,1);
});
const query=host+'/sys_script_include.do?sysparm_query=name=Greeting';
const loaded=(more={})=>({getTableName:()=>'sys_script_include',getUniqueValue:()=>id,isNewRecord:()=>false,...more});
test('a query link: the loaded form names the record, directly and in the classic frame',async()=>{
 let calls=page(query);window.g_form=loaded();
 assert.equal((await probe(host)).kind,'ok');assert.equal(new URL(calls[0][0]).pathname,'/api/now/table/sys_script_include/'+id);
 const frames=[{contentWindow:{location:new URL(query),g_form:loaded()}}];
 const shell={shadowRoot:{querySelectorAll:s=>s==='*'?[]:frames}};
 for (const find of [s=>s==='*'?[]:frames, s=>s==='*'?[shell]:[]]) {
  calls=page(host+'/now/nav/ui/classic');window.document.querySelectorAll=find;
  assert.equal((await probe(host)).kind,'ok');assert.equal(calls.length,1);
 }
});
for (const [name,url,g_form] of [
 ['the form is loading',query],
 ['a new form, which already has an ID',query,loaded({isNewRecord:()=>true})],
 ['the form does not say that it is saved',query,loaded({isNewRecord:undefined})],
 ['a form of another table',query,loaded({getTableName:()=>'incident'})],
 ['an unsaved copy',host+path,loaded({isNewRecord:()=>true})],
 ['the URL and the form name different records',host+path,loaded({getUniqueValue:()=>'d'.repeat(32)})],
 ['the query and the form name different records',host+'/sys_script_include.do?sysparm_query=sys_id='+'d'.repeat(32),loaded()],
]) test('no request: '+name,async()=>{
 const calls=page(url);window.g_form=g_form;
 assert.deepEqual(await probe(host),{kind:'form'});assert.equal(calls.length,0);
});
test('navigation discards result',async()=>{
 page(undefined,()=>{window.location=new URL(host);return Response.json({result:saved})});assert.equal((await probe(host)).kind,'changed');
});
test('navigating to another Script Include discards the first record',async()=>{
 const next=new URL(host+'/sys_script_include.do?sys_id='+'d'.repeat(32));
 // Direct form: the tab itself moves from A to B.
 page(undefined,()=>{window.location=next;return Response.json({result:saved})});
 assert.deepEqual(await probe(host),{kind:'changed'});
 // Embedded form: only the frame moves, so the top URL and mocked document cannot reveal it.
 const frame={location:new URL(host+path),document:{}};
 const calls=page(host+'/now/nav/ui/classic',()=>{frame.location=next;return Response.json({result:saved})});
 window.document.querySelectorAll=selector=>selector==='*'?[]:[{contentWindow:frame}];
 assert.deepEqual(await probe(host),{kind:'changed'});assert.equal(calls.length,1);
});
test('missing, mismatched, HTML and empty responses',async()=>{
 for(const result of [{...saved,script:undefined},{...saved,sys_id:'c'.repeat(32)},[saved],null]){
  page(undefined,()=>Response.json({result}));assert.notEqual((await probe(host)).kind,'ok');
 }
 page(undefined,()=>new Response('<html>login'));assert.equal((await probe(host)).kind,'format');
 page(undefined,()=>Response.json({result:{...saved,script:''}}));assert.equal((await probe(host)).record.script,'');
});
test('network errors are redacted',async()=>{page(undefined,()=>{throw Error('secret')});assert.deepEqual(await probe(host),{kind:'network'})});
const failure=(message,detail='secret detail')=>({error:{message,detail},status:'failure'});
for(const [name,body,expected] of [
 ['missing or ACL-hidden record',failure('No Record found',"Record doesn't exist or ACL restricts the record retrieval"),{kind:'record',status:200}],
 ['other API error',failure('secret message'),{kind:'api',status:200}],
 ['error wins over a partial result',{...failure('Transaction cancelled'),result:saved},{kind:'api',status:200}],
 ['string error',{error:'secret'},{kind:'api',status:200}],
 ['failure status without error',{status:'failure'},{kind:'api',status:200}],
 ['malformed error message',{error:{message:{secret:1}}},{kind:'api',status:200}],
 ['null result',{result:null},{kind:'record',status:200}],
 ['empty list',{result:[]},{kind:'record',status:200}],
 ['omitted script',{result:{...saved,script:undefined}},{kind:'fields',status:200,missing:['script']}],
 ['omitted name and script',{result:{sys_id:id}},{kind:'fields',status:200,missing:['name','script']}],
 ['every field omitted',{result:{}},{kind:'fields',status:200,missing:['sys_id','name','script']}],
 ['another record',{result:{...saved,sys_id:'c'.repeat(32)}},{kind:'format',subtype:'unexpected',status:200}],
 ['unexpected list',{result:[saved]},{kind:'format',subtype:'unexpected',status:200}],
 ['no envelope',{secret:1},{kind:'format',subtype:'unexpected',status:200}],
 ['null body',null,{kind:'format',subtype:'unexpected',status:200}],
]) test('200 diagnostics: '+name,async()=>{
 page(undefined,()=>Response.json(body));assert.deepEqual(await probe(host),expected);
});
test('200 diagnostics: HTML and invalid JSON expose no body',async()=>{
 for(const [type,subtype] of [['text/html;charset=UTF-8','html'],['Text/HTML','html'],['text/plain','unexpected'],['application/json','unexpected']]){
  page(undefined,()=>new Response('<html>secret login',{headers:{'content-type':type}}));
  assert.deepEqual(await probe(host),{kind:'format',subtype,status:200});
 }
});
test('navigation takes precedence over an API error',async()=>{
 page(undefined,()=>{window.location=new URL(host);return Response.json(failure('No Record found'))});assert.equal((await probe(host)).kind,'changed');
});
test('serialized probe needs no module scope',async()=>{
 const isolated=(0,eval)('('+probe.toString()+')');
 for(const [body,kind] of [[{result:saved},'ok'],[failure('No Record found'),'record'],[failure('x'),'api'],[{result:{}},'fields'],[{},'format']]){
  page(undefined,()=>Response.json(body));assert.equal((await isolated(host)).kind,kind);
 }
});
test('preview also enforces the response limit before parsing JSON',async()=>{
 page(undefined,()=>Response.json({result:{...saved,script:'x'.repeat(8<<20)}}));
 assert.equal((await probe(host)).kind,'large');
});
