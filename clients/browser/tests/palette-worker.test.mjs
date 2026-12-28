import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {Service} from './service.mjs';
import {start} from '../dist/background.js';
import {supported} from '../dist/contract.js';

function form(table='incident') {
  return {getTableName:()=>table,getUniqueValue:()=>ids.record,isNewRecord:()=>false,modified:false};
}
function setup(path='/incident.do?sys_id='+ids.record,table='incident') {
  const instance=new Instance();
  globalThis.chrome=new Chrome(instance);
  chrome.created=[];
  chrome.tabs.create=async options=>{ chrome.created.push(options); return {id:++chrome.serial}; };
  const tab=chrome.tab(path,{active:true,labels:['label.'+table+'.short_description'],unique:ids.record,g_form:form(table)});
  return {instance,tab};
}
const tick=()=>new Promise(setImmediate);
async function connect(originToUse=origin) {
  chrome.granted.add(originToUse+'/*');
  await new Promise(resolve=>chrome.runtime.onMessage.emit({do:'connect',origin:originToUse},{id:chrome.runtime.id},resolve));
}
const ask=(message,sender={id:chrome.runtime.id})=>new Promise(resolve=>chrome.runtime.onMessage.emit(message,sender,resolve));

describe('palette worker', {concurrency:1}, () => {
test('palette content script is top-frame only and leaves with the fields script',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await tick();
  assert.equal(chrome.scripts.size,0);
  await connect();
  const palette=chrome.scripts.get('nowsync-command-palette');
  const fields=chrome.scripts.get('nowsync-form-fields');
  assert.ok(palette && fields);
  assert.equal(palette.allFrames,false);
  assert.equal(fields.allFrames,true);
  assert.deepEqual(palette.js,['command-palette.js']);
  assert.deepEqual(palette.matches,[origin+'/*']);
  assert.equal(palette.world,'ISOLATED');
  assert.ok(chrome.injected.some(item=>item.files.includes('command-palette.js') && item.allFrames===false && item.tabId===tab.id));
  assert.ok(chrome.injected.some(item=>item.files.includes('form-fields.js') && item.allFrames===true));
  await ask({do:'disconnect',origin});
  assert.equal(chrome.scripts.size,0);
  assert.ok(chrome.sent.some(item=>item.message.do==='palette-disconnect'));
  assert.ok(chrome.sent.some(item=>item.message.do==='fields-disconnect'));
});

test('the shortcut and the popup open the palette only while this tab is connected',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  assert.equal(chrome.sent.length,0);
  await connect();
  chrome.sent.length=0;
  await Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  assert.deepEqual(chrome.sent.at(-1),{tabId:tab.id,documentId:tab.document,message:{do:'toggle-palette'}});
  chrome.sent.length=0;
  assert.deepEqual(await ask({do:'command-palette',origin,tabId:tab.id}),{});
  assert.equal(chrome.sent.at(-1).message.do,'toggle-palette');
  assert.equal((await ask({do:'command-palette',origin:'https://evil.example',tabId:tab.id})).problem,'not_connected');
  const moved=chrome.tab('https://evil.example/incident.do',{active:true});
  assert.equal((await ask({do:'command-palette',origin,tabId:moved.id})).problem,'tab_unavailable');
});

test('the first shortcut or click opens the palette in a page that still loads',async()=>{
  setup();
  new Service(chrome);
  start();
  await connect();
  for (const open of [tab=>Promise.all(chrome.commands.onCommand.emit('command-palette',tab)),tab=>ask({do:'command-palette',origin,tabId:tab.id})]) {
    // The registered script waits until this page is idle.
    const tab=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,loading:true});
    chrome.sent.length=0;
    await open(tab);
    assert.equal(tab.palette,true);
    assert.deepEqual(chrome.sent.map(item=>item.message.do),['toggle-palette'],'one click, one message');
    assert.equal(chrome.badge,'');
  }
});

test('a palette that cannot open says so in the popup and on the button',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  const shortcut=tab=>Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  await shortcut(tab);
  assert.equal(chrome.badge,'!');
  assert.match(chrome.title,/Connect this instance first/);
  await ask({do:'state',tabId:tab.id,url:tab.url});
  assert.deepEqual([chrome.badge,chrome.title],['','NowSync'],'opening the popup clears it');
  await connect();
  // The fields script still listens in this page, but no palette does.
  const refused=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,injectionFailed:true});
  assert.deepEqual(await ask({do:'command-palette',origin,tabId:refused.id}),{problem:'tab_unavailable'});
  await shortcut(refused);
  assert.equal(chrome.badge,'!');
  assert.match(chrome.title,/Reload the page and try again/);
  await shortcut(tab);
  assert.deepEqual([chrome.badge,chrome.title],['','NowSync']);
});

