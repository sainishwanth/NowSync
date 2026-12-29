import {afterEach,beforeEach,mock,test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../dist/background.js';
import {Chrome} from './chrome.mjs';
import {Instance,ids,origin,token} from './instance.mjs';
import {Service,opened,refuse} from './service.mjs';
const other='https://acmetest.service-now.com', form='/sys_script_include.do?sys_id='+ids.record;
const target={origin,table:'sys_script_include',recordId:ids.record};
let remote, browser, service;
beforeEach(()=>{
  mock.timers.enable({apis:['setTimeout','Date']});
  remote=new Instance();browser=globalThis.chrome=new Chrome(remote);service=new Service(browser);
});
afterEach(()=>mock.timers.reset());
// Everything in these tests is in memory, so work is over after a number of turns, never after a time.
async function settled() { for (let i=0;i<60;i++) await new Promise(setImmediate); }
const say=m=>new Promise(resolve=>browser.runtime.onMessage.emit(m,{id:browser.runtime.id},resolve));
const state=tab=>say({do:'state',tabId:tab.id,url:tab.url});
const open=(tab,more)=>say({do:'open',tabId:tab.id,...target,...more});
async function connected(at=origin) {
  browser.granted.add(at+'/*');
  await say({do:'connect',origin:at});
}

test('nothing starts and nothing is requested before an instance is connected',async()=>{
  browser.tab(form);start();await settled();
  assert.equal(browser.ports.length,0);assert.equal(remote.calls.length,0);assert.equal(browser.alarms.list.size,0);
});
test('connecting introduces the browser and registers the instance once',async()=>{
  const tab=browser.tab(form,{active:true});start();
  await connected();
  const [hello]=service.sent('session.hello');
  assert.equal(hello.kind,'browser');assert.equal(hello.major,1);assert.equal(hello.minor,1);
  assert.deepEqual(hello.wanted.map(w=>w.name),['provider.register','provider.read','provider.identity','provider.update','provider.capture','provider.scope','provider.list','provider.updates','field.open','provider.reviewPage','provider.find']);
  assert.deepEqual(service.sent('provider.register').map(i=>[i.origin,i.user.id,i.production]),[[origin,ids.user,false]]);
  const s=await state(tab);
  assert.equal(s.connected,true);assert.equal(s.host,'ready');assert.equal(s.instance.user.name,'Dev Example');
  assert.deepEqual(s.look.record,{table:'sys_script_include',id:ids.record});
  assert.equal(service.sent('provider.register').length,1);
});
test('without the permission there is no connection',async()=>{
  browser.tab(form);start();
  await say({do:'connect',origin});
  assert.equal(browser.ports.length,0);
});
test('the permission prompt may close the popup; the worker then finishes the connection',async()=>{
  browser.tab(form);start();
  await say({do:'expect',origin});
  browser.granted.add(other+'/*');browser.permissions.onAdded.emit({origins:[other+'/*']});await settled();
  assert.equal(browser.ports.length,0,'only the origin that the user clicked');
  browser.granted.add(origin+'/*');browser.permissions.onAdded.emit({origins:[origin+'/*']});await settled();
  assert.equal(service.sent('provider.register')[0].origin,origin);
});
test('the update set changed: the newest registration replaces the old one',async()=>{
  const tab=browser.tab(form);start();await connected();
  remote.tables.sys_update_set[0].name='Other work';
  await state(tab);
  assert.deepEqual(service.sent('provider.register').map(i=>i.updateSet.name),['Greeting work','Other work']);
});
test('an instance is registered as soon as its tab is there and signed in',async()=>{
  start();await connected();
  assert.equal(service.sent('provider.register').length,0);
  const tab=browser.tab('/login.do');remote.signedIn=false;
  browser.tabs.onUpdated.emit(tab.id,{status:'complete'},tab);await settled();
  assert.equal(service.sent('provider.register').length,0);
  remote.signedIn=true;
  browser.tabs.onUpdated.emit(tab.id,{status:'complete'},tab);await settled();
  assert.equal(service.sent('provider.register').length,1);
  const before=remote.calls.length;
  browser.tabs.onUpdated.emit(tab.id,{status:'complete'},tab);await settled();
  assert.equal(remote.calls.length,before,'page loads cost nothing afterwards');
});

test('answers a read with the exact text',async()=>{
  browser.tab(form);start();await connected();
  const {result}=await service.ask('provider.read',{...target,fields:['script']});
  assert.deepEqual(result.fields,[{field:'script',access:'present',text:remote.record.script}]);
});
test('refuses origins that are not connected and fields that are not on its own list',async()=>{
  browser.tab(form);browser.tab(other+'/');start();await connected();
  const outcome=async(params,method='provider.read')=>(await service.ask(method,params)).error.data.outcome;
  const calls=remote.calls.length;
  assert.equal(await outcome({...target,origin:other,fields:['script']}),'provider_unavailable');
  assert.equal(await outcome({origin:other},'provider.identity'),'provider_unavailable');
  assert.equal(await outcome({...target,fields:['script','password']}),'unsupported_field');
  assert.equal(await outcome({...target,table:'sys_user',fields:['name']}),'unsupported_field');
  assert.equal(remote.calls.length,calls);
});
test('lists a scope only for a connected origin and a table on its own list',async()=>{
  browser.tab(form);start();await connected();
  remote.tables.sys_metadata=[{sys_class_name:'sys_script_include',sys_scope:'global'}];
  remote.tables.sys_script_include=[{sys_id:ids.record,name:'Greeting',sys_class_name:'sys_script_include',sys_scope:'global'}];
  const page={origin,table:'sys_script_include',scopeId:'global',offset:0,limit:1000};
  assert.deepEqual((await service.ask('provider.scope',{origin,scope:'global'})).result.tables,[{table:'sys_script_include',count:1}]);
  assert.deepEqual((await service.ask('provider.list',page)).result.records,[{id:ids.record,name:'Greeting'}]);
  const calls=remote.calls.length, outcome=async(method,params)=>(await service.ask(method,params)).error.data.outcome;
  assert.equal(await outcome('provider.scope',{origin:other,scope:'global'}),'provider_unavailable');
  assert.equal(await outcome('provider.list',{...page,table:'sys_user'}),'unsupported_field');
  assert.equal(await outcome('provider.scope',{origin,scope:'global^ORDERBYname'}),'invalid_params');
  assert.equal(await outcome('provider.list',{...page,limit:5000}),'invalid_params');
  assert.equal(remote.calls.length,calls);
});
test('lists an update set only for a connected origin',async()=>{
  browser.tab(form);start();await connected();
  remote.tables.sys_update_xml=[{sys_id:ids.other,name:'sys_script_include_'+ids.record,target_name:'Greeting',update_set:ids.set}];
  const page={origin,updateSetId:ids.set,offset:0,limit:1000};
  assert.deepEqual((await service.ask('provider.updates',page)).result.entries,[{id:ids.other,table:'sys_script_include',recordId:ids.record,name:'Greeting'}]);
  const calls=remote.calls.length, outcome=async params=>(await service.ask('provider.updates',params)).error.data.outcome;
  assert.equal(await outcome({...page,origin:other}),'provider_unavailable');
  assert.equal(await outcome({...page,updateSetId:ids.set+'^ORDERBYname'}),'invalid_params');
  assert.equal(await outcome({...page,limit:5000}),'invalid_params');
  assert.equal(remote.calls.length,calls);
});
test('reviews an update set only for a connected origin and only with names that are no query',async()=>{
  browser.tab(form);start();await connected();
  const name='sys_script_include_'+ids.record;
  remote.tables.sys_update_xml=[{sys_id:ids.other,name,target_name:'Greeting',update_set:ids.set}];
  const page={origin,updateSetId:ids.set,offset:0,limit:1000};
  assert.deepEqual((await service.ask('provider.reviewPage',page)).result.entries,[{id:ids.other,name,targetName:'Greeting'}]);
  assert.deepEqual((await service.ask('provider.reviewPage',{...page,names:[name]})).result.entries,[]);
  const calls=remote.calls.length, outcome=async params=>(await service.ask('provider.reviewPage',params)).error.data.outcome;
  assert.equal(await outcome({...page,origin:other}),'provider_unavailable');
  for (const more of [{updateSetId:ids.set+'^ORDERBYname'},{limit:5000},{limit:0},{offset:-1},{fields:['payload']},{names:[]},{names:name},{names:Array(51).fill(name)},
    ...['a^b','a,b','javascript:gs.x()','','a b','-a','x'.repeat(161),7].map(bad=>({names:[name,bad]}))]) assert.equal(await outcome({...page,...more}),'invalid_params',JSON.stringify(more).slice(0,80));
  assert.equal(remote.calls.length,calls);
});
test('signed out, closed tab and denied fields are told apart',async()=>{
  browser.tab(form);start();await connected();
  const ask=()=>service.ask('provider.read',{...target,fields:['script']});
  remote.denied.add('sys_script_include');
  assert.equal((await ask()).result.fields[0].access,'denied');
  remote.signedIn=false;
  assert.equal((await ask()).error.data.outcome,'not_signed_in');
  browser.open=[];
  assert.equal((await ask()).error.data.outcome,'tab_unavailable');
});
test('another user signed in: the read says who, and the instance is registered again',async()=>{
  browser.tab(form);start();await connected();
  remote.user={sys_id:ids.other,name:'Other'};
  assert.equal((await service.ask('provider.read',{...target,fields:['script']})).result.userId,ids.other);
  await settled();
  assert.deepEqual(service.sent('provider.register').map(i=>i.user.id),[ids.user,ids.other]);
  remote.user={sys_id:ids.user,name:'Dev Example'};
  assert.equal((await service.ask('provider.identity',{origin})).result.user.id,ids.user);
  await settled();
  assert.equal(service.sent('provider.register').at(-1).user.id,ids.user);
});

test('a lost service is connected again with growing pauses, then once a minute',async()=>{
  browser.tab(form);start();await connected();
  service.reason='Native host has exited.';
  service.kill();await settled();
  const pauses=[];
  for (let i=0;i<4;i++) {
    const before=browser.ports.length;let waited=0;
    while (browser.ports.length===before && waited<60000) {mock.timers.tick(500);waited+=500;await settled()}
    pauses.push(waited);
  }
  assert.deepEqual(pauses,[1000,3000,10000,60000],'the last pause has no timer');
  assert.equal(browser.alarms.list.get('reconnect').periodInMinutes,1);
  service.reason=undefined;
  browser.alarms.onAlarm.emit({name:'reconnect'});await settled();
  assert.equal(service.sent('provider.register').length,2);
  const ports=browser.ports.length;
  browser.alarms.onAlarm.emit({name:'reconnect'});await settled();
  assert.equal(browser.ports.length,ports,'a live connection is left alone');
});
test('an open that is interrupted fails cleanly and the next one works',async()=>{
  const tab=browser.tab(form);start();await connected();
  service.answers['field.open']=()=>new Promise(()=>{});
  const interrupted=open(tab);await settled();
  service.kill();
  assert.deepEqual(await interrupted,{problem:'provider_disconnected',host:'connecting'});
  service.answers['field.open']=()=>opened;
  assert.equal((await open(tab)).result.route,'delivered');
});
test('a suspended worker comes back from what it stored, which holds no script and no token',async()=>{
  const tab=browser.tab(form);start();await connected();await open(tab);
  const stored=JSON.stringify([browser.storage.local.data,browser.storage.session.data]);
  assert.ok(!stored.includes('saved'));assert.ok(!stored.includes(token));
  const client=service.sent('session.hello')[0].clientId;
  // The browser drops the worker's memory and its port. The next event starts it again.
  service.port.gone=true;
  const next=new Chrome(remote);
  Object.assign(next,{open:browser.open,granted:browser.granted,storage:browser.storage});
  browser=globalThis.chrome=next;service=new Service(browser);
  start();await settled();
  assert.equal(service.sent('session.hello')[0].clientId,client);
  assert.equal(service.sent('provider.register').length,1);
  assert.equal((await state(tab)).last.result.path,opened.path);
});
test('disconnecting removes permission, registration and reconnects',async()=>{
  const tab=browser.tab(form);browser.tab(other+'/');start();await connected();await connected(other);
  const first=service.port;
  await say({do:'disconnect',origin});await settled();
  assert.ok(!browser.granted.has(origin+'/*'));
  // The contract has no message to withdraw one registration, so the others move to a new connection.
  assert.ok(first.gone);
  assert.deepEqual(service.sent('provider.register').map(i=>i.origin),[origin,other,other]);
  assert.equal((await state(tab)).connected,false);
  await say({do:'disconnect',origin:other});await settled();
  assert.ok(service.port.gone);assert.equal(browser.alarms.list.size,0);
  const ports=browser.ports.length;
  mock.timers.tick(120000);await settled();
  assert.equal(browser.ports.length,ports);
});
test('access withdrawn in the browser settings disconnects too',async()=>{
  browser.tab(form);start();await connected();
  browser.granted.clear();browser.permissions.onRemoved.emit({origins:[origin+'/*']});await settled();
  assert.ok(service.port.gone);assert.deepEqual(browser.storage.local.data.origins,[]);
});

for (const [reason,host] of [['Specified native messaging host not found.','missing'],['Failed to start native messaging host.','missing'],
  ['Access to the specified native messaging host is forbidden.','missing'],['Native host has exited.','failed'],['Error when communicating with the native messaging host.','failed']])
  test('no service: '+reason,async()=>{
    const tab=browser.tab(form);service.reason=reason;start();await connected();
    const s=await state(tab);
    assert.equal(s.host,host);assert.equal(s.instance.user.name,'Dev Example','the instance is shown anyway');
    assert.deepEqual(await open(tab),{problem:'provider_disconnected',host});
  });
test('different versions name the side to update and are not retried quickly',async()=>{
  const tab=browser.tab(form);start();
  for (const upgrade of ['client','server']) {
    service.answers['session.hello']=refuse('incompatible_major',{upgrade});
    await connected();
    assert.equal((await state(tab)).host,upgrade==='client'?'extension_old':'service_old');
  }
  service.answers['session.hello']=p=>({major:1,minor:0,enabled:p.wanted.slice(1),disabled:[{name:p.wanted[0].name,reason:'unavailable'}]});
  assert.equal((await state(tab)).host,'service_old');
  const ports=browser.ports.length;
  mock.timers.tick(30000);await settled();
  assert.equal(browser.ports.length,ports);
});
// These tests ask for a needed operation as if it were optional.
const needed=['provider.register','provider.read','provider.identity','provider.update','provider.capture','provider.scope','provider.list','field.open'];
const offers={needed,optional:['provider.updates']};
const lacks=name=>p=>({major:1,minor:1,enabled:p.wanted.filter(w=>w.name!==name),disabled:[{name,reason:'unavailable'}]});
// A session that ended never answers.
const answered=(method,params)=>Promise.race([service.ask(method,params),settled().then(()=>assert.fail('no answer to '+method))]);
const entries=async()=>(await answered('provider.updates',{origin,updateSetId:ids.set,offset:0,limit:1000})).error?.data.outcome;
const push={...target,field:'script',text:'after',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op1'};

test('a service without an optional operation still registers, opens and pushes; only that operation is off',async()=>{
  const tab=browser.tab(form);service.answers['session.hello']=lacks('provider.updates');start(offers);await connected();
  assert.deepEqual(service.sent('session.hello')[0].wanted.map(w=>w.name),[...needed,'provider.updates']);
  assert.equal((await state(tab)).host,'ready');
  assert.equal(service.sent('provider.register').length,1);
  assert.deepEqual(await open(tab),{result:opened});
  assert.equal((await answered('provider.update',push)).error,undefined);
  assert.equal(remote.record.script,'after');
  const calls=remote.calls.length;
  assert.equal(await entries(),'method_not_found');
  assert.equal(remote.calls.length,calls);
});
test('a service from before the review loses only the review',async()=>{
  const tab=browser.tab(form);service.answers['session.hello']=lacks('provider.reviewPage');start();await connected();
  assert.equal((await state(tab)).host,'ready');
  assert.deepEqual(await open(tab),{result:opened});
  const calls=remote.calls.length;
  assert.equal((await answered('provider.reviewPage',{origin,updateSetId:ids.set,offset:0,limit:1000})).error?.data.outcome,'method_not_found');
  assert.equal(remote.calls.length,calls);
});
test('an optional operation in another version is off too',async()=>{
  const tab=browser.tab(form);start(offers);
  service.answers['session.hello']=p=>({major:1,minor:1,enabled:p.wanted.map(w=>w.name==='provider.updates'?{...w,version:2}:w),disabled:[]});
  await connected();
  assert.equal((await state(tab)).host,'ready');
  assert.equal(await entries(),'method_not_found');
});
test('a missing needed operation still asks for a newer service',async()=>{
  const tab=browser.tab(form);service.answers['session.hello']=lacks('provider.list');start(offers);await connected();
  assert.equal((await state(tab)).host,'service_old');
  assert.equal(service.sent('provider.register').length,0);
});
test('every connection has the optional operations of its own service',async()=>{
  remote.tables.sys_update_xml=[];
  browser.tab(form);start(offers);
  const all=service.answers['session.hello'], old=lacks('provider.updates');
  service.answers['session.hello']=old;await connected();
  assert.equal(await entries(),'method_not_found');
  for (const [hello,outcome] of [[all,undefined],[old,'method_not_found']]) {
    service.answers['session.hello']=hello;
    service.kill();await settled();mock.timers.tick(1000);await settled();
    assert.equal(await entries(),outcome);
  }
  assert.equal(service.sent('session.hello').length,3);
});
test('an instance that the service refuses is reported',async()=>{
  const at='https://dev.acme.example', tab=browser.tab(at+form);start();
  service.answers['provider.register']=refuse('invalid_params');
  // The schema of this version only knows service-now.com.
  service.receive=(port,m)=>queueMicrotask(()=>port.onMessage.emit({jsonrpc:'2.0',id:m.id,...(m.method==='session.hello'
    ?{result:{major:1,minor:1,enabled:m.params.wanted,disabled:[]}}:{error:{code:-32602,message:'invalid_params',data:{outcome:'invalid_params'}}})}));
  await connected(at);
  const s=await state(tab);
  assert.equal(s.connected,true);assert.equal(s.host,'ready');assert.equal(s.problem,'invalid_params');
});
test('a website that is not ServiceNow gets no request',async()=>{
  start();
  assert.deepEqual(await state(browser.tab('https://example.net/',{g_ck:undefined})),{});
  assert.deepEqual(await state(browser.tab('http://acmedev.service-now.com/')),{});
  assert.deepEqual(await state({id:99,url:undefined}),{});
  assert.equal(remote.calls.length,0);
});
test('a signed-out instance can be told from another website',async()=>{
  start();remote.signedIn=false;
  const s=await state(browser.tab('/login.do'));
  assert.equal(s.problem,'not_signed_in');assert.equal(s.connected,false);assert.equal(s.origin,origin);
});

test('open sends the current identity first and then the target with the chosen editor',async()=>{
  const tab=browser.tab(form);start();await connected();
  remote.tables.sys_update_set[0].name='Other work';
  assert.deepEqual(await open(tab,{editor:'vscode'}),{result:opened});
  await open(tab);
  assert.deepEqual(service.received.slice(2).map(r=>r[0]),['provider.register','field.open','field.open']);
  assert.deepEqual(service.sent('field.open'),[{...target,field:'script',preferredEditor:'vscode'},{...target,field:'script'}]);
});
test('the chosen editor is kept and used by the keyboard command, until the default is chosen again',async()=>{
  const tab=browser.tab(form,{active:true}), incident=browser.tab('/incident.do?sys_id='+ids.record);start();await connected();
  const press=async()=>{ browser.commands.onCommand.emit('open-in-editor',tab);await settled();return service.sent('field.open').at(-1).preferredEditor; };
  assert.equal((await state(tab)).editor,'');
  for (const editor of ['emacs','neovim','vscode','none']) {
    await say({do:'editor',editor});
    assert.equal((await state(tab)).editor,editor);
    assert.equal((await state(incident)).editor,editor,'also away from a supported record');
    assert.equal(await press(),editor);
  }
  await say({do:'editor',editor:'nano'});
  assert.equal((await state(tab)).editor,'');
  assert.equal(await press(),undefined);
  browser.storage.local.data.editor='nano';
  assert.equal((await state(tab)).editor,'');
  assert.equal(await press(),undefined);
});
test('open needs a connected instance and a supported table',async()=>{
  const tab=browser.tab(form);start();
  assert.deepEqual(await open(tab),{problem:'not_connected'});
  await connected();
  assert.deepEqual(await open(tab,{table:'incident'}),{problem:'unsupported_field'});
  assert.equal(service.sent('field.open').length,0);
});
test('a record of another table is not offered to the editor, and neither is a note about its unsaved changes',async()=>{
  const g_form={getTableName:()=>'incident',getUniqueValue:()=>ids.record,isNewRecord:()=>false,modified:true};
  const tab=browser.tab('/incident.do?sys_id='+ids.record,{g_form});start();await connected();
  assert.deepEqual((await state(tab)).look,{servicenow:true,unsaved:false});
  assert.deepEqual(await open(tab),{problem:'no_record'});
});
test('a record opened with a query link can be opened in the editor',async()=>{
  const g_form={getTableName:()=>'sys_script_include',getUniqueValue:()=>ids.record,isNewRecord:()=>false};
  const tab=browser.tab('/sys_script_include.do?sysparm_query=name=Greeting',{g_form});start();await connected();
  assert.deepEqual(await open(tab),{result:opened});
  assert.deepEqual(service.sent('field.open'),[{...target,field:'script'}]);
});
test('a refused open keeps the outcome and the reason',async()=>{
  const tab=browser.tab(form);start();await connected();
  service.answers['field.open']=refuse('field_unavailable',{access:'hidden'});
  assert.deepEqual(await open(tab),{problem:'field_unavailable',access:'hidden'});
  service.answers['field.open']=()=>({route:'surprise'});
  assert.deepEqual(await open(tab),{problem:'invalid_reply'});
  remote.signedIn=false;
  assert.deepEqual(await open(tab),{problem:'not_signed_in'});
});

test('the keyboard command opens the record of the tab in the default editor',async()=>{
  const tab=browser.tab(form,{active:true});start();await connected();
  browser.commands.onCommand.emit('open-in-editor',tab);await settled();
  assert.deepEqual(service.sent('field.open'),[{...target,field:'script'}]);
  assert.equal(browser.badge,'');
});
test('the keyboard command asks for attention; the popup shows why and clears it',async()=>{
  const tab=browser.tab(form,{active:true}), list=browser.tab('/sys_script_include_list.do');start();await connected();
  service.answers['field.open']=()=>({...opened,route:'choose',editor:undefined,choices:['neovim','vscode','emacs']});
  browser.commands.onCommand.emit('open-in-editor',tab);await settled();
  assert.equal(browser.badge,'!');
  assert.deepEqual((await state(tab)).last.result.choices,['neovim','vscode','emacs']);
  assert.equal(browser.badge,'');
  assert.equal((await state(list)).last,undefined);
  browser.commands.onCommand.emit('open-in-editor',list);await settled();
  assert.equal(browser.badge,'!');
  assert.equal((await state(list)).last.problem,'no_record');
});
test('messages from elsewhere are ignored',async()=>{
  start();
  let answered=false;
  browser.runtime.onMessage.emit({do:'connect',origin},{id:'another'},()=>{answered=true});await settled();
  assert.equal(answered,false);
});
test('popup and permission event share one registration',async()=>{
  browser.tab(form);start();
  await say({do:'expect',origin});
  browser.granted.add(origin+'/*');
  browser.permissions.onAdded.emit({origins:[origin+'/*']});
  await say({do:'connect',origin});
  await settled();
  assert.equal(service.sent('provider.register').length,1);
});
test('a connected signed-out tab reports sign-in before a host exists',async()=>{
  const tab=browser.tab('/login.do');remote.signedIn=false;start();await connected();
  const s=await state(tab);
  assert.equal(s.problem,'not_signed_in');
  assert.equal(s.host,undefined);
});
test('unknown reply members are ignored, including in session storage',async()=>{
  const tab=browser.tab(form);start();await connected();
  service.answers['field.open']=()=>({...opened,extra:remote.record.script});
  await open(tab);
  assert.ok(!JSON.stringify(browser.storage.session.data).includes('saved'));
});
test('a custom HTTPS origin with a port can prove its identity',async()=>{
  const at='https://dev.acme.example:8443';
  const tab=browser.tab(at+form);start();
  assert.equal((await state(tab)).origin,at);
});
test('a wildcard permission can never be used as an instance',async()=>{
  start();await connected('https://*');
  assert.equal(browser.alarms.list.size,0);
});

test('provider.find returns names for the registered account, never source',async()=>{
  browser.tab(form);start();await connected();
  remote.record.sys_class_name='sys_script_include';
  const p={origin,text:remote.record.name};
  const {result}=await service.ask('provider.find',p);
  assert.equal(result.userId,ids.user);
  assert.deepEqual(result.matches.map(m=>[m.table,m.recordId,m.kind,m.name,m.script]),
    [['sys_script_include',ids.record,'Script Include',p.text,undefined]]);
  const before=remote.calls.length;
  assert.equal((await service.ask('provider.find',{origin,text:'ab^OR'})).error.data.outcome,'invalid_params');
  assert.equal(remote.calls.length,before);
});
test('an old service disables only find',async()=>{
  const tab=browser.tab(form);service.answers['session.hello']=lacks('provider.find');start();await connected();
  assert.deepEqual(await open(tab),{result:opened});
  assert.equal((await answered('provider.find',{origin,text:'ab'})).error.data.outcome,'method_not_found');
});
