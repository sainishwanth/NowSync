// The first page of the popup: what leads in each state, and where the focus goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {opened} from './service.mjs';

const settled=async()=>{ for (let i=0;i<40;i++) await new Promise(setImmediate); };
const form=(table,more={})=>({getTableName:()=>table,getUniqueValue:()=>ids.record,isNewRecord:()=>false,...more});
const pages={
  script:['/sys_script_include.do?sys_id='+ids.record,'sys_script_include'],
  widget:['/sp_widget.do?sys_id='+ids.record,'sp_widget'],
  record:['/incident.do?sys_id='+ids.record,'incident'],
  list:['/incident_list.do'],
};
const instanceInfo={origin,user:{id:ids.user,name:'Dev Example'},scope:{id:ids.scope,name:'Acme App'},
  updateSet:{id:ids.set,name:'Greeting work',state:'in progress',isDefault:false},production:false};
async function open(page,{state={},remote=new Instance(),url,g_form,g_ck='fictional-token',shortcuts,silent=false}={}) {
  const el=dom(), messages=[], [path,table]=pages[page];
  const browser=globalThis.chrome=new Chrome(remote);
  Object.assign(browser.shortcuts,shortcuts);
  const tab=browser.tab(url ?? path,{active:true,g_ck,g_form:g_form ?? (table && form(table))});
  const answer={origin,connected:true,host:'ready',editor:'neovim',instance:instanceInfo,
    look:{servicenow:true,unsaved:false,...['script','widget'].includes(page) && {record:{table,id:ids.record}}},...state};
  browser.runtime.sendMessage=async m=>{
    messages.push(m);
    if (silent) return new Promise(()=>{});
    return m.do==='state' ? answer : m.do==='open' ? answer.opens ?? {result:opened} : {};
  };
  await import('../dist/popup.js?page='+Math.random());
  await settled();
  return {el,tab,browser,messages,answer,remote};
}
const lead=el=>el.main.className.replace(/^lead-/,'');

