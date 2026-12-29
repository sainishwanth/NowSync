import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {Service} from './service.mjs';
import {currentPicker,listUpdateSets,switchUpdateSet,pruneSaved,recordRecent,togglePin} from '../dist/updatesets.js';
import {inPage,update} from '../dist/provider.js';
import {start} from '../dist/background.js';

const set2='6'.repeat(32), setGlobalDef='7'.repeat(32), setGlobalWork='8'.repeat(32), setComplete='9'.repeat(32);
function setup() {
  const instance=new Instance();
  instance.tables.sys_update_set=[
    {sys_id:ids.set,name:'Greeting work',state:'in progress',is_default:'false',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-02 03:04:05'},
    {sys_id:set2,name:'Default',state:'in progress',is_default:'true',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-01 01:00:00'},
    {sys_id:setGlobalDef,name:'Default',state:'in progress',is_default:'true',application:'global','application.name':'Global','application.scope':'global',sys_updated_on:'2026-01-01 00:00:00'},
    {sys_id:setGlobalWork,name:'Global <b>work</b>',state:'in progress',is_default:'false',application:'global','application.name':'Global','application.scope':'global',parent:setGlobalDef,'parent.name':'Default',sys_updated_on:'2026-01-03 04:05:06'},
    {sys_id:setComplete,name:'Old done',state:'complete',is_default:'false',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2025-12-01 00:00:00'},
  ];
  globalThis.chrome=new Chrome(instance);
  chrome.granted.add(origin+'/*');
  const tab=chrome.tab('/sys_script_include.do?sys_id='+ids.record,{active:true});
  return {instance,tab};
}

test('currentPicker reads current scope and update set strictly',async()=>{
  const {tab}=setup();
  const cur=await inPage(tab.id,origin,fetch=>currentPicker(fetch));
  assert.deepEqual(cur,{
    scopeId:ids.scope,scopeName:'Acme App',scope:'x_acme_app',
    setId:ids.set,setName:'Greeting work'
  });
});

test('currentPicker rejects unexpected shapes, 403 and 401',async()=>{
  for (const [outcome,before] of [
    ['access_denied',()=>({status:403,type:'application/json',body:'{"error":{"message":"denied"}}'})],
    ['not_signed_in',()=>({status:401,type:'application/json',body:'{"error":{"message":"unauth"}}'})],
    ['invalid_reply',()=>({status:200,type:'application/json',body:JSON.stringify({result:{currentUpdateSet:{sysId:'bad',name:'x'},currentApplication:{sysId:'global',name:'Global'}}})})],
    ['invalid_reply',()=>({status:200,type:'application/json',body:JSON.stringify({result:{unexpected:true}})})],
  ]) {
    const {instance,tab}=setup();
    instance.before=before;
    await assert.rejects(inPage(tab.id,origin,fetch=>currentPicker(fetch)),e=>e.outcome===outcome);
  }
});

test('listUpdateSets returns in-progress sets grouped with current scope first, with metadata and limit 200',async()=>{
  const {instance,tab}=setup();
  const {sets,more}=await inPage(tab.id,origin,fetch=>listUpdateSets(fetch,ids.scope));
  assert.equal(more,false);
  // Only in-progress sets, current scope (ids.scope) first
  assert.equal(sets.length,4);
  assert.equal(sets[0].scopeId,ids.scope);
  assert.equal(sets[1].scopeId,ids.scope);
  assert.equal(sets[2].scopeId,'global');
  const gWork=sets.find(s=>s.id===setGlobalWork);
  assert.equal(gWork.name,'Global <b>work</b>');
  assert.equal(gWork.parentName,'Default');
  assert.equal(gWork.updatedOn,'2026-01-03 04:05:06');
  assert.equal(gWork.isDefault,false);
  assert.equal(sets.find(s=>s.id===set2).isDefault,true);
  // 201 sets -> limit 200 and more=true
  instance.tables.sys_update_set=Array.from({length:201},(_,i)=>({
    sys_id:(i+1).toString(16).padStart(32,'a'),name:'Set '+String(i).padStart(3,'0'),state:'in progress',
    is_default:'false',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-01 00:00:00'
  }));
  const big=await inPage(tab.id,origin,fetch=>listUpdateSets(fetch,ids.scope));
  assert.equal(big.sets.length,200);
  assert.equal(big.more,true);
});

test('listUpdateSets searches on the instance and rejects unsafe query characters',async()=>{
  const {instance,tab}=setup();
  const found=await inPage(tab.id,origin,fetch=>listUpdateSets(fetch,ids.scope,'Global'));
  assert.ok(found.sets.some(s=>s.id===setGlobalWork));
  await assert.rejects(inPage(tab.id,origin,fetch=>listUpdateSets(fetch,ids.scope,'a^state=complete')),e=>e.outcome==='invalid_params');
  instance.denied.add('sys_update_set');
  await assert.rejects(inPage(tab.id,origin,fetch=>listUpdateSets(fetch,ids.scope)),e=>e.outcome==='access_denied');
});

test('switchUpdateSet re-reads target before switching and refuses completed or moved sets without PUT',async()=>{
  const {instance}=setup();
  const res1=await switchUpdateSet(origin,{id:setComplete,name:'Old done',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(res1.ok,false);
  assert.equal(res1.reason,'not_in_progress');
  assert.ok(!instance.calls.some(c=>c.startsWith('PUT ')));
  // Wrong scope
  const res2=await switchUpdateSet(origin,{id:setGlobalWork,name:'Global <b>work</b>',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(res2.ok,false);
  assert.equal(res2.reason,'scope_mismatch');
  assert.ok(!instance.calls.some(c=>c.startsWith('PUT ')));
});

test('switchUpdateSet switches across scopes in order (application then updateset) and verifies current',async()=>{
  const {instance}=setup();
  const res=await switchUpdateSet(origin,{id:setGlobalWork,name:'Global <b>work</b>',scopeId:'global',scopeName:'Global'});
  assert.equal(res.ok,true);
  assert.equal(res.current.scopeId,'global');
  assert.equal(res.current.setId,setGlobalWork);
  assert.equal(res.previous.scopeId,ids.scope);
  assert.equal(res.previous.setId,ids.set);
  const puts=instance.calls.filter(c=>c.startsWith('PUT '));
  assert.equal(puts.length,2);
  assert.ok(puts[0].includes('/api/now/ui/concoursepicker/application'));
  assert.equal(JSON.parse(puts[0].split(' ').slice(2).join(' ')).app_id,'global');
  assert.ok(puts[1].includes('/api/now/ui/concoursepicker/updateset'));
  assert.deepEqual(JSON.parse(puts[1].split(' ').slice(2).join(' ')),{name:'Global <b>work</b> [Global]',sysId:setGlobalWork});
  // Last call must be GET current to verify
  assert.ok(instance.calls.at(-1).includes('/api/now/ui/concoursepicker/current'));
});

test('switchUpdateSet reports scopeChanged when application switched but update set did not',async()=>{
  const {instance}=setup();
  instance.before=(path,method)=>{
    if (method==='PUT' && path.includes('/concoursepicker/updateset'))
      return {status:500,type:'application/json',body:'{"error":{"message":"fail"}}'};
  };
  const res=await switchUpdateSet(origin,{id:setGlobalWork,name:'Global <b>work</b>',scopeId:'global',scopeName:'Global'});
  assert.equal(res.ok,false);
  assert.equal(res.scopeChanged,true);
  assert.equal(res.problem,'pending');
  assert.equal(Object.values(chrome.storage.session.data)[0].phase,'updateset');
  assert.equal(res.current.scopeId,'global');
  assert.equal(res.current.setId,setGlobalDef);
  assert.equal(res.previous.scopeId,ids.scope);
  assert.equal(res.previous.setId,ids.set);
});

test('switchUpdateSet never repeats a PUT when reply is lost, even with another tab, and reads current',async()=>{
  const {instance,tab}=setup();
  chrome.tab('/other.do');
  let putCount=0;
  instance.before=(path,method)=>{
    if (method==='PUT' && path.includes('/concoursepicker/updateset')) {
      putCount++;
      tab.document='moved';
      return {timeout:true};
    }
  };
  const res=await switchUpdateSet(origin,{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(putCount,1,'PUT sent only once');
  assert.equal(res.ok,false);
  assert.equal(res.current?.setId,ids.set,'read current afterwards');
});

test('switchUpdateSet never trusts PUT 200 alone if current does not match',async()=>{
  const {instance}=setup();
  instance.before=(path,method)=>{
    if (method==='PUT' && path.includes('/concoursepicker/updateset'))
      return {status:200,type:'application/json',body:'{"result":{"success":true}}'};
  };
  const res=await switchUpdateSet(origin,{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(res.ok,false);
  assert.equal(res.current.setId,ids.set);
});

test('switchUpdateSet reports 403 and 401 clearly',async()=>{
  const {instance}=setup();
  instance.denied.add('concoursepicker');
  const r403=await switchUpdateSet(origin,{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(r403.ok,false);
  assert.equal(r403.problem,'access_denied');
  instance.denied.clear();
  instance.signedIn=false;
  const r401=await switchUpdateSet(origin,{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(r401.ok,false);
  assert.equal(r401.problem,'not_signed_in');
});

test('pinned and recent store only sys_id, name and scope, cap recent at 5 and drop non-in-progress sets',()=>{
  let saved={pinned:[],recent:[]};
  for (let i=1;i<=7;i++) {
    saved=recordRecent(saved,{sys_id:String(i).repeat(32),name:'Set '+i,scope:'Global',extra:'ignored'});
  }
  assert.equal(saved.recent.length,5);
  assert.deepEqual(Object.keys(saved.recent[0]).sort(),['name','scope','sys_id']);
  assert.equal(saved.recent[0].name,'Set 7');
  saved=togglePin(saved,{sys_id:'7'.repeat(32),name:'Set 7',scope:'Global',extra:'ignored'});
  assert.equal(saved.pinned.length,1);
  assert.deepEqual(Object.keys(saved.pinned[0]).sort(),['name','scope','sys_id']);
  const pruned=pruneSaved(saved,new Set(['7'.repeat(32),'6'.repeat(32)]));
  assert.equal(pruned.pinned.length,1);
  assert.equal(pruned.recent.length,2);
  const unpinned=togglePin(pruned,{sys_id:'7'.repeat(32),name:'Set 7',scope:'Global'});
  assert.equal(unpinned.pinned.length,0);
});

test('background refuses concurrent switch and re-registers instance after switch without touching badge',async()=>{
  const {instance}=setup();
  chrome.granted.add(origin+'/*');
  const service=new Service(chrome);
  start();
  const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,{id:chrome.runtime.id},resolve));
  await ask({do:'connect',origin});
  const regsBefore=service.sent('provider.register').length;
  const first=ask({do:'switch-set',origin,target:{id:setGlobalWork,name:'Global <b>work</b>',scopeId:'global',scopeName:'Global'}});
  const second=await ask({do:'switch-set',origin,target:{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'}});
  assert.equal(second.problem,'switch_in_progress');
  const res=await first;
  assert.equal(res.ok,true);
  const regsAfter=service.sent('provider.register');
  assert.ok(regsAfter.length>regsBefore,'instance re-registered');
  assert.equal(regsAfter.at(-1).updateSet.id,setGlobalWork);
  assert.equal(regsAfter.at(-1).scope.id,'global');
  assert.equal(chrome.badge,'','no new badge');
});

const picker='/api/now/ui/concoursepicker/';
const target={id:setGlobalWork,name:'Global <b>work</b>',scopeId:'global',scopeName:'Global'};
const json=result=>({status:200,type:'application/json',body:JSON.stringify({result})});
const writes=instance=>instance.calls.filter(c=>/^(PUT|PATCH) /.test(c));

test('picker creates one Default, remembers each scope, rejects inaccessible scopes and malformed set writes',()=>{
  const instance=new Instance();
  const enter=app_id=>instance.reply(picker+'application',undefined,'PUT',JSON.stringify({app_id}));
  const current=()=>JSON.parse(instance.reply(picker+'current').body).result;
  const choose=(sysId,name)=>instance.reply(picker+'updateset',undefined,'PUT',JSON.stringify({sysId,name}));
  assert.deepEqual(JSON.parse(enter('global').body),{result:{app_id:'global'}});
  const first=current();
  assert.equal(first.currentUpdateSet.name,'Default [Global]');
  assert.equal(instance.tables.sys_user_preference[0].value,first.currentUpdateSet.sysId);
  assert.equal(instance.tables.sys_user_preference[1].value,ids.scope);
  assert.notEqual(choose(ids.set,'Greeting work [Acme App]').status,200);
  assert.notEqual(choose(first.currentUpdateSet.sysId,'Default').status,200);
  const denied=enter(ids.other);
  assert.equal(denied.status,403);
  assert.deepEqual(JSON.parse(denied.body),{error:{message:'ApplicationProcessor',detail:'Access to application denied'},status:'failure'});
  assert.deepEqual(current(),first);
  enter(ids.scope);
  assert.equal(current().currentUpdateSet.sysId,ids.set);
  enter('global');
  assert.deepEqual(current(),first);
  assert.equal(instance.tables.sys_update_set.length,2);
});

test('an application acknowledgement and a matching scope read are both required before a set PUT',async()=>{
  for (const reply of [{},{success:true},{app_id:ids.scope},{app_id:'global'}]) {
    const {instance}=setup();
    instance.before=(path,method)=>{
      if (method==='PUT' && path===picker+'application') {
        if (reply.app_id!=='global') instance.tables.sys_user_preference[0].value=setGlobalDef;
        return json(reply);
      }
    };
    const res=await switchUpdateSet(origin,target);
    assert.equal(res.ok,false);
    assert.equal(writes(instance).length,1);
    assert.equal(instance.calls.at(-1),picker+'current');
  }
});

test('entering a scope which already selects the target needs no set PUT',async()=>{
  const {instance}=setup();
  const res=await switchUpdateSet(origin,{...target,id:setGlobalDef,name:'Default'});
  assert.equal(res.ok,true);
  assert.equal(writes(instance).length,1);
});

test('a matching set in the wrong final scope is not success',async()=>{
  const {instance}=setup();
  let sent=false;
  instance.before=(path,method)=>{
    if (method==='PUT' && path===picker+'updateset') sent=true;
    if (sent && path===picker+'current') return json({currentUpdateSet:{sysId:target.id,name:'Work [Acme App]'},
      currentApplication:{sysId:ids.scope,name:'Acme App',scopeName:'x_acme_app'}});
  };
  const res=await switchUpdateSet(origin,target);
  assert.equal(res.current.setId,target.id);
  assert.equal(res.ok,false);
});

test('strip only the exact picker suffix before checking a 200-character set name',async()=>{
  const {instance}=setup();
  const name='Y'.repeat(192)+' [Notes]';
  instance.tables.sys_update_set[3].name=name;
  const res=await switchUpdateSet(origin,{...target,name});
  assert.equal(res.current?.setName,name);
  assert.equal(res.ok,true);
  assert.ok(writes(instance).at(-1).includes(name+' [Global]'));
});

const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,{id:chrome.runtime.id},resolve));
const change={do:'switch-set',origin,target};
const push={origin,table:'sys_script_include',recordId:ids.record,field:'script',text:'after',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op1'};
async function connected() {
  const service=new Service(chrome);
  start();
  await ask({do:'connect',origin});
  return service;
}

test('a switch excludes a push from preflight through verification; a new push can run later',async()=>{
  const {instance}=setup();
  const service=await connected();
  const pending=[];
  instance.before=path=>{
    if (path===picker+'current') pending.push(service.ask('provider.update',push));
  };
  assert.equal((await ask(change)).ok,true);
  assert.equal(pending.length,3);
  for (const reply of await Promise.all(pending)) assert.equal(reply.error?.data.outcome,'provider_unavailable');
  assert.equal(writes(instance).length,2);
  assert.equal((await service.ask('provider.update',push)).error.data.outcome,'update_rejected');
});

test('a push excludes a switch until the PATCH returns',async()=>{
  const {instance}=setup();
  const service=await connected();
  let attempt;
  instance.before=(_,method)=>{ if (method==='PATCH') attempt=ask(change); };
  assert.equal((await service.ask('provider.update',push)).result.revision,'8');
  assert.equal((await attempt).problem,'push_in_progress');
  assert.equal(writes(instance).length,1);
  assert.equal((await ask(change)).ok,true);
});

test('a late application write blocks both operations even after a partial match',async()=>{
  const {instance,tab}=setup();
  const service=await connected();
  instance.before=(_,method)=>method==='PUT'?{timeout:true}:undefined;
  assert.equal((await ask(change)).problem,'pending');
  instance.before=()=>{};
  assert.equal((await service.ask('provider.update',push)).error?.data.outcome,'provider_unavailable');
  assert.equal((await ask(change)).ok,false);
  instance.signedIn=false;
  const state=()=>ask({do:'state',tabId:tab.id,url:tab.url});
  assert.equal((await state()).recovery.problem,'unknown');
  instance.signedIn=true;
  instance.tables.sys_user_preference[0].value=setGlobalDef;
  const {recovery}=await state();
  assert.equal(recovery.current.setId,setGlobalDef);
  assert.equal(recovery.problem,'pending');
  assert.equal((await ask(change)).ok,false);
  assert.equal((await service.ask('provider.update',push)).error.data.outcome,'provider_unavailable');
  instance.tables.sys_user_preference[0].value=target.id;
  assert.equal((await state()).recovery.current.setId,target.id);
  assert.equal(writes(instance).length,1);
  assert.equal(marker(),undefined);
  assert.equal(chrome.storage.session.data['undo:'+origin].previous.sys_id,ids.set,'the late switch can be undone');
});

const stateFor=tab=>ask({do:'state',tabId:tab.id,url:tab.url});
const marker=()=>chrome.storage.session.data['switch:'+origin];
const tick=()=>new Promise(setImmediate);

test('simultaneous pushes claim the lock before awaiting storage, independently per origin',async()=>{
  const {instance}=setup();
  const service=await connected();
  const other='https://acmetest.service-now.com';
  chrome.tab(other+'/');
  chrome.granted.add(other+'/*');
  await ask({do:'connect',origin:other});
  const first=service.ask('provider.update',push);
  const second=service.ask('provider.update',push);
  const separate=service.ask('provider.update',{...push,origin:other,revision:'6'});
  assert.equal((await second).error?.data.outcome,'provider_unavailable');
  assert.equal((await separate).error?.data.outcome,'update_rejected');
  assert.equal((await first).result.revision,'8');
  assert.equal(writes(instance).length,1);
  assert.equal(marker(),undefined);
});

test('recovery skips a running write and holds the lock during its own read',async()=>{
  const {tab,instance}=setup();
  await connected();
  const gate=Promise.withResolvers();
  chrome.scripting.executeScript=async i=>{
    if (i.args?.length===5) await gate.promise;
    return chrome.execute(i);
  };
  const running=ask(change);
  await tick();
  assert.ok(marker());
  assert.deepEqual((await stateFor(tab)).recovery,{ok:false,problem:'switch_in_progress'});
  assert.equal(instance.calls.filter(c=>c===picker+'current').length,1);
  const saved=structuredClone(chrome.storage.session.data);
  gate.resolve();
  assert.ok((await running).ok);
  await chrome.storage.session.set(saved);
  const read=Promise.withResolvers();
  chrome.scripting.executeScript=async i=>{
    if (i.args?.[1]===picker+'current') await read.promise;
    return chrome.execute(i);
  };
  const recovery=stateFor(tab);
  await tick();
  const attempt=ask(change);
  await tick();
  read.resolve();
  assert.equal((await attempt).problem,'switch_in_progress');
  assert.equal((await recovery).recovery.current.setId,target.id);
});

for (const fault of ['tab','network',502,504]) test(`PUT ${fault} leaves an uncertain result`,async()=>{
  const {instance,tab}=setup();
  instance.before=(_,method)=>{
    if (method!=='PUT') return;
    if (fault==='tab') tab.document='changed';
    if (fault==='network') throw Error('offline');
    return {...json({}),status:fault==='tab'?403:fault};
  };
  assert.equal((await switchUpdateSet(origin,target)).problem,'pending');
  assert.equal(marker().phase,'application');
  assert.equal(writes(instance).length,1);
});

test('worker requires its own scope list without a popup answer and checks set success',async()=>{
  const {instance}=setup();
  instance.before=path=>path===picker+'application'?json({current:ids.scope,list:[{sysId:ids.scope}]}):undefined;
  assert.equal((await switchUpdateSet(origin,target)).problem,'scope_denied');
  assert.deepEqual(writes(instance),[]);
  instance.before=(_,method)=>method==='PUT'?json({success:false}):undefined;
  const res=await switchUpdateSet(origin,{id:set2,name:'Default',scopeId:ids.scope,scopeName:'Acme App'});
  assert.equal(res.problem,'invalid_reply');
  assert.equal(marker(),undefined);
});

test('a late PUT that the next read confirms is a success and leaves no marker',async()=>{
  const {instance}=setup();
  instance.before=(path,method,body)=>{
    if (method!=='PUT' || !path.endsWith('/updateset')) return;
    instance.before=()=>{};
    instance.reply(path,undefined,method,body);
    return {timeout:true};
  };
  assert.equal((await switchUpdateSet(origin,target)).ok,true);
  assert.equal(marker(),undefined);
});

test('recovery needs the target scope as well as the target set, and removes an old marker quietly',async()=>{
  const {instance,tab}=setup();
  await connected();
  const saved={origin,phase:'updateset',target:target.id,scopeId:'global',time:Date.now()};
  await chrome.storage.session.set({['switch:'+origin]:saved});
  instance.before=path=>path===picker+'current'?json({currentUpdateSet:{sysId:target.id,name:'Work [Acme App]'},
    currentApplication:{sysId:ids.scope,name:'Acme App',scopeName:'x_acme_app'}}):undefined;
  assert.equal((await stateFor(tab)).recovery.problem,'pending');
  assert.ok(marker());
  await chrome.storage.session.set({['switch:'+origin]:{...saved,time:Date.now()-120000}});
  assert.equal((await stateFor(tab)).recovery,undefined);
  assert.equal(marker(),undefined);
});

test('a page that wakes up after the deadline sends nothing, and the result stays unknown',async t=>{
  for (const method of ['PATCH','PUT']) {
    const {instance}=setup();
    const service=await connected();
    t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
    const awake=Promise.withResolvers();
    let late;
    chrome.scripting.executeScript=i=>i.args?.length===5?late=awake.promise.then(()=>chrome.execute(i)):chrome.execute(i);
    const attempt=method==='PATCH'?service.ask('provider.update',push):ask(change);
    while (!late) await tick();
    t.mock.timers.tick(18200);
    const res=await attempt;
    if (method==='PATCH') assert.equal(res.error.data.outcome,'instance_unavailable');
    else assert.equal(res.problem,'pending');
    awake.resolve();
    assert.equal((await late)[0].result.kind,'unsent');
    assert.deepEqual(writes(instance),[]);
    assert.ok(marker(),'the worker cannot know that nothing was sent');
    t.mock.timers.reset();
  }
});

for (const status of [200,401,403]) test(`PUT ${status} is definite: the marker goes even if the read afterwards fails`,async()=>{
  const {instance}=setup();
  instance.before=(_,method)=>{
    if (method!=='PUT') return;
    instance.signedIn=false;
    return {...json({app_id:'global'}),status};
  };
  const res=await switchUpdateSet(origin,target);
  assert.equal(res.problem,'unknown');
  assert.equal(res.until,undefined);
  assert.equal(marker(),undefined);
  assert.equal(writes(instance).length,1);
});

for (const method of ['PATCH','PUT']) {
  test(`${method} waits for session storage and fails closed on refusal`,async()=>{
    const {instance}=setup();
    const service=await connected();
    const gate=Promise.withResolvers();
    chrome.storage.session.set=()=>gate.promise;
    const attempt=method==='PATCH'?service.ask('provider.update',push):ask(change);
    await tick();
    assert.deepEqual(writes(instance),[]);
    gate.reject(Error('full'));
    const res=await attempt;
    if (method==='PATCH') assert.equal(res.error?.data.outcome,'provider_unavailable');
    else assert.equal(res.ok,false);
    assert.deepEqual(writes(instance),[]);
  });

  test(`${method} cannot start on a delayed page at the deadline`,async t=>{
    const {instance}=setup();
    const service=await connected();
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    chrome.scripting.executeScript=i=>{
      if (i.args?.length===5) now+=18000;
      return chrome.execute(i);
    };
    if (method==='PATCH') assert.equal((await service.ask('provider.update',push)).error?.data.outcome,'provider_unavailable');
    else assert.equal((await ask(change)).problem,'provider_unavailable');
    assert.deepEqual(writes(instance),[]);
    assert.equal(marker(),undefined);
  });

  test(`${method} survives restart and early refresh but expires without picker access`,async t=>{
    const {instance,tab}=setup();
    const service=await connected();
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    instance.before=(_,m)=>m===method?{timeout:true}:undefined;
    if (method==='PATCH') assert.equal((await service.ask('provider.update',push)).error.data.outcome,'instance_unavailable');
    else assert.equal((await ask(change)).problem,'pending');
    instance.before=()=>{};
    assert.equal(marker().time,now);
    chrome.reloadExtension();
    const next=await connected();
    now+=119999;
    const {recovery}=await stateFor(tab);
    assert.equal(recovery.current.setId,ids.set);
    assert.equal(recovery.until,now+1);
    assert.equal((await next.ask('provider.update',push)).error.data.outcome,'provider_unavailable');
    assert.equal((await ask(change)).ok,false);
    assert.equal(writes(instance).length,1);
    instance.denied.add('concoursepicker');
    now++;
    // The wait is over: the worker only reports that it could not read, without a time.
    if (method==='PUT') assert.deepEqual((await stateFor(tab)).recovery,{ok:false,problem:'unread'});
    assert.equal((await next.ask('provider.update',push)).result.revision,'8');
    // A switch marker no longer blocks, but it can still explain the current set. A push does not remove it.
    assert.equal(marker()?.phase,method==='PUT'?'application':undefined);
  });
}

test('session markers precede both PUTs; a restarted worker only reads and never resumes',async()=>{
  const {instance,tab}=setup();
  await connected();
  const markers=[];
  instance.before=(_,method)=>{ if (method==='PUT') markers.push(structuredClone(chrome.storage.session.data)); };
  await ask(change);
  assert.deepEqual(chrome.storage.session.data,{['undo:'+origin]:{
    previous:{sys_id:ids.set,name:'Greeting work',scope:ids.scope,scopeName:'Acme App'},
    current:{sys_id:target.id,name:target.name,scope:'global',scopeName:'Global'},ok:true
  }});
  const previous={setId:ids.set,setName:'Greeting work',scopeId:ids.scope,scopeName:'Acme App',scope:'x_acme_app'};
  for (const [index,phase] of ['application','updateset'].entries()) {
    const marker=Object.values(markers[index])[0];
    assert.deepEqual(marker,{origin,phase,target:target.id,scopeId:target.scopeId,previous,time:marker?.time});
    assert.equal(typeof marker.time,'number');
    await chrome.storage.session.set(markers[index]);
    chrome.reloadExtension();
    const service=new Service(chrome);
    start();
    instance.calls=[];
    assert.equal((await ask(change)).ok,false);
    assert.equal((await service.ask('provider.update',push)).error.data.outcome,'provider_unavailable');
    const state=await ask({do:'state',tabId:tab.id,url:tab.url});
    assert.equal(state.recovery.current.setId,target.id);
    assert.ok(instance.calls.includes(picker+'current'));
    assert.deepEqual(writes(instance),[]);
    assert.deepEqual(Object.keys(chrome.storage.session.data),['undo:'+origin],'the marker is gone, and the switch can be undone');
  }
});

// The answer to a PATCH

const denied=status=>({status,type:'application/json',body:'{"error":{"message":"x"},"status":"failure"}'});
for (const [name,answer,kept] of [
  ['400',denied(400)],['401',denied(401)],['403',denied(403)],['404',denied(404)],
  ['a redirect to sign-in',{redirect:true}],
  ['200 without sys_updated_by',json({sys_id:ids.record,sys_mod_count:'8',sys_updated_on:'2026-01-02 03:05:06'})],
  ['200 with a page',{status:200,type:'text/html',body:'<html>'}],
  ['a reply over the size limit',{status:200,type:'application/json',body:' '.repeat((8<<20)+1)}],
  ['500',denied(500),true],['502 of a proxy',{status:502,type:'text/html',body:'<html>'},true],
  ['a timeout',{timeout:true},true],['a lost tab',undefined,true]
]) test(`PATCH answered with ${name} ${kept?'keeps':'removes'} the marker, and stays unknown to the service`,async()=>{
  const {instance,tab}=setup();
  const service=await connected();
  instance.before=(_,method)=>{
    if (method!=='PATCH') return;
    if (!answer) tab.document='moved';
    return answer;
  };
  assert.equal((await service.ask('provider.update',push)).error.data.outcome,'instance_unavailable');
  assert.equal(marker()?.phase,kept?'push':undefined);
  instance.before=()=>{};
  assert.equal((await ask(change)).problem,kept?'pending':undefined);
  assert.equal(writes(instance).filter(c=>c.startsWith('PATCH')).length,1);
});

test('a push stops if the connection is gone right before the PATCH, and says that nothing was sent',async()=>{
  const {instance}=setup();
  await assert.rejects(update(push,()=>{ assert.equal(marker().phase,'push'); return false; }),e=>e.outcome==='provider_unavailable');
  assert.deepEqual(writes(instance),[]);
  assert.equal(marker(),undefined);
});

for (const reconnect of [false,true]) test('Disconnect during the checks of a push stops the PATCH'+(reconnect?', even after Connect':''),async()=>{
  const {instance}=setup();
  const service=await connected();
  const gone=Promise.withResolvers();
  chrome.scripting.executeScript=async i=>{
    const answer=await chrome.execute(i);
    if (i.args?.[1]?.includes('name=sys_update_set') || decodeURIComponent(i.args?.[1] ?? '').includes('^name=sys_update_set')) {
      await ask({do:'disconnect',origin});
      if (reconnect) { chrome.granted.add(origin+'/*'); await ask({do:'connect',origin}); }
      gone.resolve();
    }
    return answer;
  };
  void service.ask('provider.update',push);
  await gone.promise;
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(writes(instance),[]);
  assert.equal(marker(),undefined);
  if (!reconnect) return;
  chrome.scripting.executeScript=i=>chrome.execute(i);
  assert.equal((await service.ask('provider.update',push)).result.revision,'8','a new push works');
});

test('a worker that is stopped during the checks of a push sends nothing, and the next one waits',async t=>{
  const {instance}=setup();
  const service=await connected();
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const reached=Promise.withResolvers();
  chrome.scripting.executeScript=i=>{
    if (!decodeURIComponent(i.args?.[1] ?? '').includes('^name=sys_update_set')) return chrome.execute(i);
    reached.resolve();
    return new Promise(()=>{});
  };
  void service.ask('provider.update',push);
  await reached.promise;
  assert.equal(marker()?.phase,'push');
  chrome.reloadExtension();
  chrome.scripting.executeScript=i=>chrome.execute(i);
  const next=await connected();
  // The new worker cannot know that nothing was sent.
  now+=119999;
  assert.equal((await next.ask('provider.update',push)).error?.data.outcome,'provider_unavailable');
  now++;
  assert.equal((await next.ask('provider.update',push)).result?.revision,'8');
  assert.equal(writes(instance).length,1);
  assert.equal(marker(),undefined);
});

test('a push sends nothing if the marker of an earlier write cannot be read',async()=>{
  const {instance}=setup();
  const service=await connected();
  const get=chrome.storage.session.get;
  let failed=0;
  chrome.storage.session.get=async name=>{ if (!failed++) throw Error('no'); return get(name); };
  assert.equal((await service.ask('provider.update',push)).error?.data.outcome,'provider_unavailable');
  assert.equal(failed,1);
  assert.deepEqual(writes(instance),[]);
});

test('recovery names a running push, and two popups at once get the same answer',async()=>{
  const {instance,tab}=setup();
  const service=await connected();
  let during;
  instance.before=(_,method)=>{ if (method==='PATCH') during=stateFor(tab); };
  await service.ask('provider.update',push);
  assert.deepEqual((await during).recovery,{ok:false,problem:'push_in_progress'});
  instance.before=(_,method)=>method==='PUT'?{timeout:true}:undefined;
  await ask(change);
  const [one,two]=await Promise.all([stateFor(tab),stateFor(tab)]);
  assert.equal(one.recovery.problem,'pending');
  assert.deepEqual(two.recovery,one.recovery);
});

for (const phase of ['push','updateset']) test('a marker from the future does not count and is removed: '+phase,async()=>{
  const {instance,tab}=setup();
  const service=await connected();
  instance.tables.sys_user_preference[0].value=setGlobalDef;
  const previous={setId:ids.set,setName:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'};
  const future={origin,phase,...(phase==='push'?{}:{target:setGlobalDef,scopeId:'global',previous}),time:Date.now()+86400000};
  await chrome.storage.session.set({['switch:'+origin]:future});
  assert.equal((await stateFor(tab)).recovery,undefined);
  assert.equal(marker(),undefined);
  assert.equal(chrome.storage.session.data['undo:'+origin],undefined);
  await chrome.storage.session.set({['switch:'+origin]:future});
  assert.equal((await ask({...change,target:{id:ids.set,name:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'}})).ok,true);
  await chrome.storage.session.set({['switch:'+origin]:future});
  assert.equal((await service.ask('provider.update',push)).result.revision,'8');
  assert.equal(marker(),undefined);
});

const huge='a'.repeat((8<<20)+1);
for (const kind of ['application','updateset','PATCH']) {
  for (const status of [502,504,200,403]) {
    const kept=status>=500;
    test(`oversized ${status} to ${kind} ${kept?'blocks':'does not block'} the next push and switch`,async()=>{
      const {instance}=setup();
      const service=await connected();
      instance.before=(p,m)=>{
        if (kind==='PATCH' ? m==='PATCH' : m==='PUT' && p.endsWith('/'+kind)) {
          return {status,type:'text/plain',body:huge};
        }
      };
      if (kind==='PATCH') {
        assert.equal((await service.ask('provider.update',push)).error.data.outcome,'instance_unavailable');
      } else {
        await ask(change);
      }
      instance.before=()=>{};
      assert.equal(Boolean(marker()),kept);
      const nextPush=await service.ask('provider.update',push);
      if (kept) assert.equal(nextPush.error?.data.outcome,'provider_unavailable');
      else if (kind!=='updateset') assert.equal(nextPush.result?.revision,'8');
      const nextSwitch=await ask(change);
      assert.equal(nextSwitch.problem==='pending',kept);
    });
  }
}
