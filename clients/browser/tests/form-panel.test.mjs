import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Chrome} from './chrome.mjs';
import {ids,origin} from './instance.mjs';

const script=readFileSync(new URL('../dist/form-fields.js',import.meta.url),'utf8');
const tick=()=>new Promise(setImmediate);
class Element {
  children=[];
  listeners=new Map();
  attributes={};
  value='';
  constructor(tag){this.tagName=tag.toUpperCase()}
  setAttribute(k,v){this.attributes[k]=v}
  getAttribute(k){return this.attributes[k]}
  get textContent(){return this.children.map(c=>typeof c==='string'?c:c.textContent).join('')}
  set textContent(text){this.children=[text]}
  append(...items){this.children.push(...items);for(const i of items) if(typeof i!=='string') i.parent=this}
  remove(){this.parent.children=this.parent.children.filter(c=>c!==this)}
  replaceChildren(...items){this.children=[];this.append(...items)}
  attachShadow(){return this.shadow=new Element('shadow')}
  querySelector(){return null}
  closest(selector){return selector.split(',').includes(this.tagName.toLowerCase())?this:null}
  matches(selector){return !!this.closest(selector)}
  contains(node){return this===node}
  addEventListener(name,fn){if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(fn)}
  removeEventListener(name,fn){this.listeners.get(name)?.delete(fn)}
  fire(name,props={}){for(const fn of this.listeners.get(name)??[])fn({isTrusted:true,target:this,composedPath:()=>[this],stopPropagation(){},...props})}
  all(tag){return this.children.flatMap(c=>typeof c==='string'?[]:[...(c.tagName===tag?[c]:[]),...c.all(tag)])}
  click(text,props){this.all('BUTTON').find(b=>b.textContent===text).fire('click',props)}
}

async function panel(columns={name:{}},id=ids.record) {
  const chrome=new Chrome(), document=new Element('document'), body=document.body=new Element('body');
  chrome.granted.add(origin+'/*');
  chrome.tab('/incident.do');
  chrome.storage.local.data.origins=[origin];
  const location=new URL(origin+'/incident.do?sys_id='+id), labels=[], controls={sys_uniqueValue:{value:id}};
  const requests=[],clipboard=[],timers=new Set();
  const fields=Object.entries(columns).map(([name,{type='string',form='saved',control, ...field}])=>{
    const label=new Element('div');label.id='label.incident.'+name;label.setAttribute('type',type);
    labels.push(label);
    controls['incident.'+name]=Object.assign(new Element('input'),{value:form},control);
    return {name,value:'saved',...field};
  });
  document.createElement=tag=>new Element(tag);
  document.querySelectorAll=selector=>selector.includes('sys_uniqueValue')?[controls.sys_uniqueValue]:labels;
  document.getElementById=id=>controls[id]??null;
  const reply={record:{id,table:'incident'},fields};
  let window;
  function inject(){
    if (!window || window.runtime!==chrome.runtime) {
      window=new Element('window');window.top=window.parent=window;window.document=document;window.location=location;
      window.runtime=chrome.runtime;
    }
    chrome.runtime.sendMessage=async m=>{requests.push(m);return reply};
    runInNewContext(script,{chrome:{runtime:chrome.runtime,storage:chrome.storage},window,document,location,Element,HTMLElement:Element,Node:Element,
      URL,URLSearchParams,navigator:{clipboard:{writeText:async text=>clipboard.push(text)}},
      setInterval:fn=>{timers.add(fn);return fn},clearInterval:fn=>timers.delete(fn)});
  }
  inject();await tick();
  const dbl=async(target=body,path=[target])=>{document.fire('dblclick',{target,composedPath:()=>path});await tick()};
  const root=()=>body.children[0]?.shadow;
  return {chrome,root,labels,controls,requests,clipboard,dbl,reply,inject,body,timers,advance:()=>[...timers].forEach(fn=>fn())};
}

