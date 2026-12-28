import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {Service} from './service.mjs';
import {start} from '../dist/background.js';
import {supported} from '../dist/contract.js';
import {globalSet,puts,target} from './switcher.mjs';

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

// The name that the worker gave the form of this tab.
const formOf=async tab=>(await ask({do:'palette-query',text:''},chrome.sender(tab))).form;

describe('palette worker', {concurrency:1}, () => {
test('only a supported table or the open form gets a form URL, whatever the message says',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  const open=async(message,from=tab)=>{
    chrome.created.length=0;
    const reply=await ask({do:'palette-open',...message},chrome.sender(from));
    return reply.problem ?? chrome.created[0].url.slice(origin.length);
  };
  assert.equal(await open({kind:'new',table:'incident'}),'/incident.do?sys_id=-1','the table of this form');
  assert.equal(await open({kind:'record',table:'incident',id:ids.other}),'/incident.do?sys_id='+ids.other);
  assert.equal(await open({kind:'new',table:'sys_script'}),'/sys_script.do?sys_id=-1');
  assert.equal(await open({kind:'new',table:'x_example_welcome',current:'x_example_welcome'}),'not_allowed');
  assert.equal(await open({kind:'id',table:'x_example_welcome',id:ids.other}),'/x_example_welcome_list.do?sysparm_query=sys_id%3D'+ids.other);
  assert.equal(await open({kind:'new',table:'incident'},chrome.tab('/incident_list.do',{active:true})),'not_allowed');
  const titles=(await ask({do:'palette-query',text:'x_example_welcome'},chrome.sender(tab))).rows.map(row=>row.title);
  assert.deepEqual(titles,['Open list x_example_welcome','Search scripts for "x_example_welcome"']);
});

test('fields and the editor work only on the form that the row was made for',async()=>{
  const {tab}=setup();
  const service=new Service(chrome);
  start();
  await connect();
  const shell=chrome.tab('/shell',{active:true});
  const frame=chrome.frame(shell,'/sys_script_include.do?sys_id='+ids.record,
    {main:true,labels:['label.sys_script_include.name'],unique:ids.record,g_form:form('sys_script_include')});
  const seen=await formOf(shell);
  assert.ok(seen);
  assert.equal(await formOf(chrome.tab('/incident_list.do')),undefined);
  chrome.sent.length=0;
  frame.document='loaded again';
  for (const form of [seen,undefined,await formOf(tab)]) {
    for (const act of ['palette-fields','palette-editor']) assert.deepEqual(await ask({do:act,form},chrome.sender(shell)),{dropped:true},act);
  }
  assert.equal(chrome.sent.length,0);
  assert.equal(service.sent('field.open').length,0);
  assert.deepEqual(await ask({do:'palette-fields',form:await formOf(shell)},chrome.sender(shell)),{});
});

test('Show fields starts a missing script, and counts only when a panel says that it opened',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  const later=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,labels:tab.labels,unique:ids.record,g_form:tab.g_form});
  assert.deepEqual(await ask({do:'palette-fields',form:await formOf(later)},chrome.sender(later)),{});
  assert.equal(later.fields,true);
  const form=await formOf(tab);
  tab.noPanel=true;
  assert.match((await ask({do:'palette-fields',form},chrome.sender(tab))).status,/did not open/);
  tab.noPanel=false;
  chrome.tabs.sendMessage=async()=>{ throw Error('Receiving end does not exist'); };
  assert.match((await ask({do:'palette-fields',form},chrome.sender(tab))).status,/did not open/);
});

test('a form that still loads has its commands at once, and they work',async()=>{
  setup();
  new Service(chrome);
  start();
  await connect();
  const tab=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,loading:true,labels:['label.incident.name'],unique:ids.record,g_form:form()});
  const began=Date.now(), reply=await ask({do:'palette-query',text:''},chrome.sender(tab));
  assert.equal(reply.rows[0].title,'Copy sys_id');
  assert.deepEqual(await ask({do:'palette-fields',form:reply.form},chrome.sender(tab)),{});
  const list=chrome.tab('/incident_list.do',{active:true,loading:true});
  assert.ok((await ask({do:'palette-query',text:''},chrome.sender(list))).rows.length);
  assert.ok(Date.now()-began<1400,'without waiting for the page');
});

test('a switch that starts during a search does not lose the search',async()=>{
  const {instance,tab}=setup('/now/workspace/home');
  delete tab.g_form;
  for (const {table} of supported) instance.tables[table]??=[];
  new Service(chrome);
  start();
  await connect();
  instance.tables.sys_update_set.push({...globalSet});
  instance.tables.sys_script_include=[{sys_id:ids.record,name:'Greeting',sys_class_name:'sys_script_include',sys_scope:'global','sys_scope.scope':'global'}];
  // The search answers only after the switch is done.
  let switched;
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async options=>{
    const reply=await execute(options);
    if (!switched && options.args?.[1]?.includes?.('/sys_script_include?')) {
      switched=ask({do:'switch-set',origin,target,allowScopeChange:true});
      await switched;
    }
    return reply;
  };
  const found=await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab));
  const result=await switched;
  assert.equal(result.ok,true);
  assert.equal(result.problem,undefined);
  assert.equal(puts(instance).length,2,'the scope and the set, once each');
  assert.equal(found.dropped,undefined);
  assert.deepEqual(found.matches.map(match=>match.name),['Greeting']);
  assert.match(found.notice,/^1 script\./);
});