test('a script record leads with Open and has the focus there',async()=>{
  const {el}=await open('script');
  assert.equal(lead(el),'open');
  assert.equal(el.actions.hidden,false);
  assert.equal(el.open.textContent,'Open in Neovim');
  assert.equal(document.activeElement,el.open);
});
test('a script without a preview is named by its kind, table and sys_id, with no request for its name',async()=>{
  const {el,remote}=await open('widget');
  assert.equal(el.kind.textContent,'Widget · sp_widget');
  assert.equal(el.name.textContent,'Widget record');
  assert.equal(el.meta.textContent,ids.record);
  assert.ok(!remote.calls.some(c=>c.includes('/table/sp_widget')));
});
test('another record leads with Show fields, and its row is not there a second time',async()=>{
  const {el}=await open('record');
  assert.equal(lead(el),'fields');
  assert.equal(el['show-fields-btn'].parentElement,el['lead-fields']);
  assert.equal(document.activeElement,el['show-fields-btn']);
  assert.equal(el.kind.textContent,'Record');
  assert.equal(el.name.textContent,'incident');
  assert.equal(el.actions.hidden,true);
  assert.equal((await open('script')).el['show-fields-btn'].parentElement.id,'row-fields');
});
test('a new record can still show its fields',async()=>{
  const {el}=await open('record',{url:'/incident.do?sys_id=-1',g_form:form('incident',{getUniqueValue:()=>'-1',isNewRecord:()=>true})});
  assert.equal(lead(el),'fields');
  assert.equal(el['show-fields-btn'].hidden,false);
  assert.equal(el.name.textContent,'New record');
  assert.equal(el.commands.hidden,true);
});
test('a list leads with the search, has no Show fields and keeps the choice of the editor',async()=>{
  const {el}=await open('list');
  assert.equal(lead(el),'search');
  assert.equal(document.activeElement,el.text);
  assert.equal(el['show-fields-btn'].hidden,true);
  assert.equal(el.target.hidden,false);
  assert.equal(el.target.parentElement,el['settings-editor']);
  assert.equal(el['palette-btn'].hidden,false);
});
test('without a connection Connect leads, also where there is no record; Disconnect is in the settings',async()=>{
  for (const page of ['script','record','list']) {
    const {el,answer}=await open(page,{state:{connected:false,host:undefined,instance:undefined}});
    assert.equal(lead(el),'connect');
    assert.equal(el.connection.hidden,false);
    assert.equal(el.connect.textContent,'Connect');
    assert.equal(document.activeElement,page==='list' ? el.text : el.connect);
    assert.equal(el.finder.hidden,false);
    assert.equal(el.commands.hidden,page==='list');
    assert.equal(el.context.textContent,'Not connected');
    assert.equal(el.settings.hidden,true);
    Object.assign(answer,{connected:true,host:'ready',instance:instanceInfo});
    await el.refresh.onclick();
    assert.equal(el.connect.textContent,'Disconnect');
    assert.equal(el.connect.parentElement,el.account);
    assert.equal(el.connection.hidden,true);
    assert.equal(el.settings.hidden,false);
  }
});
test('after Connect the focus is on the new primary button',async()=>{
  const {el,browser,answer}=await open('script',{state:{connected:false,host:undefined,instance:undefined}});
  browser.permissions.request=async()=>true;
  const send=browser.runtime.sendMessage;
  browser.runtime.sendMessage=async m=>{ if (m.do==='connect') Object.assign(answer,{connected:true,host:'ready',instance:instanceInfo});return send(m); };
  await el.connect.onclick();
  assert.equal(document.activeElement,el.open);
});
test('without the local program the command takes the place of Open; other pages keep their own first action',async()=>{
  let {el}=await open('script',{state:{host:'missing'}});
  assert.equal(lead(el),'install');
  assert.equal(el.install.hidden,false);
  assert.equal(el.actions.hidden,true);
  assert.equal(document.activeElement,el.copy);
  assert.equal(el.target.parentElement,el['settings-editor'],'the editor can still be chosen');
  ({el}=await open('record',{state:{host:'missing'}}));
  assert.equal(lead(el),'fields');
  assert.equal(el.install.hidden,false);
});
for (const [host,title,text] of [
  ['service_old','Update NowSync on this computer',/^Restart the NowSync service after updating it\.$/],
  ['extension_old','Update the NowSync extension',/^Reload it after updating\.$/],
  ['failed','NowSync does not answer',/^Run nowsync doctor and refresh\.$/],
  ['connecting','Reconnecting to NowSync',/^Try again\.$/],
]) test('a script page explains the state '+host+' and leads with Refresh',async()=>{
  const {el,answer}=await open('script',{state:{host}});
  assert.equal(lead(el),'host');
  assert.equal(el.name.textContent,title);
  assert.match(el.feedback.textContent,text);
  assert.equal(el.again.hidden,false);
  assert.equal(document.activeElement,el.again);
  answer.host='ready';
  await el.again.onclick();
  assert.equal(lead(el),'open');
  assert.equal(el.again.hidden,true);
  assert.equal(document.activeElement,el.open,'the pressed button is gone');
});
test('signed out has one sentence and Refresh, and keeps a result that is not known yet',async()=>{
  const signedOut={instance:undefined,host:undefined,problem:'not_signed_in',look:{servicenow:true,unsaved:false}};
  let {el}=await open('list',{state:signedOut});
  assert.equal(lead(el),'signin');
  assert.equal(el.name.textContent,'Sign in to continue');
  assert.equal(el.feedback.textContent,'Sign in to the instance and refresh.');
  assert.equal(el.context.textContent,'Signed out');
  assert.equal(el.switcher.hidden,true);
  assert.equal(document.activeElement,el.again);
  assert.equal(el.settings.hidden,false,'Disconnect stays reachable');
  ({el}=await open('list',{state:{...signedOut,recovery:{ok:false,problem:'unknown',until:Date.now()+60000}}}));
  assert.equal(el.switcher.hidden,false);
  assert.match(el['set-status'].textContent,/not known yet/);
});
test('a page that is not ServiceNow has a title, a sentence and nothing to press',async()=>{
  const {el}=await open('list',{url:'https://example.com/',g_ck:null,state:{origin:undefined,connected:false}});
  assert.equal(lead(el),'none');
  assert.equal(el.instance.textContent,'NowSync');
  assert.equal(el.domain.textContent,'');
  assert.equal(el.name.textContent,'No ServiceNow page here');
  assert.match(el.message.textContent,/Open your HTTPS ServiceNow instance in this tab/);
  for (const id of ['connection','switcher','finder','commands','settings','actions','install','again']) assert.equal(el[id].hidden,true,id);
});
test('the header shows the instance with its first part apart, the user and the production mark',async()=>{
  const {el}=await open('script',{state:{instance:{...instanceInfo,production:true}}});
  assert.equal(el.instance.textContent,'acmedev');
  assert.equal(el.domain.textContent,'.service-now.com');
  assert.equal(el.address.textContent,origin);
  assert.equal(el.context.textContent,'Dev Example');
  assert.equal(el.production.hidden,false);
  assert.match(el.production.textContent,/Treat as production/);
  assert.equal((await open('script')).el.production.hidden,true);
});
test('the arrow of Open chooses the editor and never opens the file',async()=>{
  const {el,messages}=await open('script');
  assert.equal(el.target.parentElement,el.split);
  el.editor.value='vscode';
  await el.editor.onchange();
  assert.equal(el.open.textContent,'Open in VS Code');
  assert.deepEqual(messages.filter(m=>m.do!=='state'),[{do:'editor',editor:'vscode'}]);
  await el.open.onclick();
  assert.equal(messages.at(-1).do,'open');assert.equal(messages.at(-1).editor,'vscode');
});
test('a program that goes away during Open shows the command',async()=>{
  const {el}=await open('script',{state:{opens:{problem:'provider_disconnected',host:'missing'}}});
  await el.open.onclick();
  assert.equal(lead(el),'install');
  assert.equal(document.activeElement,el.copy);
});
for (const record of [{table:'sys_script_include',id:ids.other},{table:'sys_script',id:ids.record}]) {
  test('a successful preview and a conflicting worker record hide all disputed parts '+record.table,async()=>{
    const {el,browser,answer}=await open('script');
    const execute=browser.scripting.executeScript;
    browser.scripting.executeScript=req=>req.func.name==='probe' ? [{documentId:'d1',result:{kind:'ok',
      record:{name:'Earlier',id:ids.record,script:'old source'}}}] : execute(req);
    await el.refresh.onclick();
    assert.equal(el.name.textContent,'Earlier');
    assert.equal(el.source.textContent,'old source');
    answer.look={servicenow:true,unsaved:false,record};
    await el.refresh.onclick();
    assert.match(el.message.textContent,/changed/i);
    assert.equal(el.source.textContent+el.meta.textContent+el.table.textContent,'');
    assert.doesNotMatch(el.name.textContent,/Earlier|record/i);
    for (const id of ['commands','preview','actions']) assert.equal(el[id].hidden,true,id);
    for (const id of ['open','copy-id','show-values']) assert.equal(el[id].onclick,null,id);
  });
}
test('rows show the real shortcuts, also changed or removed ones',async()=>{
  let {el}=await open('script');
  assert.deepEqual(['key-fields','key-palette','key-open'].map(id=>el[id].textContent),['Alt+Shift+F','Alt+Shift+K','Alt+Shift+O uses this choice too.']);
  ({el}=await open('script',{shortcuts:{'show-fields':'Ctrl+Shift+9','command-palette':'','open-in-editor':''}}));
  assert.deepEqual(['key-fields','key-palette','key-open'].map(id=>el[id].textContent),['Ctrl+Shift+9','','']);
});
test('a worker that does not answer leaves the search and the commands, without a primary button',async()=>{
  const {el}=await open('record',{silent:true});
  assert.equal(lead(el),'record');
  assert.equal(el.finder.hidden,false);assert.equal(el.commands.hidden,false);
  for (const id of ['connection','install','actions','show-fields-btn','again']) assert.ok(el[id].hidden,id);
});
test('the row of the update set opens the switcher, and closes it again',async()=>{
  const {el}=await open('script');
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  for (const shown of [true,false]) {
    el['set-open'].onclick();
    assert.equal(el['set-view'].hidden,!shown);
    assert.equal(el['set-open'].attributes['aria-expanded'],String(shown));
  }
});
test('a second click on Field names and values closes them',async()=>{
  const remote=new Instance();
  remote.tables.incident=[{sys_id:ids.record,number:'INC1'}];
  const {el}=await open('record',{remote});
  await el['show-values'].onclick();
  assert.equal(el.values.hidden,false);
  assert.equal(el['show-values'].attributes['aria-expanded'],'true');
  await el['show-values'].onclick();
  assert.equal(el.values.hidden,true);
  assert.equal(el.rows.all('li').length,0);
  assert.equal(el['show-values'].attributes['aria-expanded'],'false');
});
test('two recent sets can be switched directly, under the same rules as the list',async()=>{
  const remote=new Instance(), row=(n,name,scope='global')=>({sys_id:n.repeat(32),name,state:'in progress',is_default:'false',application:scope,
    'application.name':scope==='global'?'Global':'Closed','application.scope':scope==='global'?'global':'x_closed',sys_updated_on:'2026-01-01 00:00:00'});
  remote.tables.sys_update_set.push(row('a','Alpha'),row('b','Beta'),row('c','Gamma'),row('d','Denied','e'.repeat(32)));
  const recent=[ids.set,'d'.repeat(32),'a'.repeat(32),'b'.repeat(32),'c'.repeat(32)].map((sys_id,i)=>({sys_id,name:'N'+i,scope:'Global'}));
  const {el,browser,messages}=await open('list',{remote});
  await browser.storage.local.set({updateSets:{[origin]:{pinned:[],recent}}});
  await el.refresh.onclick();await settled();
  const buttons=()=>el['set-recent'].all('button');
  assert.deepEqual(buttons().map(b=>b.all('b')[0].textContent),['Alpha','Beta'],'not the current one, not one of a closed scope');
  assert.equal(buttons()[0].attributes['aria-label'],'Switch to Global and this set: Alpha, Global');
  void buttons()[0].onclick();
  await settled();
  assert.deepEqual(messages.find(m=>m.do==='switch-set').target,{id:'a'.repeat(32),name:'Alpha',scopeId:'global',scopeName:'Global'});
});
test('an old result does not hide Open once the local program is back',async()=>{
  const {el}=await open('script',{state:{last:{problem:'provider_disconnected',host:'missing'}}});
  assert.equal(lead(el),'open');
  assert.equal(el.install.hidden,true);
  assert.equal(el.feedback.textContent,'');
  assert.match((await open('script',{state:{last:{result:opened}}})).el.feedback.textContent,/Opened in Neovim/);
});
test('while the result of a write is not known, the recent sets cannot be switched either',async()=>{
  const remote=new Instance();
  remote.tables.sys_update_set.push({sys_id:ids.other,name:'Zulu',state:'in progress',is_default:'false',application:'global','application.name':'Global','application.scope':'global',sys_updated_on:'2026-01-01 00:00:00'});
  const current={setId:ids.set,setName:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'};
  const {el,browser}=await open('list',{remote,state:{recovery:{ok:false,problem:'pending',until:Date.now()+60000,current}}});
  await browser.storage.local.set({updateSets:{[origin]:{pinned:[],recent:[{sys_id:ids.other,name:'Zulu',scope:'Global'}]}}});
  await el.refresh.onclick();await settled();
  assert.deepEqual(el['set-recent'].all('button').map(b=>b.disabled),[true]);
});

test('a hold immediately blocks the old recent and list choices, including saved handlers',async()=>{
  const {browser,el,remote,messages}=await open('list');
  const row={...remote.tables.sys_update_set[0],sys_id:ids.other,name:'Another'};
  remote.tables.sys_update_set.push(row);
  await browser.storage.local.set({updateSets:{[origin]:{pinned:[],recent:[{sys_id:ids.other,name:row.name,scope:'Acme App'}]}}});
  await el.refresh.onclick();await settled();
  const recent=el['set-recent'].all('button')[0], choice=el['set-quick'].all('button').find(b=>b.textContent==='Switch');
  assert.ok(!recent.disabled && !choice.disabled);
  const send=browser.runtime.sendMessage;
  const current={setId:ids.set,setName:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'};
  browser.runtime.sendMessage=m=>m.do==='recover-sets' ? Promise.resolve({recovery:{problem:'pending',current}}) : send(m);
  browser.scripting.executeScript=()=>new Promise(()=>{});
  void el['set-reload-list'].onclick();
  await settled();
  assert.match(el['set-status'].textContent,/not known yet/);
  void recent.onclick();void choice.onclick();
  assert.deepEqual([recent.disabled,choice.disabled,messages.some(m=>m.do==='switch-set')],[true,true,false]);
});

test('late state cannot replace a newer title, Open target or switcher',async()=>{
  const {el,answer,browser,messages}=await open('script');
  const send=browser.runtime.sendMessage, late=Promise.withResolvers();
  browser.runtime.sendMessage=()=>late.promise;
  const first=el.refresh.onclick();
  await settled();
  browser.runtime.sendMessage=send;
  await el.refresh.onclick();await settled();
  const title=el.name.textContent, reload=el['set-reload-list'].onclick;
  late.resolve({...answer,look:{record:{table:'sp_widget',id:ids.other}}});
  await first;
  assert.equal(el.name.textContent,title);
  assert.equal(el['set-reload-list'].onclick,reload);
  await el.open.onclick();
  assert.deepEqual([messages.at(-1).recordId,messages.at(-1).table],[ids.record,'sys_script_include']);
});

test('a superseded Connect cannot send a connect request or reset the current focus',async()=>{
  const {el,answer,browser,messages}=await open('script',{state:{connected:false}});
  const late=Promise.withResolvers();
  browser.permissions.request=()=>late.promise;
  const pending=el.connect.onclick();
  answer.connected=true;
  await el.refresh.onclick();
  el.text.focus();
  late.resolve(true);
  await pending;
  assert.equal(messages.some(m=>m.do==='connect'),false);
  assert.equal(document.activeElement.id,'text');
});

test('a late command cannot copy or announce after a refresh',async()=>{
  const copied=[];
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>copied.push(text)}});
  const {browser,el}=await open('script');
  const execute=browser.scripting.executeScript, late=Promise.withResolvers();
  browser.scripting.executeScript=()=>late.promise;
  const copy=el['copy-id'].onclick();
  browser.scripting.executeScript=execute;
  await el.refresh.onclick();
  late.resolve([{result:{servicenow:true,record:{table:'sys_script_include',id:ids.record}}}]);
  await copy;
  assert.deepEqual(copied,[]);
  assert.equal(el.done.textContent,'');
});

