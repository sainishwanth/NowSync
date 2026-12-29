// Every field beside the Script Include, through the whole worker.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../dist/background.js';
import {Chrome} from './chrome.mjs';
import {Instance,ids,origin} from './instance.mjs';
import {Service,opened} from './service.mjs';
const writable=[['sys_script','script'],['sys_script_client','script'],['sp_widget','script'],['sp_widget','template'],['sp_widget','css'],['sys_ui_script','script'],['sys_script_fix','script'],
  ['sp_widget','client_script'],
  ['sp_widget','link'],
  ['sys_ui_action','script'],
  ['catalog_script_client','script'],
];
const readOnly=[
  ['sys_ui_page','html'],
  ['sys_ui_page','client_script'],
  ['sys_ui_page','processing_script'],
  ['sys_ui_macro','xml'],
  ['sysauto_script','script'],
  ['sysevent_script_action','script'],
  ['sys_ws_operation','operation_script'],
  ['sp_angular_provider','script'],
  ['sp_css','css'],
  ['sp_header_footer','script'],
  ['sp_header_footer','template'],
  ['sp_header_footer','css'],
  ['sp_header_footer','client_script'],
  ['sp_header_footer','link'],
];
const exact='\ufeff/* saved λ */\r\n\t<b>\n\n';

