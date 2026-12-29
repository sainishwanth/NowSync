import test from 'node:test';
import assert from 'node:assert/strict';
import {origin,ids} from './instance.mjs';

const elements={}, copied=[], created=[];
globalThis.document={body:{},getElementById:id=>elements[id]??={focus(){},classList:{toggle(){}},replaceChildren(){},append(){},setAttribute(){}}};
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{copied.push(text)}}});
const tab={id:1,url:origin+'/incident.do?sysparm_query=number=INC0000001'};
const incident={servicenow:true,unsaved:false,record:{table:'incident',id:ids.record}};
let look=incident;
globalThis.chrome={
  tabs:{query:async()=>[tab],create:async o=>{created.push(o)}},
  scripting:{executeScript:async({world,args})=>[{documentId:'d1',result:world?args.length>1?look:{kind:'form'}:tab.url}]},
  // The service worker never answers: the commands must not need it.
  runtime:{id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',sendMessage:()=>new Promise(()=>{})}
};
const settled=async()=>{ for (let i=0;i<20;i++) await new Promise(setImmediate); };
await import('../dist/popup.js');
await settled();
// Refresh waits for the worker, which stays silent here.
async function show(next) { look=next;void elements.refresh.onclick();await settled(); }

test('a saved record offers its commands without the service, and does nothing before a click',()=>{
  assert.equal(elements.commands?.hidden,false);
  assert.equal(elements.table.textContent,'incident');
  assert.deepEqual([copied,created],[[],[]]);
});
test('copies the sys_id, a link and an encoded query, and says so',async()=>{
  const wanted=[['copy-id',ids.record],['copy-link',origin+'/incident.do?sys_id='+ids.record],['copy-query','sys_id='+ids.record]];
  for (const [button,text] of wanted) {
    await elements[button].onclick();
    assert.equal(copied.at(-1),text);
    assert.match(elements.done.textContent,/copied/i);
  }
  assert.equal(copied.length,3);assert.equal(created.length,0);
});
test('opens the list of the table in a new tab',async()=>{
  await elements['open-list'].onclick();
  assert.deepEqual(created,[{url:origin+'/incident_list.do'}]);
});
test('a page that moved on since the popup opened gets no command',async()=>{
  const before=[copied.length,created.length];
  look={...incident,record:{table:'incident',id:ids.other}};
  for (const button of ['copy-id','copy-link','copy-query','open-list']) {
    elements.done.textContent='';
    await elements[button].onclick();
    assert.match(elements.done.textContent,/changed/i);
  }
  assert.deepEqual([copied.length,created.length],before);
  look=incident;
});
test('a clipboard that refuses is reported',async()=>{
  const write=navigator.clipboard.writeText;
  navigator.clipboard.writeText=async()=>{throw Error('secret')};
  await elements['copy-id'].onclick();
  navigator.clipboard.writeText=write;
  assert.match(elements.done.textContent,/could not/i);assert.doesNotMatch(elements.done.textContent,/secret/);
});
for (const [name,next] of [
  ['a list or a new form',{servicenow:true,unsaved:false}],
  ['a website that is not ServiceNow',{...incident,servicenow:false}],
  ['a table name that is none',{...incident,record:{table:'x.do?a=',id:ids.record}}],
  ['a record ID that is none',{...incident,record:{table:'incident',id:'-1'}}],
]) test('no commands: '+name,async()=>{
  await show(incident);assert.equal(elements.commands.hidden,false);
  await show(next);assert.equal(elements.commands.hidden,true);
});