test('an older preview failure cannot overwrite a newer read',async()=>{
  const {browser,el}=await open('script');
  const execute=browser.scripting.executeScript, late=Promise.withResolvers();
  browser.scripting.executeScript=req=>req.func.name==='probe' ? late.promise : execute(req);
  const first=el.refresh.onclick();
  await settled();
  assert.ok(el.again.hidden || el.again.disabled);
  browser.scripting.executeScript=execute;
  await el.refresh.onclick();
  const status=el.status.textContent;
  late.reject(Error('old page'));
  await first;
  assert.equal(el.status.textContent,status);
});

test('a preview cannot supply a different id from the form even when the worker agrees with the form',async()=>{
  const {browser,el}=await open('script');
  const execute=browser.scripting.executeScript;
  browser.scripting.executeScript=req=>req.func.name==='probe' ? [{documentId:'d1',result:{kind:'ok',
    record:{name:'Wrong',id:ids.other,script:'wrong source'}}}] : execute(req);
  await el.refresh.onclick();
  assert.equal(el.source.textContent,'');
  assert.equal(el.commands.hidden,true);
  assert.equal(el.actions.hidden,true);
  assert.match(el.message.textContent,/changed/i);
});

test('the worker must still refer to the active tab when its reply arrives',async()=>{
  const {browser,el,tab,answer}=await open('script');
  const late=Promise.withResolvers();
  browser.runtime.sendMessage=()=>late.promise;
  const pending=el.refresh.onclick();
  await settled();
  tab.active=false;
  late.resolve(answer);
  await pending;
  assert.equal(el.commands.hidden,true);
  assert.equal(el.actions.hidden,true);
  assert.equal(el.switcher.hidden,true);
  assert.match(el.message.textContent,/changed/i);
});

