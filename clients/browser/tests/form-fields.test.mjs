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
    active:true,labels:['label.incident.short_description'],unique:ids.record,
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
    chrome.sender(tab)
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
    chrome.sender(tab)
  );
  assert.equal(forged.problem,'not_allowed');
  assert.equal(chrome.scripts.size,2,'still connected');
  assert.ok(chrome.scripts.has('nowsync-form-fields') && chrome.scripts.has('nowsync-command-palette'));
});

test('background form-fields returns unsaved without API request on new record',async()=>{
  const {instance}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=(m,sender)=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,sender,resolve));
  await ask({do:'connect',origin},{id:chrome.runtime.id});
  const newTab=chrome.tab('/incident.do?sys_id=-1',{
    labels:['label.incident.short_description'],unique:ids.other,
    g_form:{getTableName:()=>'incident',getUniqueValue:()=>ids.other,isNewRecord:()=>true}
  });
  instance.calls.length=0;
  const reply=await ask({do:'form-fields'},chrome.sender(newTab));
  assert.equal(reply.unsaved,true);
  assert.equal(instance.calls.length,0,'no API request for unsaved record');
});

test('a new form without any sys_id in its URL is unsaved too',async()=>{
  const {instance,fields}=await connected();
  const tab=chrome.tab('/incident.do',{labels:['label.incident.short_description'],unique:ids.other,
    g_form:{getTableName:()=>'incident',getUniqueValue:()=>ids.other,isNewRecord:()=>true}});
  assert.deepEqual(await fields(chrome.sender(tab)),{unsaved:true});
  assert.deepEqual(instance.calls,[]);
});

test('show-fields command sends toggle-fields with via=keyboard only on connected origins',async()=>{
  const {tab}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,{id:chrome.runtime.id},resolve));
  await Promise.all(chrome.commands.onCommand.emit('show-fields',tab));
  assert.equal(chrome.sent.length,0,'ignored before connect');
  await ask({do:'connect',origin});
  chrome.sent.length=0;
  await Promise.all(chrome.commands.onCommand.emit('show-fields',tab));
  assert.deepEqual(chrome.sent,[{tabId:tab.id,documentId:tab.document,message:{do:'toggle-fields',via:'keyboard'}}]);
  assert.equal(chrome.badge,'');
});
async function connected() {
  const {instance,tab}=setup();
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  const ask=(m,sender={id:chrome.runtime.id})=>new Promise(resolve=>chrome.runtime.onMessage.emit(m,sender,resolve));
  await ask({do:'connect',origin});
  instance.calls.length=0;
  const fields=(sender=chrome.sender(tab),passwords=[])=>ask({do:'form-fields',passwords},sender);
  return {tab,instance,ask,fields};
}

test('a connected frame in a foreign tab cannot read a record',async()=>{
  const {tab,instance,fields}=await connected();
  const sender=chrome.sender(tab);
  sender.tab.url='https://other.example/';
  assert.equal((await fields(sender)).problem,'not_connected');
  assert.deepEqual(instance.calls,[]);
});

test('only the classic document receives either toggle or its own values',async()=>{
  const {tab,ask,fields,instance}=await connected();
  const main=chrome.frame(tab,tab.url,{main:true,g_form:tab.g_form,labels:tab.labels,unique:ids.record});
  tab.url=origin+'/classic';
  tab.labels=[];
  delete tab.g_form;
  const dialog=chrome.frame(tab,'/sys_user.do?sys_id='+ids.user,{labels:['label.sys_user.name'],unique:ids.user});
  assert.equal((await fields(chrome.sender(tab,dialog))).problem,'no_record');
  assert.deepEqual(instance.calls,[]);
  await Promise.all(chrome.commands.onCommand.emit('show-fields',tab));
  await ask({do:'toggle-fields',origin,tabId:tab.id});
  assert.deepEqual(chrome.sent.map(m=>[m.documentId,m.message.via]),[[main.document,'keyboard'],[main.document,'popup']]);
  assert.equal((await fields(chrome.sender(tab,main))).record.id,ids.record);
  instance.calls.length=0;
  chrome.frame(tab,main.url,{main:true,labels:main.labels,unique:ids.record,g_form:main.g_form});
  assert.equal((await fields(chrome.sender(tab,main))).problem,'no_record');
  assert.deepEqual(instance.calls,[]);
});

