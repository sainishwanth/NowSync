import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';

const setDef='6'.repeat(32), setGlobalDef='7'.repeat(32), setGlobalWork='8'.repeat(32);

async function openPopup({isDefault=false,unsaved=false,denied=false,switchReply}={}) {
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
  const sent=[];
  chrome.runtime.sendMessage=async m=>{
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
      // Simulate real switch in fake instance
      instance.reply('/api/now/ui/concoursepicker/application',undefined,'PUT',JSON.stringify({app_id:m.target.scopeId}));
      instance.reply('/api/now/ui/concoursepicker/updateset',undefined,'PUT',JSON.stringify({name:`${m.target.name} [${m.target.scopeName}]`,sysId:m.target.id}));
      return {
        ok:true,
        previous:{scopeId:ids.scope,scopeName:'Acme App',setId:ids.set,setName:'Greeting work [Acme App]'},
        current:{scopeId:m.target.scopeId,scopeName:m.target.scopeName,setId:m.target.id,setName:`${m.target.name} [${m.target.scopeName}]`}
      };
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
  const pinBtn=buttons.find(b=>b.attributes['aria-label']==='Pin Global <b>work</b>');
  assert.ok(pinBtn);
  await pinBtn.onclick();
  const stored=chrome.storage.local.data.updateSets[origin];
  assert.equal(stored.pinned.length,1);
  assert.deepEqual(Object.keys(stored.pinned[0]).sort(),['name','scope','sys_id']);

  // Switch across scopes
  await crossBtn.onclick();
  assert.ok(sent.some(m=>m.do==='switch-set' && m.target.id===setGlobalWork));
  assert.match(elements['set-status'].textContent,/Now in Global <b>work<\/b> \[Global\], Global\./);
  assert.match(elements['set-status'].textContent,/keep the old scope until they are reloaded/);
  assert.equal(elements['set-actions'].hidden,false);
  const actButtons=elements['set-actions'].all('button');
  assert.ok(actButtons.some(b=>b.textContent==='Undo'));
  const reloadBtn=actButtons.find(b=>b.textContent==='Reload active tab');
  assert.ok(reloadBtn);
  assert.match(elements['set-actions'].textContent,/unsaved changes/);
  assert.deepEqual(chrome.reloaded,[],'never reloaded unasked');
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
