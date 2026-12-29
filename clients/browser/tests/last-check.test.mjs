// What a push checks between its marker and the PATCH, and what it leaves behind when nothing was sent.
import {beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {update} from '../dist/provider.js';
import {Chrome} from './chrome.mjs';
import {Instance,ids,origin} from './instance.mjs';
let remote, browser;
beforeEach(()=>{remote=new Instance();browser=globalThis.chrome=new Chrome(remote);browser.granted.add(origin+'/*');browser.tab('/now/nav/ui/home')});
const change={origin,table:'sys_script_include',recordId:ids.record,field:'script',text:'next',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op'};
const key='switch:'+origin;
const marker=()=>browser.storage.session.data[key];
const patches=()=>remote.calls.filter(c=>c.startsWith('PATCH'));
const tableOf=path=>new URL(path,origin).pathname.split('/')[4];
const refused=(promise,outcome)=>assert.rejects(promise,e=>e.outcome===outcome && e.message===outcome);

// Everything that was read before the marker was stored can be out of date by then.
for (const [name,alter] of [
  ['the current set',()=>{remote.tables.sys_user_preference[0].value=ids.other;}],
  ['the user',()=>{remote.user={sys_id:ids.other,name:'Other'};}],
  ['the revision',()=>{remote.record.sys_mod_count='8';}],
  ['the state of the set',()=>{remote.tables.sys_update_set[0].state='complete';}],
]) test('a change while the marker is stored sends nothing: '+name,async()=>{
  const {session}=browser.storage, set=session.set;
  session.set=async values=>{await set(values);alter();};
  await refused(update(change),'update_rejected');
  assert.deepEqual(patches(),[]);
  assert.equal(marker(),undefined);
});

// Another sign-in or an impersonation can come between the checks. The new user may be allowed to read the preferences of the old one.
for (const at of ['sys_update_set','sys_script_include','sys_user_preference']) test('another user since the first check sends nothing: at '+at,async()=>{
  remote.before=(path,method)=>{ if (method==='GET' && tableOf(path)===at) remote.user={sys_id:ids.other,name:'Admin',user_name:'admin'}; };
  await refused(update(change),'update_rejected');
  assert.deepEqual(patches(),[]);
  assert.equal(marker(),undefined);
});

// The marker takes its time before it is stored. A PATCH after the deadline could arrive when the marker no longer counts.
test('the time to store the marker counts for the deadline',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const {session}=browser.storage, set=session.set;
  session.set=async values=>{await set(values);t.mock.timers.setTime(Date.now()+18000);};
  await refused(update(change),'timeout');
  assert.deepEqual(remote.calls,[]);
  assert.equal(marker(),undefined);
});

test('first the marker, then every check, then the PATCH',async()=>{
  const steps=[], {session}=browser.storage, set=session.set;
  session.set=async values=>{await set(values);steps.push('marker');};
  remote.before=(path,method)=>{steps.push(method+' '+tableOf(path));assert.equal(marker()?.phase,'push');};
  await update(change,()=>{steps.push('connected');return true;});
  assert.deepEqual(steps,['marker','GET sys_user','GET sys_update_set','GET sys_script_include','GET sys_user_preference','GET sys_user','connected','PATCH sys_script_include']);
  assert.equal(marker(),undefined);
});

for (const [name,alter] of [
  ['a closed set',()=>{remote.tables.sys_update_set[0].state='complete';}],
  ['a set of another application',()=>{remote.tables.sys_update_set[0].application='global';}],
  ['a set without a readable application',()=>remote.hidden.add('sys_update_set.application')],
  ['a record that moved to another scope',()=>{remote.record.sys_scope='global';}],
]) test(name+' is refused before anything is sent',async()=>{
  alter();
  await refused(update(change),'update_rejected');
  assert.deepEqual(patches(),[]);
  assert.equal(marker(),undefined);
});

for (const table of ['sys_user','sys_update_set','sys_script_include','sys_user_preference']) for (const [name,answer,outcome] of [
  ['a timeout',{timeout:true},'timeout'],['a server error',{status:500,type:'text/plain',body:'no'},'instance_unavailable'],
  ['a sign-in page',{status:200,type:'text/html',body:'<html>'},'not_signed_in'],['a lost tab',undefined,'tab_unavailable'],
]) test(`${name} at ${table} sends nothing and holds nothing back`,async()=>{
  // The marker of an earlier switch comes back as it was.
  const earlier={origin,phase:'updateset',target:ids.other,scopeId:ids.scope,time:Date.now()-130000};
  await browser.storage.session.set({[key]:earlier});
  let moved=0;
  remote.before=path=>{
    if (tableOf(path)!==table) return;
    if (!answer) browser.open[0].document='moved'+moved++;
    return answer;
  };
  await refused(update(change),outcome);
  assert.deepEqual(patches(),[]);
  assert.deepEqual(marker(),earlier);
});

test('the checks start again in the next tab, and the PATCH is sent once',async()=>{
  browser.open=[];
  browser.tab('/',{g_ck:'old',active:true});browser.tab('/now/workspace');
  assert.equal((await update(change)).revision,'8');
  assert.equal(patches().length,1);
  assert.equal(marker(),undefined);
});