for (const phase of ['start','connect']) {
  test(phase+': failed and hanging injections do not block registration, later tabs or messages',async()=>{
    const {tab}=setup();
    const failed=chrome.tab('/closed',{injectionFailed:true});
    const hung=chrome.tab('/blocked',{hung:true,status:'loading'});
    chrome.open=[failed,hung,tab];
    chrome.granted.add(origin+'/*');
    if (phase==='start') chrome.storage.local.data.origins=[origin];
    const service=new Service(chrome);
    start();
    const replies=[];
    if (phase==='connect') chrome.runtime.onMessage.emit({do:'connect',origin},{id:chrome.runtime.id},r=>replies.push(r));
    await new Promise(setImmediate);
    assert.deepEqual(chrome.injected.map(i=>i.tabId),[failed.id,failed.id,hung.id,hung.id,tab.id,tab.id]);
    assert.ok(service.received.some(([method])=>method==='provider.register'));
    if (phase==='connect') assert.deepEqual(replies,[{}]);
    chrome.runtime.onMessage.emit({do:'form-fields'},chrome.sender(tab),r=>replies.push(r));
    await new Promise(setImmediate);
    assert.equal(replies.at(-1)?.record?.id,ids.record);
  });
}

test('hash and pushState keep the form usable, but a conflicting record URL does not',async()=>{
  const {tab,instance,fields}=await connected();
  const loaded=tab.url;
  for (const suffix of ['#section','&view=other']) {
    tab.url=loaded+suffix;
    assert.equal(chrome.sender(tab).url,loaded);
    assert.equal((await fields()).record?.id,ids.record);
  }
  tab.url=origin+'/incident.do?sys_id='+ids.other;
  instance.calls.length=0;
  assert.deepEqual(await fields(),{problem:'no_record'});
  assert.deepEqual(instance.calls,[]);
});

test('a same-document record change during the read discards the first record',async()=>{
  const {tab,instance,fields}=await connected();
  instance.before=path=>{
    if (!path.includes('/incident/')) return;
    tab.url=origin+'/incident.do?sys_id='+ids.other;
    tab.g_form.getUniqueValue=()=>ids.other;
    tab.unique=ids.other;
  };
  assert.deepEqual(await fields(),{problem:'no_record'});
  assert.equal(tab.unique,ids.other);
});

test('a loading subframe does not delay either check of the form',async()=>{
  const {tab,fields}=await connected();
  chrome.frame(tab,'/loading',{loading:true});
  assert.equal((await fields()).record?.id,ids.record);
});

test('disconnect during the read with the same document still open drops the reply',async()=>{
  const {instance,ask,fields}=await connected();
  let disconnected;
  instance.before=path=>{if(path.includes('/incident/')) disconnected=ask({do:'disconnect',origin})};
  assert.deepEqual(await fields(),{problem:'no_record'});
  assert.deepEqual(await disconnected,{});
});

for (const fault of ['silent inspect','page names another record','page names another table','page calls a saved URL new','wrong label','unique id','duplicate control','conflicting query','document','frame']) {
  test('no read or unsaved claim: '+fault,async()=>{
    const {tab,instance,fields}=await connected();
    const sender=chrome.sender(tab);
    const claims={'silent inspect':[],'page names another record':[{result:{record:{table:'incident',id:ids.other}}}],
      'page names another table':[{result:{record:{table:'sys_user',id:ids.record}}}],
      'page calls a saved URL new':[{result:{newRecord:true}}]};
    if (claims[fault]) {
      const execute=chrome.scripting.executeScript;
      chrome.scripting.executeScript=i=>i.func?.name!=='look'?execute(i):Promise.resolve(claims[fault]);
    }
    if (fault==='wrong label') tab.labels=['label.sys_user.name'];
    if (fault==='unique id') tab.unique=ids.other;
    if (fault==='duplicate control') tab.duplicateUnique=true;
    if (fault==='conflicting query') tab.url+='&sysparm_query=sys_id='+ids.other;
    if (fault==='document') sender.documentId='old';
    if (fault==='frame') sender.frameId=10;
    assert.deepEqual(await fields(sender),{problem:'no_record'});
    assert.deepEqual(instance.calls,[]);
  });
}