test('a query describes the inspected record, sends nothing, and ignores a forged table',async()=>{
  const {instance,tab}=setup();
  new Service(chrome);
  start();
  await connect();
  instance.calls.length=0;
  const reply=await ask({do:'palette-query',text:'',table:'sys_user',sys_id:ids.user,url:'javascript:alert(1)'},chrome.sender(tab));
  assert.equal(instance.calls.length,0);
  assert.equal(reply.rows.find(row=>row.title==='Copy sys_id').copy,ids.record);
  assert.equal(JSON.stringify(reply).includes(ids.user),false);
  assert.equal(JSON.stringify(reply).includes('javascript:'),false);
  assert.equal(reply.rows.some(row=>row.title==='Show fields'),true);
  assert.equal(reply.rows.some(row=>row.run==='editor'),false);
  const typed=await ask({do:'palette-query',text:'incident INC0010001'},chrome.sender(tab));
  assert.equal(instance.calls.length,0);
  assert.equal(typed.rows.some(row=>row.title==='Find incident with number INC0010001'),true);
  assert.equal(typed.rows.at(-1).find,'incident INC0010001');
  assert.equal(typed.rows.some(row=>/found/i.test(row.title)),false);
});

test('a page without a saved form has go-to commands only, until the text is a table or a search',async()=>{
  const {instance,tab}=setup('/now/workspace/home');
  delete tab.g_form;
  tab.labels=[];
  new Service(chrome);
  start();
  await connect();
  instance.calls.length=0;
  const reply=await ask({do:'palette-query',text:''},chrome.sender(tab));
  assert.equal(instance.calls.length,0);
  assert.ok(reply.rows.length>0);
  assert.equal(reply.rows.some(row=>row.group==='This record' || row.copy),false);
  const named=await ask({do:'palette-query',text:'Greeting'},chrome.sender(tab));
  assert.equal(named.rows.at(-1).find,'Greeting');
  assert.equal(instance.calls.length,0);
});

test('the wrong frame, a stale document and a disconnected origin cannot query or open',async()=>{
  const {instance,tab}=setup();
  new Service(chrome);
  start();
  await connect();
  const child=chrome.frame(tab,'/incident.do?sys_id='+ids.record,{labels:tab.labels,unique:ids.record,g_form:tab.g_form});
  assert.equal((await ask({do:'palette-query',text:'incident'},chrome.sender(tab,child))).problem,'not_connected');
  const sender=chrome.sender(tab);
  tab.document='moved';
  assert.equal((await ask({do:'palette-query',text:''},sender)).problem,'not_connected');
  tab.document=sender.documentId;
  instance.calls.length=0;
  await ask({do:'disconnect',origin});
  assert.equal((await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab))).problem,'not_connected');
  assert.equal(instance.calls.length,0);
  assert.equal(chrome.created.length,0);
});

test('opening a page uses a worker URL, and a content script cannot ask for anything else',async()=>{
  const {instance,tab}=setup();
  new Service(chrome);
  start();
  await connect();
  instance.calls.length=0;
  const sender=chrome.sender(tab);
  assert.deepEqual(await ask({do:'palette-open',kind:'list',table:'incident'},sender),{});
  assert.deepEqual(chrome.created,[{url:origin+'/incident_list.do',active:true}]);
  await ask({do:'palette-open',kind:'number',table:'incident',value:'INC0010001',background:true},sender);
  assert.equal(chrome.created.at(-1).active,false);
  assert.equal(chrome.created.at(-1).url,origin+'/incident_list.do?sysparm_query='+encodeURIComponent('number=INC0010001'));
  await ask({do:'palette-open',kind:'goto',key:'syslog'},sender);
  assert.equal(chrome.created.at(-1).url,origin+'/syslog_list.do');
  const before=chrome.created.length, requests=instance.calls.length;
  for (const message of [
    {do:'palette-open',url:'javascript:alert(1)'},
    {do:'palette-open',kind:'goto',key:'cache.do'},
    {do:'palette-open',kind:'list',table:'javascript:alert(1)'},
    {do:'palette-open',kind:'number',table:'incident',value:'a^b'},
    {do:'palette-open',kind:'record',table:'incident',id:'not-an-id'},
    {do:'palette-fetch',path:'/api/now/table/sys_user'},
    {do:'disconnect',origin},
    {do:'connect',origin},
    {do:'switch-set',origin,target:{id:ids.set}},
    {do:'open',origin,tabId:tab.id,table:'incident',recordId:ids.record},
    {do:'command-palette',origin,tabId:tab.id},
  ]) assert.deepEqual(await ask(message,sender),{problem:'not_allowed'},JSON.stringify(message));
  assert.equal(chrome.created.length,before);
  assert.equal(instance.calls.length,requests);
  assert.equal(chrome.scripts.size,2,'still connected');
});

