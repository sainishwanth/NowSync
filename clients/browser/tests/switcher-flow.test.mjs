import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {start} from '../dist/background.js';
import {Instance,origin,ids} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {Service} from './service.mjs';

const globalSet={sys_id:ids.other,name:'Zulu',application:'global','application.name':'Global','application.scope':'global',state:'in progress',is_default:'false'};
const target={id:ids.other,name:'Zulu',scopeId:'global',scopeName:'Global'};
const saved=row=>({sys_id:row.sys_id,name:row.name,scope:row['application.name']});
const many=row=>Array.from({length:201},(_,i)=>({...row,sys_id:i.toString(16).padStart(32,'0'),name:'Alpha '+i}));
const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit({origin,...m},{id:chrome.runtime.id},resolve));
async function setup() {
  const instance=new Instance();
  const rows=instance.tables.sys_update_set;
  rows.push({...globalSet});
  globalThis.chrome=new Chrome(instance);
  const tab=chrome.tab('/sys_script_include.do?sys_id='+ids.record,{active:true});
  chrome.granted.add(origin+'/*');
  new Service(chrome);
  start();
  await ask({do:'connect'});
  chrome.runtime.sendMessage=ask;
  return {instance,rows,tab};
}
async function popup() {
  const el=dom();
  await import('../dist/popup.js?flow='+Math.random());
  await wait(10);
  return el;
}
const button=(el,text)=>el['set-actions'].all('button').find(b=>b.textContent===text);
const list=el=>el['set-list'].all('li').map(li=>li.all('b')[0].textContent);
const reload=async el=>{await el['set-reload-list'].onclick();await wait(5)};
const type=(el,text)=>{el['set-filter'].value=text;el['set-filter'].oninput();return wait(320)};
const puts=instance=>instance.calls.filter(c=>c.startsWith('PUT '));

test('worker records recent without a popup; reopening offers Undo to the exact pair, no stale context',async()=>{
  const {instance}=await setup();
  assert.equal((await ask({do:'switch-set',target})).ok,true);
  assert.deepEqual(chrome.storage.local.data.updateSets?.[origin],{pinned:[],recent:[saved(globalSet)]});
  const el=await popup();
  assert.doesNotMatch(el.context.textContent,/Scope|Update set/);
  assert.match(el['set-quick'].textContent,/Recent.*Zulu/);
  assert.ok(button(el,'Undo'));
  await button(el,'Undo').onclick();
  assert.equal(instance.tables.sys_user_preference[0].value,ids.set);
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.doesNotMatch(el.context.textContent,/Global|Zulu/);
});

test('Disconnect deletes just this origin’s pins, history and Undo',async()=>{
  await setup();
  await ask({do:'switch-set',target});
  const entry={pinned:[saved(globalSet)],recent:[saved(globalSet)]};
  await chrome.storage.local.set({updateSets:{other:entry,[origin]:entry}});
  await ask({do:'disconnect'});
  assert.deepEqual(chrome.storage.local.data.updateSets,{other:entry});
  assert.deepEqual(chrome.storage.session.data,{});
});

for (const drift of ['scope','set']) test('Undo refuses '+drift+' drift without a PUT and disappears on reopen',async()=>{
  const {instance,rows}=await setup();
  await ask({do:'switch-set',target});
  const el=await popup();
  const undo=button(el,'Undo');
  assert.ok(undo);
  if (drift==='scope') rows[1].application=ids.scope;
  else instance.tables.sys_user_preference[0].value=rows.at(-1).sys_id;
  const before=puts(instance);
  await undo.onclick();
  assert.deepEqual(puts(instance),before);
  assert.match(el['set-status'].textContent,/changed.*nothing|nothing.*changed/i);
  assert.equal(button(await popup(),'Undo'),undefined);
});

test('off-page Default, pins and recent survive truncation; only confirmed closed sets are pruned',async()=>{
  const {instance,rows}=await setup();
  rows[0].is_default='true';
  rows.push(...many(rows[0]));
  const absent={...saved(globalSet),sys_id:ids.record};
  await chrome.storage.local.set({updateSets:{[origin]:{pinned:[saved(globalSet),absent],recent:[saved(rows[0])]}}});
  const el=await popup();
  assert.match(el['set-quick'].textContent,/Pinned.*Zulu.*Recent.*Greeting work/);
  assert.equal(el['set-warning'].hidden,false);
  assert.match(el['set-warning'].textContent,/Default.*will not push/);
  const queries=instance.calls.map(c=>new URL(c,origin).searchParams.get('sysparm_query')).filter(q=>q?.startsWith('sys_idIN'));
  assert.equal(queries.length,1);
  assert.ok(queries[0].includes(ids.other) && queries[0].includes(ids.set));
  instance.hidden.add('sys_update_set.is_default');
  rows[1].state='complete';
  await reload(el);
  assert.match(el['set-warning'].textContent,/unknown/i);
  assert.deepEqual(chrome.storage.local.data.updateSets[origin].pinned,[absent]);
  assert.doesNotMatch(el['set-quick'].textContent,/Zulu/);
});

