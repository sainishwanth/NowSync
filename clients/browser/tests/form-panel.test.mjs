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
  style={};
  constructor(tag){this.tagName=tag.toUpperCase()}
  setAttribute(k,v){this.attributes[k]=v}
  getAttribute(k){return this.attributes[k]}
  get textContent(){return this.children.map(c=>typeof c==='string'?c:c.textContent).join('')}
  set textContent(text){this.children=[text]}
  append(...items){this.children.push(...items);for(const i of items) if(typeof i!=='string') i.parent=this}
  remove(){this.parent.children=this.parent.children.filter(c=>c!==this)}
  replaceChildren(...items){this.children=[];this.append(...items)}
  replaceWith(node){this.parent.children=this.parent.children.map(c=>c===this?node:c);node.parent=this.parent}
  attachShadow(){return this.shadow=new Element('shadow')}
  nodeType=1;
  className='';
  get classList(){return {contains:name=>this.className.split(' ').includes(name)}}
  get childNodes(){return this.children.map(c=>typeof c==='string'?{nodeType:3,data:c}:c)}
  // Only a tag or one class.
  querySelector(selector){
    for(const c of this.children) if(typeof c!=='string') {
      const found=(selector[0]==='.'?c.classList.contains(selector.slice(1)):c.tagName===selector.toUpperCase())?c:c.querySelector(selector);
      if(found) return found;
    }
    return null;
  }
  closest(selector){return selector.split(',').includes(this.tagName.toLowerCase())?this:null}
  matches(selector){return !!this.closest(selector)}
  contains(node){return this===node}
  addEventListener(name,fn){if(!this.listeners.has(name))this.listeners.set(name,new Set());this.listeners.get(name).add(fn)}
  removeEventListener(name,fn){this.listeners.get(name)?.delete(fn)}
  fire(name,props={}){for(const fn of this.listeners.get(name)??[])fn({isTrusted:true,target:this,composedPath:()=>[this],stopPropagation(){},...props})}
  setPointerCapture(id){this.captured=id}
  hasPointerCapture(id){return this.captured===id}
  focus(){}
  scrollIntoView(){}
  // Only what the user can see: hidden rows and buttons are left out.
  all(tag){return this.children.flatMap(c=>typeof c==='string' || c.hidden?[]:[...(c.tagName===tag?[c]:[]),...c.all(tag)])}
  click(text,props){this.all('BUTTON').find(b=>b.textContent===text).fire('click',props)}
}

