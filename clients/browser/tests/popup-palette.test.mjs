import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';

test('the popup gives way to the palette, and says why when it cannot open',async()=>{
  const elements=dom(), browser=new Chrome(new Instance()), messages=[];
  const tab=browser.tab('/incident_list.do',{active:true});
  const state={origin,connected:false,look:{unsaved:false}};
  let reply={problem:'tab_unavailable'}, closed=0;
  globalThis.chrome={tabs:browser.tabs,scripting:browser.scripting,storage:browser.storage,permissions:browser.permissions,
    runtime:{id:browser.runtime.id,sendMessage:async message=>{
      messages.push(message);
      return message.do==='state' ? state : message.do==='command-palette' ? reply : {};
    }}};
  await import('../dist/popup.js');
  await new Promise(setImmediate);
  assert.equal(elements['palette-btn'].hidden,true);
  state.connected=true;
  await elements.refresh.onclick();
  assert.equal(elements['palette-btn'].hidden,false);
  const press=()=>{
    // While the popup is open, it gets the keys and not the palette.
    globalThis.window={close(){ closed++; }};
    return elements['palette-btn'].onclick();
  };
  await press();
  assert.deepEqual(messages.at(-1),{do:'command-palette',origin,tabId:tab.id});
  assert.match(elements.feedback.textContent,/Reload the page and try again/);
  assert.equal(closed,0);
  reply={problem:'not_connected'};
  await press();
  assert.equal(elements.feedback.textContent,'Connect this instance first.');
  reply={};
  await press();
  assert.equal(closed,1);
});
