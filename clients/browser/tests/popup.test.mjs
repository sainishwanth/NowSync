import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,origin,ids} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {opened} from './service.mjs';

test('popup connects only this origin, shows context, opens a saved version and explains missing host',async()=>{
  const elements=dom(), messages=[];
  const instance=new Instance();
  Object.assign(instance.tables.sys_update_set[0],{name:'Work',application:'global','application.name':'Global'});
  const browser=new Chrome(instance);
  browser.tab('/sys_script_include.do?sys_id='+ids.record,{active:true});
  const state={origin,connected:false,editor:'emacs',look:{record:{table:'sys_script_include',id:ids.record},unsaved:true}};
  let permission;
  globalThis.chrome={
    tabs:browser.tabs,scripting:browser.scripting,storage:browser.storage,
    permissions:{request:async p=>{permission=p;return true}},
    runtime:{id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',sendMessage:async m=>{
      messages.push(m);
      if(m.do==='connect') Object.assign(state,{connected:true,host:'ready',instance:{user:{name:'Dev Example'},scope:{name:'Global'},updateSet:{name:'Work'}}});
      return m.do==='open'?{result:opened}:state;
    }}
  };
  await import('../dist/popup.js');
  await new Promise(setImmediate);
  assert.equal(elements.connect?.textContent,'Connect');
  await elements.connect.onclick();
  assert.deepEqual(permission,{origins:[origin+'/*']});
  await new Promise(setImmediate);
  assert.equal(elements.context.textContent,'Dev Example');
  assert.equal(elements['set-current'].textContent,'Work · Global');
  assert.match(elements.draft.textContent,/saved version/i);
  assert.equal(elements.target.hidden,false);
  assert.equal(elements.editor.value,'emacs');
  assert.equal(elements.open.textContent,'Open in Emacs');
  for (const [value,label] of [['none','Save file only'],['','Open in editor'],['neovim','Open in Neovim']]) {
    elements.editor.value=value;
    await elements.editor.onchange();
    assert.deepEqual(messages.at(-1),{do:'editor',editor:value});
    assert.equal(elements.open.textContent,label);
  }
  await elements.open.onclick();
  assert.equal(messages.at(-1).editor,'neovim');
  assert.match(elements.feedback.textContent,/Neovim/);
  state.host='missing';
  await elements.refresh.onclick();
  assert.equal(elements.install.hidden,false);
  assert.ok(elements.command.textContent.endsWith(chrome.runtime.id));
});
