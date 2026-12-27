import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {history} from '../dist/set-history.js';
import {switchUpdateSet} from '../dist/updatesets.js';

const setDef='6'.repeat(32), setGlobalDef='7'.repeat(32), setGlobalWork='8'.repeat(32);

async function openPopup({isDefault=false,unsaved=false,denied=false,switchReply,before}={}) {
  const elements=dom();
  const instance=new Instance();
  instance.tables.sys_update_set=[
    {sys_id:ids.set,name:'Greeting work',state:'in progress',is_default:isDefault?'true':'false',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-02 03:04:05'},
    {sys_id:setDef,name:'Default',state:'in progress',is_default:'true',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-01 00:00:00'},
    {sys_id:setGlobalDef,name:'Default',state:'in progress',is_default:'true',application:'global','application.name':'Global','application.scope':'global',sys_updated_on:'2026-01-01 00:00:00'},
    {sys_id:setGlobalWork,name:'Global <b>work</b>',state:'in progress',is_default:'false',application:'global','application.name':'Global','application.scope':'global',parent:setGlobalDef,'parent.name':'Default',sys_updated_on:'2026-01-03 04:05:06'},
  ];
  if (denied) instance.denied.add('concoursepicker');
  globalThis.chrome=new Chrome(instance);
  const tab=chrome.tab('/sys_script_include.do?sys_id='+ids.record,{
    active:true,
    g_form:{getTableName:()=>'sys_script_include',getUniqueValue:()=>ids.record,isNewRecord:()=>false,modified:unsaved}
  });
  chrome.granted.add(origin+'/*');
  if (before) instance.before=before;
  const sent=[];
  const saved=history(new Set([origin]));
  chrome.runtime.sendMessage=async m=>{
    if (m.do==='pin-set') return saved.pin(origin,m.item);
    sent.push(m);
    if (m.do==='state') {
      return {
        origin,connected:true,host:'ready',editor:'',doubleClick:true,
        look:{servicenow:true,unsaved,record:{table:'sys_script_include',id:ids.record}},
        instance:{origin,user:{id:ids.user,name:'Dev Example'},scope:{id:ids.scope,name:'Acme App'},
          updateSet:{id:ids.set,name:'Greeting work',state:'in progress',isDefault},production:false}
      };
    }
    if (m.do==='switch-set') {
      if (switchReply) return switchReply;
      return switchUpdateSet(origin,m.target,m.allowScopeChange);
    }
    return {};
  };
  await import('../dist/popup.js?switcher='+Math.random());
  for (let i=0;i<6;i++) await new Promise(setImmediate);
  return {elements,instance,tab,sent};
}

test('popup switcher warns on default set, labels cross-scope switch, switches, offers Undo and Reload with unsaved warning',async()=>{
  const {elements,tab,sent}=await openPopup({isDefault:true,unsaved:true});
  assert.equal(elements.switcher.hidden,false);
  assert.equal(elements['set-warning'].hidden,false,'default warning shown');
  const buttons=elements['set-list'].all('button');
  const workRow=elements['set-list'].all('li').find(li=>li.textContent.includes('Global <b>work</b>'));
  const crossBtn=workRow.all('button').find(b=>b.textContent==='Switch to Global and this set');
  assert.ok(crossBtn,'cross-scope button text');
  // Hostile name kept as literal text
  assert.ok(elements['set-list'].textContent.includes('Global <b>work</b>'));

  // Pin a set and verify only sys_id, name, scope are stored
  const pinBtn=buttons.find(b=>b.attributes['aria-label']==='Pin Global <b>work</b>, Global');
  assert.ok(pinBtn);
  await pinBtn.onclick();
  const stored=chrome.storage.local.data.updateSets[origin];
  assert.equal(stored.pinned.length,1);
  assert.deepEqual(Object.keys(stored.pinned[0]).sort(),['name','scope','sys_id']);

  // Switch across scopes
  await crossBtn.onclick();
  assert.ok(sent.some(m=>m.do==='switch-set' && m.target.id===setGlobalWork));
  assert.match(elements['set-status'].textContent,/Now in Global <b>work<\/b>, Global\./);
  assert.match(elements['set-status'].textContent,/keep the old scope until they are reloaded/);
  assert.equal(elements['set-actions'].hidden,false);
  const actButtons=elements['set-actions'].all('button');
  assert.ok(actButtons.some(b=>b.textContent==='Undo'));
  const reloadBtn=actButtons.find(b=>b.textContent==='Reload active tab');
  assert.ok(reloadBtn);
  assert.match(elements['set-actions'].textContent,/unsaved changes/);
  assert.deepEqual(chrome.reloaded,[],'never reloaded unasked');
  await reloadBtn.onclick();
  assert.deepEqual(chrome.reloaded,[]);
  assert.equal(reloadBtn.textContent,'Reload and lose changes');
  await reloadBtn.onclick();
  assert.deepEqual(chrome.reloaded,[tab.id]);
});

test('popup switcher offers Go back when scope changed but set did not',async()=>{
  const {elements}=await openPopup({
    switchReply:{
      ok:false,scopeChanged:true,
      previous:{scopeId:ids.scope,scopeName:'Acme App',setId:ids.set,setName:'Greeting work [Acme App]'},
      current:{scopeId:'global',scopeName:'Global',setId:setGlobalDef,setName:'Default [Global]'}
    }
  });
  const crossBtn=elements['set-list'].all('button').find(b=>b.textContent==='Switch to Global and this set');
  await crossBtn.onclick();
  assert.match(elements['set-status'].textContent,/Scope changed to Global, but update set is now Default \[Global\]/);
  assert.ok(elements['set-actions'].all('button').some(b=>b.textContent==='Go back'));
});

test('popup switcher explains 403 access denied clearly',async()=>{
  const {elements}=await openPopup({denied:true});
  assert.match(elements['set-note'].textContent,/administrators/i);
});

const cross=elements=>elements['set-list'].all('li').find(li=>li.textContent.includes('Global <b>work</b>'))
  .all('button').find(b=>b.textContent.startsWith('Switch'));
const deniedScope=/ServiceNow does not let you enter this scope/;
const applications='/api/now/ui/concoursepicker/application';
const old={id:ids.set,name:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'};

for (const label of ['Undo','Go back']) test(label+' sends the exact previous set and scope and restores them',async()=>{
  const {elements,sent,instance}=await openPopup();
  if (label==='Go back') instance.before=path=>path.endsWith('/updateset')?{status:403,type:'application/json',body:'{}'}:undefined;
  await cross(elements).onclick();
  instance.before=()=>{};
  await elements['set-actions'].all('button').find(b=>b.textContent===label).onclick();
  assert.deepEqual(sent.filter(m=>m.do==='switch-set').at(-1).target,old);
  assert.equal(elements['set-current'].textContent,'Greeting work · Acme App');
  assert.equal(instance.calls.filter(c=>c===applications).length,1);
});

test('Go back also appears when only the set changed unexpectedly',async()=>{
  const {elements,sent}=await openPopup({switchReply:{ok:false,
    previous:{scopeId:ids.scope,scopeName:'Acme App',setId:ids.set,setName:'Greeting work'},
    current:{scopeId:ids.scope,scopeName:'Acme App',setId:setDef,setName:'Default'}}});
  await cross(elements).onclick();
  const back=elements['set-actions'].all('button').find(b=>b.textContent==='Go back');
  assert.ok(back);
  await back.onclick();
  assert.deepEqual(sent.at(-1).target,old);
});

test('unlisted scopes, malformed lists and failed reads give no cross-scope switch',async()=>{
  const app={sysId:ids.scope,scopeName:'x_acme_app',name:'Acme App',className:'sys_app',protectionPolicyReadOnly:false};
  for (const list of [[app],[app,{sysId:'global'}],null]) {
    const {elements,instance}=await openPopup({before:path=>path===applications?
      {status:list?200:403,type:'application/json',body:JSON.stringify({result:{current:ids.scope,list}})}:undefined});
    assert.equal(instance.calls.filter(c=>c===applications).length,1);
    assert.equal(cross(elements),undefined);
    assert.ok(elements['set-list'].all('button').some(b=>b.textContent==='Switch'));
    if (list?.length===1) assert.match(elements['set-list'].textContent,deniedScope);
  }
});

test('a scope 403 explains the refusal and stops before the set PUT',async()=>{
  const {elements,instance}=await openPopup();
  instance.before=(_,method)=>method==='PUT'?{status:403,type:'application/json',body:'{}'}:undefined;
  await cross(elements).onclick();
  assert.match(elements['set-status'].textContent,deniedScope);
  assert.equal(instance.calls.filter(c=>c.startsWith('PUT ')).length,1);
});

test('failed verification after sign-out clears all stale destinations',async()=>{
  const {elements,instance}=await openPopup();
  instance.before=path=>{ if (path.endsWith('/updateset')) instance.signedIn=false; };
  await cross(elements).onclick();
  assert.equal(elements['set-status'].textContent,'The scope or set may have changed. Sign in and refresh to check.');
  for (const id of ['context','set-current','set-list','set-quick','set-actions']) assert.doesNotMatch(elements[id].textContent,/Greeting work|Switch|Undo/);
});

test('a late PUT is not a confirmed failure even if a read still shows the old set',async()=>{
  const {elements,instance}=await openPopup();
  instance.before=(_,method)=>method==='PUT'?{timeout:true}:undefined;
  await cross(elements).onclick();
  assert.match(elements['set-status'].textContent,/not known yet/i);
  assert.doesNotMatch(elements['set-status'].textContent,/Could not switch/);
});

test('the worker disappearing before the switch answer clears the old destination',async()=>{
  const {elements}=await openPopup();
  chrome.runtime.sendMessage=async()=>{throw Error('worker stopped')};
  await cross(elements).onclick();
  assert.equal(elements['set-current'].textContent,'');
  assert.match(elements['set-status'].textContent,/may have changed/);
});

test('an older read cannot bring the stale set back after a lost worker reply',async()=>{
  const {elements}=await openPopup();
  const gate=Promise.withResolvers();
  const started=Promise.withResolvers();
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{
    const reply=await execute(request);
    if (request.args?.[1]?.includes('/table/sys_update_set?')) {
      started.resolve();
      await gate.promise;
    }
    return reply;
  };
  elements['set-reload-list'].onclick();
  await started.promise;
  chrome.runtime.sendMessage=async()=>{throw Error('worker stopped')};
  await cross(elements).onclick();
  gate.resolve();
  await new Promise(setImmediate);
  assert.equal(elements['set-current'].textContent,'');
  assert.equal(elements['set-list'].textContent,'');
});

test('a running push explains why the switch was refused',async()=>{
  const {elements}=await openPopup({switchReply:{ok:false,problem:'push_in_progress'}});
  await cross(elements).onclick();
  assert.match(elements['set-status'].textContent,/push.*running/i);
});