test('200 slots start with the current scope; clear and later searches still reach the server',async()=>{
  const {rows,instance}=await setup();
  rows.push(...many(globalSet));
  const el=await popup();
  assert.equal(list(el)[0],'Greeting work');
  assert.equal(list(el).length,200);
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
  await type(el,'');
  assert.equal(list(el).length,200);
  await type(el,'Greeting');
  assert.deepEqual(list(el),['Greeting work']);
  assert.ok(instance.calls.some(c=>decodeURIComponent(c).includes('nameLIKEGreeting')));
});

test('an older search cannot replace a newer one',async()=>{
  const {rows}=await setup();
  rows.push(...many(globalSet));
  const el=await popup();
  const gate=Promise.withResolvers(),execute=chrome.scripting.executeScript;
  let delayed=false;
  chrome.scripting.executeScript=async request=>{
    const answer=await execute(request);
    if (request.args?.[1]?.includes('nameLIKEAlpha')) {delayed=true;await gate.promise;}
    return answer;
  };
  await type(el,'Alpha');
  await type(el,'Zulu');
  assert.ok(delayed);
  assert.deepEqual(list(el),['Zulu']);
  gate.resolve();await wait(10);
  assert.deepEqual(list(el),['Zulu']);
});

test('skip and count odd rows, name each switch by set and scope',async()=>{
  const {rows}=await setup();
  rows.push({...globalSet,name:''},{...globalSet,name:'Odd\u202e'}, {...globalSet,application:''});
  const el=await popup();
  assert.deepEqual(list(el),['Greeting work','Zulu']);
  assert.match(el['set-note'].textContent,/3 .*left out|left out 3/i);
  assert.match(el['set-list'].all('button').at(-1).attributes['aria-label'],/Zulu.*Global/);
});

test('a failed current read clears the old pair and Undo, including on sign-out',async()=>{
  const {instance}=await setup();
  await ask({do:'switch-set',target});
  const el=await popup();
  assert.ok(button(el,'Undo'));
  instance.signedIn=false;
  await reload(el);
  assert.equal(el['set-current'].textContent,'');
  assert.equal(button(el,'Undo'),undefined);
  assert.equal(el['set-quick'].textContent,'');
  assert.deepEqual(list(el),[]);
  assert.match(el['set-note'].textContent,/Sign in/);
});

test('a partial switch survives reopening as Go back, never recent',async()=>{
  const {instance}=await setup();
  instance.before=path=>path.endsWith('/updateset')?{status:403,type:'application/json',body:'{}'}:undefined;
  assert.equal((await ask({do:'switch-set',target})).scopeChanged,true);
  instance.before=()=>{};
  const el=await popup();
  assert.ok(button(el,'Go back'));
  assert.equal(el['set-quick'].textContent,'');
  assert.equal(el['set-warning'].hidden,false);
  await button(el,'Go back').onclick();
  assert.equal(instance.tables.sys_user_preference[0].value,ids.set);
});

test('closed off-page pins disappear on clearing search, not just on opening',async()=>{
  const {rows}=await setup();
  rows.push(...many(rows[0]));
  await chrome.storage.local.set({updateSets:{[origin]:{pinned:[saved(globalSet)],recent:[]}}});
  const el=await popup();
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
  rows[1].state='complete';
  await type(el,'');
  assert.equal(el['set-quick'].textContent,'');
  assert.deepEqual(chrome.storage.local.data.updateSets[origin].pinned,[]);
});

test('failed table and picker reads clear results and give different advice',async()=>{
  const {instance}=await setup();
  const el=await popup();
  instance.denied.add('sys_update_set');
  await reload(el);
  assert.match(el['set-note'].textContent,/update set table/i);
  assert.doesNotMatch(el['set-note'].textContent,/administrator/i);
  assert.match(el['set-current'].textContent,/Greeting work/);
  assert.deepEqual(list(el),[]);
  instance.denied.clear();await reload(el);
  assert.equal(list(el).length,2);
  instance.denied.add('concoursepicker');await reload(el);
  assert.match(el['set-note'].textContent,/picker/i);
  assert.deepEqual(list(el),[]);
});

for (const state of ['new','unknown','clean','edited later']) test('Reload checks input again: '+state,async()=>{
  const {tab}=await setup();
  if (state==='new') tab.url=origin+'/sys_script_include.do?sys_id=-1';
  tab.g_form={getTableName:()=>'sys_script_include',getUniqueValue:()=>ids.record,isNewRecord:()=>state==='new',modified:state==='unknown'?undefined:state==='new'};
  const el=await popup();
  await el['set-list'].all('button').at(-1).onclick();
  const reload=button(el,'Reload active tab');
  if (state==='edited later') tab.g_form.modified=true;
  await reload.onclick();
  if (state!=='clean') {
    assert.deepEqual(chrome.reloaded,[]);
    assert.equal(reload.textContent,'Reload and lose changes');
    await reload.onclick();
  }
  assert.deepEqual(chrome.reloaded,[tab.id]);
});