async function panel(columns={name:{}},id=ids.record) {
  const chrome=new Chrome(), document=new Element('document'), body=document.body=new Element('body');
  chrome.granted.add(origin+'/*');
  chrome.tab('/incident.do');
  chrome.storage.local.data.origins=[origin];
  const location=new URL(origin+'/incident.do?sys_id='+id), labels=[], controls={sys_uniqueValue:{value:id}};
  const requests=[],clipboard=[],timers=new Set();
  const addLabel=(name,type='string',text='')=>{
    const label=new Element('div');label.id='label.incident.'+name;label.setAttribute('type',type);if(text)label.append(text);
    labels.push(label);
    return label;
  };
  const fields=Object.entries(columns).map(([name,{type='string',form='saved',control, ...field}])=>{
    addLabel(name,type);
    controls['incident.'+name]=Object.assign(new Element('input'),{value:form},control);
    return {name,value:'saved',...field};
  });
  document.createElement=tag=>new Element(tag);
  document.querySelectorAll=selector=>selector.includes('sys_uniqueValue')?[controls.sys_uniqueValue]
    :selector.includes('password')?Object.keys(controls).filter(id=>controls[id].type==='password').map(id=>({id})):labels;
  document.getElementById=id=>controls[id]??null;
  const reply={record:{id,table:'incident'},fields};
  let window;
  function inject(){
    if (!window || window.runtime!==chrome.runtime) {
      window=new Element('window');window.innerWidth=1000;window.top=window.parent=window;window.document=document;window.location=location;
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
  return {chrome,root,labels,addLabel,window,controls,requests,clipboard,dbl,reply,inject,body,timers,advance:()=>[...timers].forEach(fn=>fn())};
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

// What a screen reader calls a button, and the texts it announces.
const nameOf=b=>b.getAttribute('aria-label') ?? b.textContent;
const buttons=root=>root.all('BUTTON').map(nameOf);
const announced=root=>root.all('DIV').filter(d=>d.getAttribute('role')==='status').map(d=>d.textContent);
const type=(root,text)=>{const input=root.all('INPUT')[0];input.value=text;input.fire('input')};
const columnsShown=root=>root.all('LI').map(r=>r.all('SPAN')[0].textContent);

test('Refresh marks late labels once and sends the names of late password fields',async()=>{
  const {dbl,root,labels,addLabel,requests,reply}=await panel({name:{}});await dbl();
  addLabel('late','string','Late label');addLabel('pin','password');
  reply.fields=[...reply.fields,{name:'late',value:'new'},{name:'pin',value:'private'}];
  for(let i=0;i<2;i++){root().click('Refresh');await tick()}
  for(const label of labels) assert.equal(label.children.filter(c=>c.shadow).length,1,label.id);
  assert.match(root().textContent,/Late label/);
  assert.deepEqual([...requests.at(-1).passwords],['pin']);
  assert.doesNotMatch(root().textContent,/private/);
  await dbl();
  assert.ok(labels.every(label=>!label.children.some(c=>c.shadow)),'all marks go with the panel');
});
for(const url of ['-1',ids.record]) test('a new record shows names only, and its values once it is saved: '+url,async()=>{
  const {dbl,root,reply,addLabel}=await panel({name:{},'caller.email':{}},url);
  if(url!=='-1') reply.unsaved=true;
  await dbl();
  assert.deepEqual(columnsShown(root()),['name','caller.email']);
  assert.doesNotMatch(root().textContent,/\(empty\)|stored value|\bsaved record/i);
  assert.deepEqual(buttons(root()),['Refresh','Close fields panel','Copy column name','Copy column caller.email']);
  type(root(),'mail');assert.deepEqual(columnsShown(root()),['caller.email']);type(root(),'');
  addLabel('late');root().click('Refresh');await tick();
  assert.deepEqual(columnsShown(root()),['name','caller.email','late']);
  if(url==='-1') return;
  delete reply.unsaved;root().click('Refresh');await tick();
  assert.ok(buttons(root()).includes('Empty'));assert.ok(buttons(root()).includes('Copy value of name'));
});
test('the left edge resizes the panel by keyboard within the window',async()=>{
  const {dbl,root,window}=await panel();await dbl();
  const edge=()=>root().all('DIV').find(d=>d.getAttribute('role')==='separator');
  const width=()=>[root().all('ASIDE')[0].style.width,edge().getAttribute('aria-valuenow')];
  const key=(key,more)=>edge().fire('keydown',{key,preventDefault(){},...more});
  assert.equal(edge().getAttribute('tabindex'),'0');assert.equal(edge().getAttribute('aria-orientation'),'vertical');
  assert.deepEqual(width(),['380px','380']);
  key('ArrowLeft',{isTrusted:false});assert.deepEqual(width(),['380px','380']);
  key('ArrowLeft');assert.deepEqual(width(),['400px','400']);
  key('ArrowRight');key('ArrowRight');assert.deepEqual(width(),['360px','360']);
  key('Home');key('ArrowRight');assert.deepEqual(width(),['280px','280']);
  key('End');key('ArrowLeft');assert.deepEqual(width(),['900px','900']);
  assert.deepEqual(['aria-valuemin','aria-valuemax'].map(a=>edge().getAttribute(a)),['280','900']);
  window.innerWidth=500;window.fire('resize');assert.deepEqual(width(),['450px','450']);
  window.innerWidth=200;window.fire('resize');assert.deepEqual(width(),['180px','180']);
  window.innerWidth=1000;window.fire('resize');assert.deepEqual(width(),['900px','900'],'a small window is not a choice');
  await dbl();window.fire('resize');await dbl();assert.deepEqual(width(),['900px','900'],'kept while the page is open');
});
test('dragging the left edge resizes the panel; a click or the page does not',async()=>{
  const {dbl,root,chrome}=await panel();await dbl();
  const edge=root().all('DIV').find(d=>d.getAttribute('role')==='separator'), aside=root().all('ASIDE')[0];
  const fire=(name,clientX,more)=>edge.fire(name,{pointerId:1,button:0,clientX,preventDefault(){},...more});
  fire('pointermove',500);assert.equal(aside.style.width,'380px');
  fire('pointerdown',622,{button:2});fire('pointermove',500);assert.equal(aside.style.width,'380px');
  fire('pointerdown',622,{isTrusted:false});fire('pointermove',500);assert.equal(aside.style.width,'380px');
  fire('pointerdown',622);
  fire('pointermove',500,{isTrusted:false});assert.equal(aside.style.width,'380px');
  fire('pointermove',500);assert.equal(aside.style.width,'502px');
  assert.deepEqual(chrome.storage.local.data,{origins:[origin]},'no stored setting');
});
test('Refresh ignores a second click while a read is still running',async()=>{
  const {dbl,root,chrome,requests,reply}=await panel();await dbl();
  assert.equal(requests.length,1);
  let release;
  chrome.runtime.sendMessage=async m=>{requests.push(m);return new Promise(r=>release=r)};
  root().click('Refresh');
  root().click('Refresh');
  assert.equal(requests.length,2);
  release(reply);await tick();
  root().click('Refresh');
  assert.equal(requests.length,3);
  release(reply);await tick();
});
test('filtering hides rows and never builds them again',async()=>{
  const {dbl,root}=await panel({one:{value:'Apple'},two:{value:''}});await dbl();
  const before=root().all('LI');
  type(root(),'APPLE');assert.deepEqual(root().all('LI'),[before[0]]);
  type(root(),'');root().click('Empty');assert.deepEqual(root().all('LI'),[before[1]]);
  root().click('All');assert.ok(root().all('LI').every((row,i)=>row===before[i]));
});
test('long texts are shortened; Show all, Copy and the filter use all of them',async()=>{
  const long='line\r\n'.repeat(20000)+'needle', display='😀'.repeat(300)+'shown end';
  const {dbl,root,clipboard}=await panel({script:{value:long,form:long+' edited'},name:{display}});await dbl();
  const row=name=>root().all('LI').find(r=>r.all('SPAN')[0].textContent===name);
  assert.ok(root().all('UL')[0].textContent.length<3000,'only short texts are drawn');
  assert.doesNotMatch(root().textContent,/needle|shown end|U\+/);
  root().click('Copy value');assert.equal(clipboard.at(-1),long);
  for(const [text,column] of [['needle','script'],['edited','script'],['shown END','name']]) {
    type(root(),text);assert.deepEqual(columnsShown(root()),[column]);
  }
  type(root(),'');
  const button=row('script').all('BUTTON').find(b=>/^Show all/.test(b.textContent));
  assert.equal(nameOf(button),'Show all of script');
  button.fire('click',{isTrusted:false});assert.doesNotMatch(row('script').textContent,/needle/);
  button.fire('click');
  assert.match(row('script').textContent,/needle/);assert.match(row('script').textContent,/needle edited/);
  assert.equal(nameOf(button),'Show less of script');assert.equal(button.getAttribute('aria-expanded'),'true');
  button.fire('click');assert.doesNotMatch(row('script').textContent,/needle/);
  row('name').all('BUTTON').find(b=>/^Show all/.test(b.textContent)).fire('click');assert.match(row('name').textContent,/shown end/);
});
test('a long edit of a short value can be shown too',async()=>{
  const {dbl,root,controls}=await panel({name:{}});await dbl();
  assert.ok(!buttons(root()).some(b=>/^Show all/.test(b)));
  controls['incident.name'].value='x'.repeat(5000)+'end';root().click('Changed');
  assert.doesNotMatch(root().textContent,/xend/);
  root().all('BUTTON').find(b=>/^Show all/.test(b.textContent)).fire('click');assert.match(root().textContent,/xend/);
  controls['incident.name'].value='saved';root().click('All');
  assert.ok(!buttons(root()).some(b=>/^Show/.test(b)));assert.doesNotMatch(root().textContent,/unsaved/);
});
test('every button and link of a row names its column, but not its value',async()=>{
  const {dbl,root}=await panel(Object.fromEntries(['one','two'].map(name=>[name,{value:ids.user+'\n'.repeat(9)}])));
  await dbl();
  const names=buttons(root());
  assert.equal(new Set(names).size,names.length);
  for(const li of root().all('LI')) for(const b of li.all('BUTTON')) assert.ok(nameOf(b).endsWith(li.all('SPAN')[0].textContent));
  assert.ok(!names.some(name=>name.includes(ids.user)));
  const refs=await panel({one:{value:ids.user,refTable:'sys_user'},two:{value:ids.user,refTable:'sys_user'}});await refs.dbl();
  assert.deepEqual(refs.root().all('A').map(nameOf),['Open sys_user of one','Open sys_user of two']);
});
test('loading, count and errors are polite messages; a failed refresh leaves no old rows',async()=>{
  const {dbl,root,chrome,reply}=await panel();let release;
  const answer=()=>new Promise(resolve=>release=resolve);
  chrome.runtime.sendMessage=answer;
  await dbl();assert.ok(announced(root()).includes('Reading saved record…'));
  release(reply);await tick();
  assert.ok(announced(root()).includes('1 of 1 fields'));
  assert.ok(announced(root()).some(text=>text.startsWith('Saved record')));
  type(root(),'nothing');assert.ok(announced(root()).includes('0 of 1 fields'));type(root(),'');
  for(const fail of [async()=>({problem:'field_unavailable'}),async()=>{throw Error('secret')}]) {
    chrome.runtime.sendMessage=fail;root().click('Refresh');await tick();
    assert.equal(root().all('LI').length,0);assert.ok(announced(root()).some(text=>/not found|Could not read/.test(text)));
    assert.doesNotMatch(root().textContent,/secret|0 of 0/);
    chrome.runtime.sendMessage=async()=>reply;root().click('Refresh');await tick();assert.equal(root().all('LI').length,1);
  }
});

// Everything in the panel that a user or a screen reader could get.
const everything=node=>[...Object.values(node.attributes),...node.children.flatMap(c=>typeof c==='string'?[c]:everything(c))].join('\n');

test('password fields are hidden by the type of the control too, and also if they appear during the read',async()=>{
  const {dbl,root,chrome,reply,addLabel,controls,requests,clipboard}=await panel({name:{}});
  controls['incident.bare']={type:'password',value:'typed',tagName:'INPUT'};
  controls['sys_readonly.incident.shut']={type:'password',value:'typed',tagName:'INPUT'};
  reply.fields.push(...['bare','shut','late','lateinput'].map(name=>({name,value:'secret-'+name,display:'secret shown'})));
  const gate=Promise.withResolvers();
  chrome.runtime.sendMessage=async m=>{requests.push(m);await gate.promise;return reply};
  await dbl();
  assert.deepEqual([...requests[0].passwords],['bare','shut']);
  addLabel('late','password2');
  controls['incident.late']={type:'text',value:'typed',tagName:'INPUT'};
  controls['incident.lateinput']={type:'password',value:'typed',tagName:'INPUT'};
  gate.resolve();await tick();
  for (const mode of ['All','Changed']) {
    root().click(mode);
    assert.doesNotMatch(everything(root()),/secret|typed/,mode);
  }
  assert.equal(root().all('LI').length,0,'none of them is compared');
  root().click('All');
  assert.deepEqual(columnsShown(root()),['name','bare','shut','late','lateinput']);
  assert.ok(root().all('LI').slice(1).every(row=>/hidden/.test(row.textContent) && row.all('BUTTON').length===1));
  type(root(),'secret');assert.equal(root().all('LI').length,0);
  assert.deepEqual(clipboard,[]);
});
test('Copy query copies the whole value, not the shortened one',async()=>{
  const value='x'.repeat(500)+'end';
  const {dbl,root,clipboard}=await panel({name:{value}});await dbl();
  assert.doesNotMatch(root().textContent,/xend/);
  root().click('Copy query');assert.deepEqual(clipboard,['name='+value]);
});
test('a record that turns out to be new loses the Changed filter and the old sys_id',async()=>{
  const {dbl,root,reply}=await panel({name:{}});await dbl();
  assert.match(root().textContent,new RegExp(ids.record));
  root().click('Changed');assert.equal(root().all('LI').length,0);
  reply.unsaved=true;root().click('Refresh');await tick();
  assert.deepEqual(columnsShown(root()),['name']);
  assert.doesNotMatch(root().textContent,new RegExp(ids.record));
  assert.ok(!buttons(root()).includes('Copy sys_id'));
});
test('a closed panel is let go, and Disconnect removes the resize listener',async()=>{
  const {dbl,root,window,chrome}=await panel();await dbl();
  const closed=root().all('ASIDE')[0];
  await dbl();
  window.innerWidth=400;window.fire('resize');
  assert.equal(closed.style.width,'380px');
  chrome.runtime.onMessage.emit({do:'fields-disconnect'});
  assert.equal(window.listeners.get('resize').size,0);
});

test('a label shows and filters by its own text, without the parts for screen readers',async()=>{
  const make=(tag,className,...children)=>{const node=new Element(tag);node.className=className;node.append(...children);return node};
  const {dbl,root,labels}=await panel({priority:{},state:{},hint:{}});
  labels[0].append(make('label','',make('span','read_only label_description','Read only'),
    make('a','',make('span','label-text','Priority'),make('span','sr-only','Opens in new tab'))));
  labels[1].append(make('label','',make('span','sr-only','Mandatory'),' State ',make('b','','of it')));
  labels[2].append(make('label','sr-only','Hint'));
  await dbl();
  assert.deepEqual(root().all('SPAN').filter(s=>s.className==='lbl').map(s=>s.textContent),['Priority','State of it','Hint']);
  const input=root().all('INPUT')[0];
  for(const [text,count] of [['Opens in',0],['priority',1],['mandatory',0]]) {
    input.value=text;input.fire('input');
    assert.equal(root().all('LI').length,count,text);
  }
});
test('Show fields in the palette never closes the panel, and puts the focus in its filter',async()=>{
  const {chrome,dbl,root,body}=await panel();
  await dbl();
  const before=root();
  for (let i=0;i<2;i++) {
    chrome.runtime.onMessage.emit({do:'toggle-fields',via:'palette'},{},()=>{});
    await tick();
    assert.ok(root());
  }
  assert.notEqual(root(),before,'read again');
  assert.equal(body.children.length,1);
});
test('Show fields answers whether it worked, and keeps where the palette found the focus',async()=>{
  const {chrome,root,labels,window}=await panel();
  const ask=via=>{let answer;chrome.runtime.onMessage.emit({do:'toggle-fields',via},{},reply=>{answer=reply});return answer?.fields};
  const before=new Element('input');let focused=0;
  before.isConnected=true;before.focus=()=>{focused++};
  window.document.nowsyncFocus=before;
  assert.equal(ask('palette'),true);
  await tick();
  window.document.fire('keydown',{key:'Escape'});
  assert.equal(root(),undefined);
  assert.equal(focused,1);
  assert.equal(ask('keyboard'),true,'opened by its shortcut over an open palette');
  await tick();
  window.document.fire('keydown',{key:'Escape'});
  assert.equal(focused,2);
  delete window.document.nowsyncFocus;
  assert.equal(ask('keyboard'),true,'opened');
  assert.equal(ask('keyboard'),true,'closed, as asked');
  labels.length=0;
  assert.equal(ask('palette'),false,'no form here');
  assert.equal(ask('popup'),false);
});
test('the panel can give the focus back to its own control',async()=>{
  const {dbl,root,body}=await panel();await dbl();
  const button=root().all('BUTTON')[0], input=root().all('INPUT')[0], focused=[];
  for(const node of [button,input]) node.focus=()=>focused.push(node.tagName);
  button.isConnected=true;
  root().fire('focusin',{target:button});
  body.children[0].focus();
  button.isConnected=false; // for example after Refresh
  body.children[0].focus();
  assert.deepEqual(focused,['BUTTON','INPUT']);
});

test('a form that still loads is read once it is complete, with its password fields',async()=>{
  const {dbl,root,labels,addLabel,window,requests,reply}=await panel({name:{}});
  const {document}=window;
  document.readyState='loading';
  await dbl();
  assert.ok(announced(root()).includes('Waiting for the form…'));
  root().click('Refresh');await tick();
  assert.deepEqual(requests,[]);
  addLabel('note');addLabel('pin','password2');
  reply.fields.push({name:'note',value:'later'},{name:'pin',value:'private'});
  document.readyState='interactive';document.fire('DOMContentLoaded');await tick();
  assert.equal(requests.length,1);
  assert.deepEqual([...requests[0].passwords],['pin']);
  assert.ok(labels.every(label=>label.children.some(c=>c.shadow)),'every label is marked');
  assert.doesNotMatch(root().textContent,/private/);
  assert.deepEqual(columnsShown(root()),['name','note','pin']);
});
test('a panel that was closed while the form loaded reads nothing',async()=>{
  const {dbl,root,window,requests}=await panel();
  window.document.readyState='loading';
  await dbl();await dbl();
  window.document.fire('DOMContentLoaded');await tick();
  assert.equal(root(),undefined);
  assert.deepEqual(requests,[]);
});
test('a password field that the form adds after the read hides its value again',async()=>{
  const {dbl,root,reply,addLabel,controls,advance}=await panel({name:{}});
  reply.fields.push({name:'pin',value:'private'},{name:'code',value:'private'});
  await dbl();
  const [first]=root().all('LI');
  addLabel('pin','password2');
  controls['incident.code']={type:'password',value:'typed',tagName:'INPUT'};
  advance();
  assert.doesNotMatch(everything(root()),/private|typed/);
  type(root(),'private');assert.deepEqual(columnsShown(root()),[]);
  type(root(),'');assert.deepEqual(columnsShown(root()),['name','pin','code']);
  assert.equal(root().all('LI')[0],first,'other rows stay');
});