test('an answer from a previous editor choice or install copy cannot report on the new page',async()=>{
  const {browser,el,answer}=await open('script',{state:{host:'missing'}});
  const late=Promise.withResolvers(), send=browser.runtime.sendMessage;
  browser.runtime.sendMessage=m=>m.do==='editor' ? late.promise : send(m);
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>late.promise}});
  const choice=el.editor.onchange(), copy=el.copy.onclick();
  answer.host='ready';
  await el.refresh.onclick();
  late.reject(Error('old'));
  await Promise.all([choice,copy]);
  assert.equal(el.feedback.textContent,'');
});

test('both Refresh controls are disabled until the preview ends',async()=>{
  const {browser,el}=await open('script',{state:{host:'connecting'}});
  const execute=browser.scripting.executeScript, gate=Promise.withResolvers();
  browser.scripting.executeScript=async req=>{
    if (req.func.name==='probe') await gate.promise;
    return execute(req);
  };
  const reading=el.again.onclick();
  await settled();
  assert.equal(el.again.hidden,false);
  assert.deepEqual([el.refresh.disabled,el.again.disabled],[true,true]);
  gate.resolve();
  await reading;
  assert.deepEqual([el.refresh.disabled,el.again.disabled],[false,false]);
});

test('no earlier preview title while the replacement source is loading',async()=>{
  const {browser,el}=await open('script');
  const execute=browser.scripting.executeScript, gate=Promise.withResolvers();
  const saved=[{documentId:'d1',result:{kind:'ok',record:{id:ids.record,name:'Earlier',script:'earlier'}}}];
  browser.scripting.executeScript=req=>req.func.name==='probe' ? saved : execute(req);
  await el.refresh.onclick();
  assert.equal(el.name.textContent,'Earlier');
  browser.scripting.executeScript=req=>req.func.name==='probe' ? gate.promise : execute(req);
  const reading=el.refresh.onclick();
  await settled();
  assert.equal(el.name.textContent,'Script Include record');
  assert.equal(el.source.textContent,'');
  gate.resolve(saved);
  await reading;
});