test('search sends nothing until it is chosen, then reports denied and missing tables',async()=>{
  const {instance,tab}=setup('/now/workspace/home');
  delete tab.g_form;
  for (const {table} of supported) instance.tables[table]??=[];
  instance.tables.sys_script_include=[{sys_id:ids.record,name:'Greeting <b>\u202e',sys_class_name:'sys_script_include',sys_scope:'global','sys_scope.scope':'global'}];
  delete instance.tables.sp_header_footer;
  instance.denied.add('sys_script');
  new Service(chrome);
  start();
  await connect();
  instance.calls.length=0;
  assert.match((await ask({do:'palette-find',text:'a^b'},chrome.sender(tab))).notice,/2 to 80/);
  assert.equal(instance.calls.length,0);
  assert.equal((await ask({do:'palette-query',text:'Greeting'},chrome.sender(tab))).rows.at(-1).find,'Greeting');
  assert.equal(instance.calls.length,0);
  const found=await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab));
  assert.ok(instance.calls.length>0);
  assert.equal(found.matches[0].name,'Greeting <b>\u202e');
  assert.equal(found.matches[0].open.table,'sys_script_include');
  assert.equal(found.matches[0].open.id,ids.record);
  assert.match(found.notice,/1 script/);
  assert.match(found.notice,/Not on this instance: Header or footer/);
  assert.match(found.notice,/Could not be read: Business rule/);
  assert.equal(JSON.stringify(chrome.storage.local.data).includes('Greeting'),false);
  assert.equal(JSON.stringify(chrome.storage.session.data).includes('Greeting'),false);
  assert.equal(chrome.created.length,0);
  await ask({do:'palette-open',...found.matches[0].open},chrome.sender(tab));
  assert.equal(chrome.created[0].url,origin+'/sys_script_include.do?sys_id='+ids.record);
});

test('a search that finishes after a move or a disconnect is dropped',async()=>{
  const {instance,tab}=setup('/now/workspace/home');
  delete tab.g_form;
  for (const {table} of supported) instance.tables[table]??=[];
  instance.tables.sys_script_include=[{sys_id:ids.record,name:'Greeting',sys_class_name:'sys_script_include',sys_scope:'global','sys_scope.scope':'global'}];
  new Service(chrome);
  start();
  await connect();
  instance.before=path=>{ if (path.includes('/sys_script_include?')) tab.url=origin+'/sys_script_include_list.do'; };
  const moved=await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab));
  assert.equal(moved.dropped,true);
  assert.equal(moved.matches,undefined);
  tab.url=origin+'/now/workspace/home';
  let saw=false;
  instance.before=path=>{
    if (!saw && path.includes('/sys_script_include?')) {
      saw=true;
      chrome.granted.delete(origin+'/*');
      chrome.runtime.onMessage.emit({do:'disconnect',origin},{id:chrome.runtime.id},()=>{});
    }
  };
  const gone=await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab));
  await tick();
  assert.equal(gone.dropped,true);
  assert.equal(chrome.scripts.size,0);
});

test('open in editor uses the inspected record and the saved editor, never the message',async()=>{
  const instance=new Instance();
  globalThis.chrome=new Chrome(instance);
  chrome.created=[];
  chrome.tabs.create=async options=>{ chrome.created.push(options); };
  const service=new Service(chrome);
  const tab=chrome.tab('/sys_script_include.do?sys_id='+ids.record,{active:true,
    labels:['label.sys_script_include.script'],unique:ids.record,g_form:form('sys_script_include')});
  start();
  await connect();
  await ask({do:'editor',editor:'neovim'});
  const reply=await ask({do:'palette-editor',table:'sys_user',recordId:ids.user,url:'javascript:alert(1)',field:'name'},chrome.sender(tab));
  assert.match(reply.status,/Opened in Neovim/);
  assert.equal(reply.status.includes('javascript:'),false);
  const sent=service.sent('field.open').at(-1);
  assert.equal(sent.table,'sys_script_include');
  assert.equal(sent.recordId,ids.record);
  assert.equal(sent.field,'script');
  assert.equal(sent.preferredEditor,'neovim');
  assert.equal(chrome.created.length,0);
  const incident=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,labels:['label.incident.short_description'],unique:ids.record,g_form:form('incident')});
  const refused=await ask({do:'palette-editor',table:'sys_script_include',recordId:ids.record},chrome.sender(incident));
  assert.match(refused.status,/saved script or widget/);
  assert.equal(service.sent('field.open').length,1);
});

test('show fields asks the form document, and a lost permission removes the palette',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  chrome.sent.length=0;
  const reply=await ask({do:'palette-fields'},chrome.sender(tab));
  assert.deepEqual(reply,{});
  assert.deepEqual(chrome.sent.at(-1).message,{do:'toggle-fields',via:'palette'});
  assert.equal(chrome.sent.at(-1).documentId,tab.document);
  const list=chrome.tab('/incident_list.do',{active:true});
  assert.match((await ask({do:'palette-fields'},chrome.sender(list))).status,/Could not identify a classic form/);
  chrome.granted.delete(origin+'/*');
  await Promise.all(chrome.permissions.onRemoved.emit({origins:[origin+'/*']}));
  await tick();
  assert.equal(chrome.scripts.has('nowsync-command-palette'),false);
  assert.deepEqual(chrome.storage.local.data.origins,[]);
});

test('startup restores the palette script for a connected origin',async()=>{
  setup();
  chrome.granted.add(origin+'/*');
  chrome.storage.local.data.origins=[origin];
  new Service(chrome);
  start();
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(chrome.scripts.get('nowsync-command-palette')?.allFrames,false);
  assert.equal(chrome.scripts.get('nowsync-form-fields')?.allFrames,true);
});
});
