import {beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '../dist/contract.js';
import {Session} from '../dist/session.js';
import {event} from './chrome.mjs';
import {fixtures,validReply,validRequest} from './contract.mjs';
import {ids,origin} from './instance.mjs';
let port, session, asked, answer;
const tick=()=>new Promise(setImmediate);
beforeEach(()=>{
  asked=[];answer=async()=>({});
  port={sent:[],onMessage:event(),onDisconnect:event(),postMessage(m){this.sent.push(m)},disconnect(){this.gone=true}};
  globalThis.chrome={runtime:{lastError:undefined}};
  session=new Session(port,(method,params)=>{asked.push([method,params]);return answer(method,params)});
});
const refused=(promise,outcome)=>assert.rejects(promise,e=>e instanceof Refusal && e.outcome===outcome && e.message===outcome);
const readRequest=(id,fields=['script'])=>({jsonrpc:'2.0',id,method:'provider.read',params:{origin,table:'sys_script_include',recordId:ids.record,fields}});

test('the test checker agrees with every fixture',()=>{
  // A parsed object cannot show a repeated member or text after the message.
  for (const f of fixtures.filter(f=>!['duplicate','trailing'].includes(f.name))) {
    let m;
    try { m=JSON.parse(f.wire) } catch { assert.equal(f.valid,false,f.name);continue }
    assert.equal(f.replyTo?validReply(m,f.replyTo):validRequest(m),f.valid,f.name);
  }
});
test('replies are matched by ID in any order',async()=>{
  const a=session.call('field.open',{n:1},1000), b=session.call('field.open',{n:2},1000);
  const [x,y]=port.sent;
  assert.notEqual(x.id,y.id);assert.equal(x.jsonrpc,'2.0');
  port.onMessage.emit({jsonrpc:'2.0',id:y.id,result:{n:2,future:true}});port.onMessage.emit({jsonrpc:'2.0',id:x.id,result:{n:1}});
  assert.equal((await a).n,1);assert.equal((await b).n,2);
});
test('an error reply becomes its outcome and nothing else',async()=>{
  const call=session.call('field.open',{},1000);
  port.onMessage.emit({jsonrpc:'2.0',id:port.sent[0].id,error:{code:-32000,message:'secret',data:{outcome:'field_unavailable',access:'denied'}}});
  await assert.rejects(call,e=>e.message==='field_unavailable' && e.data.access==='denied');
});
test('a request ends after its time; the late reply is ignored',async()=>{
  const call=session.call('field.open',{},1);
  await refused(call,'timeout');
  port.onMessage.emit({jsonrpc:'2.0',id:port.sent[0].id,result:{}});
});
test('a lost connection ends every open request and says why',async()=>{
  const calls=[session.call('field.open',{},1000),session.call('field.open',{},1000)];
  chrome.runtime.lastError={message:'Specified native messaging host not found.'};
  port.onDisconnect.emit(port);
  for (const call of calls) await refused(call,'provider_disconnected');
  assert.equal(await session.closed,'Specified native messaging host not found.');
  await refused(session.call('field.open',{},1000),'provider_disconnected');
});
test('closing on purpose ends every open request too',async()=>{
  const call=session.call('field.open',{},1000);
  session.close();
  await refused(call,'provider_disconnected');
  assert.equal(port.gone,true);assert.equal(await session.closed,'');
});
test('requests from the service are answered while an own request is open',async()=>{
  session.call('field.open',{},1000).catch(()=>{});
  const waiting=[];
  answer=()=>new Promise(resolve=>waiting.push(resolve));
  port.onMessage.emit(readRequest('s1'));port.onMessage.emit(readRequest('s2'));
  waiting[1]({n:2});await tick();waiting[0]({n:1});await tick();
  assert.deepEqual(port.sent.slice(1),[{jsonrpc:'2.0',id:'s2',result:{n:2}},{jsonrpc:'2.0',id:'s1',result:{n:1}}]);
});
test('only valid provider requests of the contract are carried out',async()=>{
  for (const f of fixtures.filter(f=>!f.replyTo && !['duplicate','trailing'].includes(f.name))) {
    asked=[];port.sent=[];
    const m=JSON.parse(f.wire);
    port.onMessage.emit(m);await tick();
    const wanted=f.valid && ['provider.read','provider.identity','provider.update','provider.capture','provider.scope','provider.list','provider.updates','provider.reviewPage','provider.find'].includes(m.method);
    assert.deepEqual(asked,wanted?[[m.method,m.params]]:[],f.name);
    if (m.id===undefined) {assert.equal(port.sent.length,0,f.name);continue}
    assert.equal(port.sent.length,1,f.name);
    if (!wanted) {assert.ok(port.sent[0].error,f.name);assert.ok(validReply(port.sent[0],'provider.read'),f.name)}
  }
});
test('an operation that is off is refused and the others are answered',async()=>{
  session.off=new Set(['provider.identity']);
  port.onMessage.emit({jsonrpc:'2.0',id:'s1',method:'provider.identity',params:{origin}});port.onMessage.emit(readRequest('s2'));await tick();
  assert.deepEqual(asked.map(a=>a[0]),['provider.read']);
  assert.deepEqual(port.sent.map(m=>[m.id,m.error?.code,m.error?.data.outcome]),[['s1',-32601,'method_not_found'],['s2',undefined,undefined]]);
});
for (const [name,change] of [['no fields',m=>{m.params.fields=[]}],['the same field twice',m=>{m.params.fields=['script','script']}],
  ['a foreign member',m=>{m.extra=1}],['no parameters',m=>{delete m.params}]])
  test('refuses a request with '+name,async()=>{
    const m=readRequest('s1');change(m);
    port.onMessage.emit(m);await tick();
    assert.deepEqual(asked,[]);assert.match(port.sent[0].error.data.outcome,/^invalid_/);
  });
test('failures are answered with an outcome, also unexpected ones',async()=>{
  for (const [error,code,outcome] of [[new Refusal('not_signed_in'),-32000,'not_signed_in'],[new Refusal('unsupported'),-32001,'unsupported'],[Error('secret'),-32603,'internal_error']]) {
    port.sent=[];answer=async()=>{throw error};
    port.onMessage.emit(readRequest('s1'));await tick();
    assert.deepEqual(port.sent,[{jsonrpc:'2.0',id:'s1',error:{code,message:outcome,data:{outcome}}}]);
  }
});
test('a reply that does not fit is replaced by an error; one at the limit is sent',async()=>{
  const shell=JSON.stringify({jsonrpc:'2.0',id:'s1',result:{text:''}}).length;
  // Two bytes each in UTF-8, one character in JavaScript.
  answer=async()=>({text:'λ'.repeat(((8<<20)-shell)/2|0)});
  port.onMessage.emit(readRequest('s1'));await tick();
  assert.ok(port.sent[0].result);
  answer=async()=>({text:'λ'.repeat((8<<20)/2)});
  port.onMessage.emit(readRequest('s1'));await tick();
  assert.equal(port.sent[1].error.data.outcome,'too_large');
});
test('an answer after the connection ended is dropped',async()=>{
  let finish;answer=()=>new Promise(resolve=>{finish=resolve});
  port.onMessage.emit(readRequest('s1'));
  port.postMessage=()=>{throw Error('Attempting to use a disconnected port object')};
  port.onDisconnect.emit(port);finish({});await tick();
});