test('a real form without a session marker still offers Show fields only',async()=>{
  const {el,messages}=await open('record',{g_ck:null});
  assert.equal(el['show-fields-btn'].hidden,false);
  assert.equal(el.commands.hidden,true);
  await el['show-fields-btn'].onclick();
  assert.equal(messages.at(-1).do,'toggle-fields');
});

test('a pending switcher cannot fill the next page after the worker disconnects',async()=>{
  const {browser,el,answer}=await open('script');
  const execute=browser.scripting.executeScript, gate=Promise.withResolvers();
  browser.scripting.executeScript=async req=>{
    if (req.func.name==='get') await gate.promise;
    return execute(req);
  };
  await el.refresh.onclick();
  await settled();
  assert.match(el['set-note'].textContent,/Loading/);
  answer.connected=false;
  await el.refresh.onclick();
  gate.resolve();
  await settled();
  assert.equal(el['set-current'].textContent+el['set-note'].textContent,'');
  assert.equal(el['set-list'].all('button').length,0);
});

test('an older worker error cannot replace current feedback',async()=>{
  const {browser,el}=await open('script');
  const send=browser.runtime.sendMessage, late=Promise.withResolvers();
  browser.runtime.sendMessage=()=>late.promise;
  const first=el.refresh.onclick();
  await settled();
  browser.runtime.sendMessage=send;
  await el.refresh.onclick();
  late.reject(Error('old'));
  await first;
  assert.equal(el.feedback.textContent,'');
});
