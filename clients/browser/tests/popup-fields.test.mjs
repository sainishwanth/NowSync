import test from 'node:test';
import assert from 'node:assert/strict';
import {origin,ids} from './instance.mjs';
import {opened} from './service.mjs';

test('popup offers the files of a widget and keeps the choice; other records need none',async()=>{
  const elements={}, messages=[];
  globalThis.Option=class { constructor(text) { this.text=this.value=text; } };
  globalThis.document={body:{},getElementById:id=>elements[id]??={focus(){},append(){},setAttribute(){},options:[],replaceChildren(...all) { this.options=all;this.value=all[0]?.value; }}};
  const tab={id:1,url:origin+'/sp_widget.do?sys_id='+ids.record};
  const state={origin,connected:true,host:'ready',look:{record:{table:'sp_widget',id:ids.record},unsaved:false}};
  globalThis.chrome={
    tabs:{query:async()=>[tab]},
    scripting:{executeScript:async({world,func})=>[{documentId:'d1',result:func.name==='look'?state.look:world?{kind:'form'}:tab.url}]},
    runtime:{id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',sendMessage:async m=>{messages.push(m);return m.do==='open'?{result:opened}:state}}
  };
  await import('../dist/popup.js');
  await new Promise(setImmediate);
  assert.equal(elements.fields?.hidden,false);
  assert.deepEqual(elements.field.options.map(o=>o.value),['script','template','css','client_script','link']);
  assert.match(elements.message.textContent,/preview.*only.*Script Include/i);
  await elements.open.onclick();
  assert.equal(messages.at(-1).field,'script');
  elements.field.value='css';
  await elements.refresh.onclick();
  await elements.open.onclick();
  assert.equal(messages.at(-1).table,'sp_widget');assert.equal(messages.at(-1).field,'css');
  state.look={record:{table:'sys_script',id:ids.record},unsaved:false};
  await elements.refresh.onclick();
  assert.equal(elements.fields.hidden,true);
  await elements.open.onclick();
  assert.equal(messages.at(-1).table,'sys_script');assert.equal(messages.at(-1).field,'script');
  chrome.runtime.sendMessage=async()=>({problem:'no_record'});
  await elements['show-fields-btn'].onclick();
  assert.match(elements.feedback.textContent,/could not identify/i);
});