test('long text is read whole, never in part',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  const rows=async text=>(await ask({do:'palette-query',text},chrome.sender(tab))).rows.map(row=>row.title);
  assert.deepEqual(await rows('incident'+' '.repeat(200)+'INC0010001'),['Find incident with number INC0010001']);
  assert.deepEqual(await rows('incident'+' '.repeat(200)+'a^b'),[]);
});

test('the palette script starts before the scripts of the page, so that it hears its keys first',async()=>{
  setup();
  new Service(chrome);
  start();
  await connect();
  assert.equal(chrome.scripts.get('nowsync-command-palette').runAt,'document_start');
  assert.equal(chrome.scripts.get('nowsync-form-fields').runAt,'document_idle');
});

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
  assert.equal(chrome.sent.at(-1).message.do,'open-palette','the button never closes an open one');
  assert.equal((await ask({do:'command-palette',origin:'https://evil.example',tabId:tab.id})).problem,'not_connected');
  const moved=chrome.tab('https://evil.example/incident.do',{active:true});
  assert.equal((await ask({do:'command-palette',origin,tabId:moved.id})).problem,'tab_unavailable');
});

test('the first shortcut or click opens the palette in a page that still loads',async()=>{
  setup();
  new Service(chrome);
  start();
  await connect();
  for (const [message,open] of [['toggle-palette',tab=>Promise.all(chrome.commands.onCommand.emit('command-palette',tab))],['open-palette',tab=>ask({do:'command-palette',origin,tabId:tab.id})]]) {
    // The registered script waits until this page is idle.
    const tab=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,loading:true});
    chrome.sent.length=0;
    await open(tab);
    assert.equal(tab.palette,true);
    assert.deepEqual(chrome.sent.map(item=>item.message.do),[message],'one click, one message');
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
  instance.before=path=>{ if (path.includes('/sys_script_include?')) tab.document='moved'; };
  const moved=await ask({do:'palette-find',text:'Greeting'},chrome.sender(tab));
  assert.equal(moved.dropped,true);
  assert.equal(moved.matches,undefined);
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

test('a new URL of the same document does not drop an answer or an action',async()=>{
  const {instance,tab}=setup('/now/workspace/home');
  delete tab.g_form;
  for (const {table} of supported) instance.tables[table]??=[];
  new Service(chrome);
  start();
  await connect();
  const execute=chrome.scripting.executeScript;
  let step=0;
  chrome.scripting.executeScript=options=>{ tab.url=origin+'/now/workspace/home?step='+ ++step; return execute(options); };
  const sender=chrome.sender(tab);
  assert.ok((await ask({do:'palette-query',text:''},sender)).rows.length);
  assert.ok((await ask({do:'palette-find',text:'Greeting'},sender)).notice);
  assert.deepEqual(await ask({do:'palette-open',kind:'goto',key:'syslog'},sender),{});
  assert.equal(chrome.created.length,1);
});

test('a page that keeps or takes the keyboard is named as the reason',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  tab.keepsFocus=true;
  assert.deepEqual(await ask({do:'command-palette',origin,tabId:tab.id}),{problem:'focus_taken'});
  await Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  assert.equal(chrome.badge,'!');
  assert.match(chrome.title,/keeps the keyboard/);
  tab.keepsFocus=false;
  await Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  assert.deepEqual([chrome.badge,chrome.title],['','NowSync']);
  assert.deepEqual(await ask({do:'palette-lost',text:'forged'},chrome.sender(tab)),{});
  assert.equal(chrome.badge,'!');
  assert.match(chrome.title,/keeps the keyboard/);
  assert.doesNotMatch(chrome.title,/forged/);
});

test('a page that is busy for a while is called busy, at both steps',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  const execute=chrome.scripting.executeScript;
  for (const busy of [options=>options.func,options=>options.files]) {
    chrome.scripting.executeScript=options=>busy(options) ? new Promise(()=>{}) : execute(options);
    assert.deepEqual(await ask({do:'command-palette',origin,tabId:tab.id}),{problem:'page_busy'});
  }
  await Promise.all(chrome.commands.onCommand.emit('command-palette',tab));
  assert.equal(chrome.title,'NowSync: The page is busy. Try again.');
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
  const reply=await ask({do:'palette-editor',form:await formOf(tab),table:'sys_user',recordId:ids.user,url:'javascript:alert(1)',field:'name'},chrome.sender(tab));
  assert.match(reply.status,/Opened in Neovim/);
  assert.equal(reply.status.includes('javascript:'),false);
  const sent=service.sent('field.open').at(-1);
  assert.equal(sent.table,'sys_script_include');
  assert.equal(sent.recordId,ids.record);
  assert.equal(sent.field,'script');
  assert.equal(sent.preferredEditor,'neovim');
  assert.equal(chrome.created.length,0);
  const incident=chrome.tab('/incident.do?sys_id='+ids.record,{active:true,labels:['label.incident.short_description'],unique:ids.record,g_form:form('incident')});
  const refused=await ask({do:'palette-editor',form:await formOf(incident),table:'sys_script_include',recordId:ids.record},chrome.sender(incident));
  assert.match(refused.status,/saved script or widget/);
  assert.equal(service.sent('field.open').length,1);
});

test('show fields asks the form document, and a lost permission removes the palette',async()=>{
  const {tab}=setup();
  new Service(chrome);
  start();
  await connect();
  chrome.sent.length=0;
  const reply=await ask({do:'palette-fields',form:await formOf(tab)},chrome.sender(tab));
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