test('a replaced child document gets no late values',async()=>{
  const {tab,instance,fields}=await connected();
  const main=chrome.frame(tab,tab.url,{main:true,labels:tab.labels,unique:ids.record,g_form:tab.g_form});
  tab.url=origin+'/classic'; tab.labels=[];
  instance.before=path=>{if(path.includes('/incident/')) main.document='new'};
  assert.deepEqual(await fields(chrome.sender(tab,main)),{problem:'no_record'});
  assert.ok(instance.calls.some(path=>path.includes('/incident/')));
});

test('the worker strips typed and named secrets, including display text and links',async()=>{
  const {tab,instance,fields}=await connected();
  const names=['key','pin','user_password','passwd1','clientSecret','session_token'];
  for (const name of names) {
    instance.tables.incident[0][name]='private';
    instance.shown['incident.'+name]='masked';
  }
  const reply=await fields(chrome.sender(tab),['key','pin']);
  assert.doesNotMatch(JSON.stringify(reply),/private|masked/);
  for (const name of names) assert.deepEqual(reply.fields.find(f=>f.name===name),{name,hidden:true});
});

test('null and odd fields leave good rows intact without relaxing sys_id',async()=>{
  const {instance,fields}=await connected();
  const row={sys_id:{value:ids.record},good:{value:'ok'},bad:null,odd:{value:[],display_value:'discard'}};
  instance.before=path=>path.includes('/incident/')?{status:200,type:'application/json',body:JSON.stringify({result:row})}:undefined;
  assert.deepEqual((await fields()).fields,[{name:'bad',unavailable:true},{name:'good',value:'ok'},
    {name:'odd',unavailable:true},{name:'sys_id',value:ids.record}]);
  row.sys_id=null;
  assert.equal((await fields()).problem,'invalid_reply');
});

test('permissions lost while the worker was asleep also clear saved access',async()=>{
  setup();
  chrome.storage.local.data.origins=[origin];
  await chrome.alarms.create('reconnect',{periodInMinutes:1});
  start();
  await new Promise(setImmediate);
  assert.deepEqual(chrome.storage.local.data.origins,[]);
  assert.equal(chrome.alarms.list.has('reconnect'),false);
});

test('no value leaves the worker while the page of the form is still being read',async()=>{
  const {tab,instance,fields}=await connected();
  tab.loading=true;
  assert.deepEqual(await fields(),{problem:'no_record'});
  assert.deepEqual(instance.calls,[],'nothing is even asked');
});

test('the worker finds the password fields itself, before and after the read, whatever the message says',async()=>{
  const {tab,instance,fields}=await connected();
  for (const name of ['pin','code','shut','late']) instance.tables.incident[0][name]='private';
  tab.labels=[...tab.labels,'label.incident.pin'];
  tab.types={'label.incident.pin':'password2'};
  tab.passwordInputs=['incident.code','sys_readonly.incident.shut'];
  instance.before=path=>{
    if (!path.includes('/incident/')) return;
    tab.labels=['label.incident.short_description','label.incident.late']; // pin is gone
    tab.types['label.incident.late']='password';
  };
  const reply=await fields();
  assert.doesNotMatch(JSON.stringify(reply),/private/);
  for (const name of ['pin','code','shut','late']) assert.deepEqual(reply.fields.find(f=>f.name===name),{name,hidden:true});
  assert.ok(reply.fields.some(f=>f.name==='priority' && f.value==='2'));
});
