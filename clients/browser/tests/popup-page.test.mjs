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
// Exactly one of these may be filled. The class of the page and the slot decide it in the style sheet.
const leads=['connect','copy','open','show-fields-btn','again'];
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
  ['service_old','Update NowSync on this computer',/Update the NowSync service and restart it/],
  ['extension_old','Update the NowSync extension',/Update the NowSync extension and reload it/],
  ['failed','NowSync does not answer',/Run nowsync doctor and refresh/],
  ['connecting','Reconnecting to NowSync',/Try again/],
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
test('the title names the record that Open opens, not the one of an older read',async()=>{
  const {el}=await open('script',{state:{look:{servicenow:true,unsaved:false,record:{table:'sys_script',id:ids.other}}}});
  assert.equal(el.name.textContent,'Business rule record');
  assert.equal(el.meta.textContent,ids.other);
});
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
  assert.ok(leads.filter(id=>id!=='copy').every(id=>[el[id].hidden,el.connection.hidden,el.actions.hidden].includes(true)));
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
