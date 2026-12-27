// Shared by the switcher tests: the real worker and the real popup, with a fake Chrome, DOM and instance.
import {setTimeout as wait} from 'node:timers/promises';
import {start} from '../dist/background.js';
import {Instance,origin,ids} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {Service} from './service.mjs';

export const globalSet={sys_id:ids.other,name:'Zulu',application:'global','application.name':'Global','application.scope':'global',state:'in progress',is_default:'false'};
export const target={id:ids.other,name:'Zulu',scopeId:'global',scopeName:'Global'};
export const saved=row=>({sys_id:row.sys_id,name:row.name,scope:row['application.name']});
export const many=row=>Array.from({length:201},(_,i)=>({...row,sys_id:i.toString(16).padStart(32,'0'),name:'Alpha '+i}));
export const ask=m=>new Promise(resolve=>chrome.runtime.onMessage.emit({origin,...m},{id:chrome.runtime.id},resolve));
export async function setup() {
  const instance=new Instance();
  const rows=instance.tables.sys_update_set;
  rows.push({...globalSet});
  globalThis.chrome=new Chrome(instance);
  const tab=chrome.tab('/sys_script_include.do?sys_id='+ids.record,{active:true});
  chrome.granted.add(origin+'/*');
  const service=new Service(chrome);
  start();
  await ask({do:'connect'});
  chrome.runtime.sendMessage=ask;
  return {instance,rows,tab,service};
}
export async function popup() {
  const el=dom();
  await import('../dist/popup.js?flow='+Math.random());
  await wait(10);
  return el;
}
export const button=(el,text)=>el['set-actions'].all('button').find(b=>b.textContent===text);
export const list=el=>el['set-list'].all('li').map(li=>li.all('b')[0].textContent);
export const reload=async el=>{await el['set-reload-list'].onclick();await wait(5)};
export const type=(el,text,ms=320)=>{el['set-filter'].value=text;el['set-filter'].oninput();return wait(ms)};
export const puts=instance=>instance.calls.filter(c=>c.startsWith('PUT '));
