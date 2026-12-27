import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {Service} from './service.mjs';
import {values} from '../dist/lookup.js';
import {inPage} from '../dist/provider.js';
import {start} from '../dist/background.js';

function setup() {
  const instance=new Instance();
  instance.tables.incident=[{
    sys_id:ids.record,
    short_description:'Printer <b>jam</b>',
    caller_id:ids.user,
    priority:'2',
    notes:'line1\nline2',
    caret:'a^b',
    description:''
  }];
  instance.shown['incident.caller_id']='Dev Example';
  instance.links['incident.caller_id']=`${origin}/api/now/table/sys_user/${ids.user}`;
  globalThis.chrome=new Chrome(instance);
  const tab=chrome.tab('/incident.do?sys_id='+ids.record,{
    active:true,
    g_form:{getTableName:()=>'incident',getUniqueValue:()=>ids.record,isNewRecord:()=>false}
  });
  return {instance,tab};
}

test('values with origin includes same-origin valid reference table and rejects foreign or malformed links',async()=>{
  const {instance,tab}=setup();
  instance.tables.incident[0].evil_ref=ids.other;
  instance.links['incident.evil_ref']=`https://evil.example/api/now/table/sys_user/${ids.other}`;
  instance.tables.incident[0].bad_table=ids.other;
  instance.links['incident.bad_table']=`${origin}/api/now/table/Bad-Table/${ids.other}`;
  const fields=await inPage(tab.id,origin,fetch=>values(fetch,'incident',ids.record,origin));
  const caller=fields.find(f=>f.name==='caller_id');
  assert.equal(caller.refTable,'sys_user');
  assert.equal(caller.display,'Dev Example');
  assert.equal(fields.find(f=>f.name==='evil_ref').refTable,undefined);
  assert.equal(fields.find(f=>f.name==='bad_table').refTable,undefined);
  const url=new URL(instance.calls[1],origin);
  assert.equal(url.searchParams.get('sysparm_exclude_reference_link'),'false');
});

test('background registers content script on connect, injects open tabs, removes on disconnect and restores on startup',async()=>{
  const {tab}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=(m,sender={id:chrome.runtime.id})=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,sender,resolve));
  await new Promise(setImmediate);
  assert.equal(chrome.scripts.size,0,'nothing registered before connect');

  await ask({do:'connect',origin});
  const reg=chrome.scripts.get('nowsync-form-fields');
  assert.ok(reg,'content script registered');
  assert.deepEqual(reg.matches,[origin+'/*']);
  assert.equal(reg.allFrames,true);
  assert.equal(reg.world,'ISOLATED');
  assert.deepEqual(reg.js,['form-fields.js']);
  assert.ok(chrome.injected.some(i=>i.tabId===tab.id && i.files.includes('form-fields.js') && i.allFrames && i.world==='ISOLATED'),'injected into open tab');

  await ask({do:'disconnect',origin});
  assert.equal(chrome.scripts.size,0,'unregistered on disconnect');
  assert.ok(chrome.sent.some(s=>s.tabId===tab.id && s.message.do==='fields-disconnect'),'told open tab to tear down');

  // Restore on browser start
  chrome.granted.add(origin+'/*');
  chrome.storage.local.data.origins=[origin];
  start();
  await new Promise(r=>setTimeout(r,20));
  assert.equal(chrome.scripts.get('nowsync-form-fields')?.matches?.[0],origin+'/*');
});

test('background double-click preference is stored in local storage and returned in state',async()=>{
  const {tab}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,{id:chrome.runtime.id},resolve));
  await ask({do:'connect',origin});
  let st=await ask({do:'state',tabId:tab.id,url:tab.url});
  assert.equal(st.doubleClick,true);
  await ask({do:'double-click',enabled:false});
  assert.equal(chrome.storage.local.data.doubleClickFields,false);
  st=await ask({do:'state',tabId:tab.id,url:tab.url});
  assert.equal(st.doubleClick,false);
});

test('background form-fields reads only the inspected record for connected origins, never stores values, and blocks forged messages',async()=>{
  const {instance,tab}=setup();
  chrome.granted.add(origin+'/*');
  const service=new Service(chrome);
  start();
  const ask=(m,sender)=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,sender,resolve));
  await ask({do:'connect',origin},{id:chrome.runtime.id});
  instance.calls.length=0;

  // Content script tries to pass a different table/sys_id: worker ignores it and reads inspected incident
  const reply=await ask(
    {do:'form-fields',table:'sys_user',sys_id:ids.user},
    {id:chrome.runtime.id,tab:{id:tab.id,url:tab.url},url:tab.url}
  );
  assert.equal(reply.record.table,'incident');
  assert.equal(reply.record.id,ids.record);
  assert.ok(reply.fields.some(f=>f.name==='short_description' && f.value==='Printer <b>jam</b>'));
  assert.ok(reply.fields.some(f=>f.name==='caller_id' && f.refTable==='sys_user'));
  assert.equal(typeof reply.readAt,'number');
  // Values never stored in local/session storage or sent to native service
  assert.ok(!JSON.stringify(chrome.storage.local.data).includes('Printer'));
  assert.ok(!JSON.stringify(chrome.storage.session.data).includes('Printer'));
  assert.ok(!JSON.stringify(service.received).includes('Printer'));

  // Content script from unconnected origin is refused
  instance.calls.length=0;
  const evil=await ask(
    {do:'form-fields'},
    {id:chrome.runtime.id,tab:{id:tab.id,url:'https://evil.example/incident.do'},url:'https://evil.example/incident.do'}
  );
  assert.equal(evil.problem,'not_connected');
  assert.equal(instance.calls.length,0);

  // Content script cannot call popup-only actions like disconnect or open
  const forged=await ask(
    {do:'disconnect',origin},
    {id:chrome.runtime.id,tab:{id:tab.id,url:tab.url},url:tab.url}
  );
  assert.equal(forged.problem,'not_allowed');
  assert.equal(chrome.scripts.size,1,'still connected');
});

test('background form-fields returns unsaved without API request on new record',async()=>{
  const {instance}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=(m,sender)=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,sender,resolve));
  await ask({do:'connect',origin},{id:chrome.runtime.id});
  const newTab=chrome.tab('/incident.do?sys_id=-1',{
    g_form:{getTableName:()=>'incident',getUniqueValue:()=>ids.other,isNewRecord:()=>true}
  });
  instance.calls.length=0;
  const reply=await ask({do:'form-fields'},{id:chrome.runtime.id,tab:{id:newTab.id,url:newTab.url},url:newTab.url});
  assert.equal(reply.unsaved,true);
  assert.equal(instance.calls.length,0,'no API request for unsaved record');
});

test('show-fields command sends toggle-fields with via=keyboard only on connected origins',async()=>{
  const {tab}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,{id:chrome.runtime.id},resolve));
  await chrome.commands.onCommand.emit('show-fields',tab);
  assert.equal(chrome.sent.length,0,'ignored before connect');
  await ask({do:'connect',origin});
  chrome.sent.length=0;
  await chrome.commands.onCommand.emit('show-fields',tab);
  assert.deepEqual(chrome.sent,[{tabId:tab.id,message:{do:'toggle-fields',via:'keyboard'}}]);
  assert.equal(chrome.badge,'');
});