test('skip inputs, including open shadow inputs, and honour the switch',async()=>{
  const {root,chrome,dbl,body,requests}=await panel();
  const input=new Element('input');
  await dbl(input);assert.equal(root(),undefined);
  await dbl(body,[input,body]);assert.equal(root(),undefined);
  await chrome.storage.local.set({doubleClickFields:false});await dbl();assert.equal(root(),undefined);
  assert.equal(requests.length,0);
  await chrome.storage.local.set({doubleClickFields:true});await dbl();assert.ok(root());
});
test('clipboard gets exact names, stored value and query, never synthetic clicks',async()=>{
  const {dbl,labels,root,clipboard}=await panel({name:{display:'Shown'}});await dbl();
  const badge=labels[0].children[0].shadow;
  badge.click('name',{isTrusted:false});assert.deepEqual(clipboard,[]);
  badge.click('name');badge.click('name',{shiftKey:true});
  root().click('Copy value');root().click('Copy query');
  assert.deepEqual(clipboard,['name','incident.name','saved','name=saved']);
  assert.equal(root().all('BUTTON').find(b=>b.textContent==='Copy query').getAttribute('aria-label'),'Copy query name');
});
test('only literal values get query buttons',async()=>{
  const unsafe=['javascript:gs.getUserID()',' JavaScript:x','NULL','ANYTHING','emptystring','ISEMPTY','ISNOTEMPTY','NOTNULL','a\tb','a\0','a^b','a\nb','a\x7f'];
  const {dbl,root}=await panel(Object.fromEntries(unsafe.map((value,i)=>['x'+i,{value}])));await dbl();
  for(const row of root().all('LI')) {assert.match(row.textContent,/Copy value/);assert.doesNotMatch(row.textContent,/Copy query/)}
});
test('password types are sent by name only; hidden and odd rows have no value actions',async()=>{
  const {dbl,requests,root}=await panel({pin:{type:'password',hidden:true,form:'private'},key:{type:'password2',hidden:true},code:{control:{type:'password'}},odd:{unavailable:true}});
  await dbl();assert.deepEqual([...requests[0].passwords],['pin','key','code']);
  assert.doesNotMatch(JSON.stringify(requests),/private/);
  assert.doesNotMatch(root().textContent,/private|savedCopy|Copy value|Copy query/);
  assert.match(root().textContent,/hidden/);assert.match(root().textContent,/unavailable/i);
});
test('Changed reads controls again and excludes formatted, unjudgeable and unchanged text',async()=>{
  const columns={line:{form:'a\nb\nc',value:'a\r\nb\rc'},date:{type:'date_time',form:'local',display:'local'},
    grouped:{form:'1,000',display:'1,000'},readonly:{form:'formatted',control:{readOnly:true}},
    month:{form:'1',value:'',control:{tagName:'SELECT',options:[{value:'1'}]}},
    choice:{form:'2',value:'1',control:{tagName:'SELECT',options:[{value:'1'},{value:'2'}]}},name:{}};
  for(const type of ['currency','price','glide_duration','journal','journal_input','journal_list'])columns[type]={type,form:'other'};
  const {root,dbl,controls}=await panel(columns);await dbl();
  assert.doesNotMatch(root().textContent,/cannot compare/i);
  controls['incident.name'].value='edited';root().click('Changed');
  assert.deepEqual(root().all('LI').map(r=>r.all('SPAN')[0].textContent),['choice','name']);
  assert.match(root().textContent,/Form \(unsaved\): edited/);
  for(const name of ['month','currency','price','glide_duration','journal','readonly']) {
    assert.ok(root().all('DIV').some(d=>d.textContent===`${name}: cannot compare`));
  }
  controls['incident.name'].value='saved';root().click('Changed');assert.equal(root().all('LI').length,1);
});
test('new URL does not even message the worker',async()=>{
  const {dbl,root,requests}=await panel(undefined,'-1');await dbl();assert.match(root().textContent,/nothing is stored/);assert.deepEqual(requests,[]);
});
test('a changed unique id clears the panel without navigation',async()=>{
  const {dbl,root,advance,controls}=await panel();await dbl();assert.ok(root());controls.sys_uniqueValue.value=ids.other;advance();assert.equal(root(),undefined);
});
test('a late reply cannot populate a closed panel or another record',async()=>{
  const {dbl,root,chrome,reply,controls}=await panel();let release;
  chrome.runtime.sendMessage=()=>new Promise(resolve=>release=resolve);
  await dbl();const old=root();await dbl();release(reply);await tick();assert.equal(old.all('LI').length,0);
  await dbl();const stale=root();const late=release;await dbl();await dbl();
  late(reply);await tick();assert.equal(stale.all('LI').length,0);
  const current=root();controls.sys_uniqueValue.value=ids.other;release(reply);await tick();assert.equal(current.all('LI').length,0);
});
test('permission loss removes badges and listener even when the tab cannot be found',async()=>{
  const {dbl,root,labels,chrome}=await panel();await dbl();assert.ok(root());
  await chrome.permissions.remove({origins:[origin+'/*']});assert.deepEqual(await chrome.tabs.query({url:origin+'/*'}),[]);
  await chrome.storage.local.set({origins:[]});assert.equal(root(),undefined);assert.equal(labels[0].children.length,0);
  await dbl();assert.equal(root(),undefined);
});
test('reconnecting restores double-click in the same window without reloading',async()=>{
  const {chrome,dbl,root,inject}=await panel();
  await dbl();assert.ok(root());
  chrome.runtime.onMessage.emit({do:'fields-disconnect'});
  assert.equal(root(),undefined);
  inject();await tick();await dbl();assert.ok(root());
});
test('closing stops the record watch and disconnect stops the context watch',async()=>{
  const {chrome,dbl,timers}=await panel();
  const initial=[...timers];
  await dbl();assert.equal(timers.size,initial.length+1);
  await dbl();assert.deepEqual([...timers],initial);
  chrome.runtime.onMessage.emit({do:'fields-disconnect'});
  assert.equal(timers.size,0);
});
test('a reply naming another record or table closes the panel',async()=>{
  for(const change of [{id:ids.other},{table:'problem'}]) {
    const {reply,dbl,root}=await panel();
    Object.assign(reply.record,change);
    await dbl();assert.equal(root(),undefined);
  }
});
test('Changed reads the checked state, not the constant input value',async()=>{
  const {dbl,root,controls}=await panel({active:{type:'boolean',value:'true',form:'true',control:{type:'checkbox',checked:true}}});
  await dbl();root().click('Changed');assert.equal(root().all('LI').length,0);
  controls['incident.active'].checked=false;
  root().click('Changed');assert.match(root().textContent,/Form \(unsaved\): false/);
});
test('after reload the old context retires and one replacement works',async()=>{
  const {dbl,root,labels,chrome,advance,inject,body}=await panel();await dbl();assert.ok(root());
  chrome.reloadExtension();advance();assert.equal(root(),undefined);assert.equal(labels[0].children.length,0);
  inject();await tick();await dbl();assert.equal(body.children.length,1);assert.equal(labels[0].children.length,1);
});