async function setup(table,fields) {
  const remote=new Instance();
  const row={sys_id:ids.record,name:'Acme greeting',sys_class_name:table,...fields,sys_scope:ids.scope,'sys_scope.scope':'x_acme_app',
    sys_mod_count:'7',sys_updated_on:'2026-01-02 03:04:05',sys_updated_by:'dev.example'};
  remote.tables[table]=[row];
  const browser=globalThis.chrome=new Chrome(remote), service=new Service(browser);
  const tab=browser.tab(`/${table}.do?sys_id=${ids.record}`,{active:true});
  const say=m=>new Promise(resolve=>browser.runtime.onMessage.emit(m,{id:browser.runtime.id},resolve));
  start();
  browser.granted.add(origin+'/*');
  await say({do:'connect',origin});
  const target={origin,table,recordId:ids.record};
  const change={...target,text:exact+'next',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op'};
  return {remote,row,browser,service,tab,say,target,change,patches:()=>remote.calls.filter(c=>c.startsWith('PATCH'))};
}

for (const [table,field] of [...writable,...readOnly]) test(`${table}.${field} is opened, read and captured per record`,async()=>{
  const {remote,service,tab,say,target}=await setup(table,{[field]:exact});
  const state=await say({do:'state',tabId:tab.id,url:tab.url});
  assert.deepEqual(state.look.record,{table,id:ids.record});
  assert.deepEqual(await say({do:'open',tabId:tab.id,...target,field,editor:'none'}),{result:opened});
  assert.deepEqual(service.sent('field.open'),[{...target,field,preferredEditor:'none'}]);

  const {result}=await service.ask('provider.read',{...target,fields:[field]});
  assert.deepEqual(result.fields,[{field,access:'present',text:exact}]);
  assert.equal(result.name,'Acme greeting');assert.deepEqual(result.scope,{id:ids.scope,name:'x_acme_app'});

  const entry={update_set:ids.set,sys_mod_count:'1',sys_updated_on:'2026-01-02 03:05:06',sys_updated_by:'dev.example'};
  remote.tables.sys_update_xml=[{...entry,sys_id:ids.other,name:`${table}_${ids.record}`},{...entry,sys_id:ids.set,name:`${table}_${ids.other}`}];
  const captured=await service.ask('provider.capture',{...target,updateSetId:ids.set});
  assert.deepEqual(captured.result.entries.map(e=>e.id),[ids.other]);
});
for (const [table,field] of readOnly) test(`${table}.${field} refuses an update before any request`,async()=>{
  const {remote,row,service,change,patches}=await setup(table,{[field]:exact});
  const calls=remote.calls.length;
  const reply=await service.ask('provider.update',{...change,field});
  assert.equal(patches().length,0);
  assert.equal(reply.error.data.outcome,'field_read_only');
  assert.equal(remote.calls.length,calls);
  assert.equal(row[field],exact);
});
for (const [table,field,actual] of [
  ['sp_widget','client_script','sp_header_footer'],
  ['sp_widget','link',undefined],
  ['sys_script_client','script','catalog_script_client'],
  ['catalog_script_client','script','sys_script_client'],
  ['sys_ui_action','script',undefined],
]) test(`${table}.${field} refuses a different or hidden class (${actual})`,async()=>{
  const {service,change,patches}=await setup(table,{[field]:exact,sys_class_name:actual});
  const reply=await service.ask('provider.update',{...change,field});
  assert.deepEqual(patches(),[]);
  assert.equal(reply.error.data.outcome,'unsupported_field');
});
test('a record that is gone before the push is not called another class',async()=>{
  const {remote,service,change,patches}=await setup('sp_widget',{link:exact});
  remote.tables.sp_widget=[];
  assert.equal((await service.ask('provider.update',{...change,field:'link'})).error.data.outcome,'update_rejected');
  assert.deepEqual(patches(),[]);
});
for (const [table,field] of writable) test(`${table}.${field} is pushed once`,async()=>{
  const fields=table==='sp_widget'?{script:'server',client_script:'client',link:'link',template:'html',css:'style'}:{};
  const {row,service,change,patches}=await setup(table,{...fields,[field]:exact});
  const reply=await service.ask('provider.update',{...change,field});
  assert.equal(reply.error,undefined);
  assert.equal(reply.result.revision,'8');
  assert.deepEqual(patches(),[`PATCH /api/now/table/${table}/${ids.record} ${JSON.stringify({[field]:exact+'next'})}`]);
  for (const [key,value] of Object.entries({...fields,[field]:exact+'next'})) assert.equal(row[key],value);
});
for (const [table,field] of writable) test(`${table}.${field}: a lost reply is not sent again`,async()=>{
  const {remote,service,change,patches}=await setup(table,{[field]:exact});
  remote.before=(path,method)=>method==='PATCH'?{status:500,type:'text/plain',body:'no'}:undefined;
  assert.equal((await service.ask('provider.update',{...change,field})).error.data.outcome,'instance_unavailable');
  assert.equal(patches().length,1);
});
for (const [table,field] of [['sys_script','condition'],['sys_script_client','css'],['sp_widget','option_schema'],['sys_ui_script','description'],['sys_ui_page','script'],['sys_ws_operation','script'],['sys_user','script']])
  test(`${table}.${field} is refused without a request`,async()=>{
    const {remote,service,tab,say,target,change}=await setup(table,{[field]:exact});
    const calls=remote.calls.length;
    assert.deepEqual(await say({do:'open',tabId:tab.id,...target,field}),{problem:'unsupported_field'});
    assert.equal((await service.ask('provider.read',{...target,fields:[field]})).error.data.outcome,'unsupported_field');
    assert.equal((await service.ask('provider.update',{...change,field})).error.data.outcome,'unsupported_field');
    assert.equal(service.sent('field.open').length,0);assert.equal(remote.calls.length,calls);
  });
test('the keyboard command opens the server script of a widget',async()=>{
  const {browser,service,tab,target}=await setup('sp_widget',{script:exact});
  browser.commands.onCommand.emit('open-in-editor',tab);
  for (let i=0;i<60;i++) await new Promise(setImmediate);
  assert.deepEqual(service.sent('field.open'),[{...target,field:'script'}]);
});
for (const [table,field] of [['sys_ui_page','html'],['sys_ui_macro','xml'],['sys_ws_operation','operation_script'],['sp_css','css']])
  test(`the keyboard command opens ${field} of ${table}, which has no script field`,async()=>{
    const {browser,service,tab,target}=await setup(table,{[field]:exact});
    browser.commands.onCommand.emit('open-in-editor',tab);
    for (let i=0;i<60;i++) await new Promise(setImmediate);
    assert.deepEqual(service.sent('field.open'),[{...target,field}]);
  });
