import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setFlagsFromString} from 'node:v8';
import {runInNewContext} from 'node:vm';
import {Chrome} from './chrome.mjs';
import {ids,origin} from './instance.mjs';

const script=readFileSync(new URL('../dist/command-palette.js',import.meta.url),'utf8');
const tick=()=>new Promise(setImmediate);

class Element {
  children=[];
  listeners=new Map();
  attributes={};
  className='';
  value='';
  hidden=false;
  id='';
  style={};
  nodeType=1;
  isConnected=true;
  constructor(tag){ this.tagName=String(tag).toUpperCase(); }
  setAttribute(name,value){ this.attributes[name]=String(value); if (name==='id') this.id=String(value); }
  getAttribute(name){ return this.attributes[name]; }
  removeAttribute(name){ delete this.attributes[name]; }
  get textContent(){ return this.children.map(child=>typeof child==='string'?child:child.textContent).join(''); }
  set textContent(text){ this.children=[String(text)]; }
  append(...items){
    for (const item of items) {
      this.children.push(item);
      if (typeof item!=='string') item.parent=this;
    }
  }
  replaceChildren(...items){ this.children=[]; this.append(...items); }
  attachShadow(){ return this.shadow=new Element('shadow'); }
  remove(){
    this.isConnected=false;
    if (this.parent) this.parent.children=this.parent.children.filter(child=>child!==this);
  }
  contains(node){ return this===node || this.children.some(child=>typeof child!=='string' && child.contains(node)); }
  addEventListener(name,fn){
    if (!this.listeners.has(name)) this.listeners.set(name,new Set());
    this.listeners.get(name).add(fn);
  }
  removeEventListener(name,fn){ this.listeners.get(name)?.delete(fn); }
  focus(){
    const before=this.ownerDocument?.activeElement;
    if (!this.ownerDocument || before===this) return;
    this.ownerDocument.activeElement=this;
    before.fire?.('blur');
  }
  scrollIntoView(){}
  fire(name,props={}){
    const event={type:name,isTrusted:true,target:this,button:0,key:'',ctrlKey:false,metaKey:false,altKey:false,shiftKey:false,defaultPrevented:false,stopped:false,...props};
    event.preventDefault=()=>{ event.defaultPrevented=true; };
    event.stopPropagation=event.stopImmediatePropagation=()=>{ event.stopped=true; };
    event.composedPath=()=>[event.target];
    for (const fn of [...(this.listeners.get(name)??[])]) fn(event);
    return event;
  }
  all(role){
    return this.children.flatMap(child=>typeof child==='string'?[]:[...(child.getAttribute('role')===role?[child]:[]),...child.all(role)]);
  }
}

async function page({top=true}={}) {
  const chrome=new Chrome();
  const document=new Element('document');
  const body=document.body=new Element('body');
  const location=new URL(origin+'/incident.do?sys_id='+ids.record);
  const requests=[], answers=[];
  const clipboard=[];
  const intervals=new Set();
  const timeouts=new Set();
  let rows=[
    {group:'This record',title:'Copy sys_id',copy:ids.record},
    {group:'This record',title:'Copy link',copy:origin+'/incident.do?sys_id='+ids.record},
    {group:'Go to',title:'System log',open:{kind:'goto',key:'syslog'}},
    {group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'},
  ];
  let found={matches:[],notice:'None that your account can see.'}, form;
  const frames=[]; // the classic frame of the shell
  document.location=location;
  document.readyState='complete';
  document.hasFocus=()=>true;
  document.getElementById=()=>null;
  document.querySelectorAll=selector=>selector.startsWith('iframe')?frames:[];
  const window=new Element('window');
  window.document=document;
  window.location=location;
  window.top=top?window:{};
  window.parent=window.top;
  document.activeElement=body;
  const own=element=>{ element.ownerDocument=document; return element; };
  document.createElement=tag=>own(new Element(tag));
  own(body);
  own(window);
  const prior=own(new Element('input'));
  prior.focus();
  function inject(){
    runInNewContext(script,{
      chrome:{runtime:chrome.runtime,storage:chrome.storage},
      queueMicrotask,window,document,location,Element,HTMLElement:Element,Node:Element,
      navigator:{platform:'Linux',clipboard:{writeText:async text=>{ clipboard.push(text); }}},
      setInterval(fn){ intervals.add(fn); return fn; },
      clearInterval(fn){ intervals.delete(fn); },
      setTimeout(fn){ const timer={fn}; timeouts.add(timer); return timer; },
      clearTimeout(timer){ timeouts.delete(timer); },
    });
    chrome.runtime.sendMessage=async message=>{
      requests.push(message);
      return message.do==='palette-find' ? found : {rows,form};
    };
  }
  inject();
  await tick();
  const host=()=>body.children.find(child=>child.getAttribute('data-nowsync-palette'));
  const shadow=()=>host()?.shadow;
  const input=()=>shadow()?.all('combobox')[0];
  const status=()=>shadow()?.all('status')[0];
  const options=()=>shadow()?.all('option')??[];
  // The palette hears keys on the window, before the page. The closed root shows only its host there.
  const key=(name,more={})=>window.fire('keydown',{key:name,target:host(),...more});
  async function open(){
    chrome.runtime.onMessage.emit({do:'toggle-palette'},{},answer=>answers.push(answer));
    await tick();
  }
  // The shell with a form or a list in its frame. name is what the worker calls the form.
  function show(id,name){
    const url=new URL(origin+(id?'/incident.do?sys_id='+id:'/syslog_list.do'));
    frames[0]={contentDocument:{location:url,readyState:'complete',getElementById:()=>id?{value:id}:null}};
    form=name;
  }
  const advance=()=>{ for (const fn of intervals) fn(); };
  return {show,advance,frames,chrome,document,body,location,requests,clipboard,intervals,timeouts,window,prior,host,shadow,input,status,options,open,inject,key,answers,
    setRows(next){ rows=next; },setFound(next){ found=next; }};
}

test('a frame that is not the top document does nothing',async()=>{
  const {host,chrome,answers}=await page({top:false});
  chrome.runtime.onMessage.emit({do:'toggle-palette'},{},answer=>answers.push(answer));
  await tick();
  assert.equal(host(),undefined);
  assert.deepEqual(answers,[]);
});

test('opening focuses the box, Escape restores focus, and the shortcut closes it',async()=>{
  const {open,host,shadow,input,prior,requests,document,chrome,key,answers}=await page();
  assert.equal(host(),undefined);
  await open();
  assert.deepEqual(answers.map(answer=>answer.palette),[true],'the worker learns that a palette heard it');
  assert.equal(requests.at(-1).do,'palette-query');
  assert.equal(document.activeElement,input());
  assert.equal(shadow().all('dialog')[0].getAttribute('aria-label'),'Command palette');
  assert.equal(input().getAttribute('aria-activedescendant'),optionsId(shadow()));
  assert.match(shadow().textContent,/Enter/);
  assert.match(shadow().textContent,/Esc/);
  const escape=key('Escape');
  assert.equal(escape.stopped,true);
  assert.equal(escape.defaultPrevented,true);
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
  await open();
  chrome.runtime.onMessage.emit({do:'toggle-palette'},{},answer=>answers.push(answer));
  await tick();
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
});

function optionsId(shadow){
  return shadow.all('option')[0]?.id;
}

test('untrusted keys and clicks do nothing, and a copy does not show the value',async()=>{
  const {open,input,options,status,clipboard,shadow,requests,key}=await page();
  await open();
  const before=requests.length;
  key('Enter',{isTrusted:false});
  options()[0].fire('click',{isTrusted:false});
  assert.equal(clipboard.length,0);
  assert.equal(requests.length,before);
  const trusted=key('Enter');
  assert.equal(trusted.stopped,true);
  await tick();
  assert.deepEqual(clipboard,[ids.record]);
  assert.equal(status().textContent,'Copied');
  assert.equal(shadow().textContent.includes(ids.record),false);
});

test('arrows move the active row and Ctrl+Enter asks for a background tab',async()=>{
  const {open,input,requests,shadow,key}=await page();
  await open();
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(input().getAttribute('aria-activedescendant'),shadow().all('option')[2].id);
  key('Enter',{ctrlKey:true});
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(requests.at(-1).kind,'goto');
  assert.equal(requests.at(-1).key,'syslog');
  assert.equal(requests.at(-1).background,true);
  assert.equal(requests.at(-1).url,undefined);
});

test('search sends nothing until the row is chosen, and Escape or Backspace returns',async()=>{
  const {open,input,requests,status,shadow,setFound,key}=await page();
  await open();
  input().value='Greeting';
  input().fire('input');
  await tick();
  assert.ok(requests.every(message=>message.do==='palette-query'));
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  setFound({matches:[{name:'Hello <b>\u202e',scope:'global',kind:'Script Include',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  key('Enter');
  await tick();
  assert.equal(requests.at(-1).do,'palette-find');
  assert.equal(requests.at(-1).text,'Greeting');
  assert.equal(requests.filter(message=>message.do==='palette-find').length,1);
  assert.match(shadow().textContent,/Hello <b><U\+202E>/);
  assert.match(status().textContent,/1 script/);
  assert.equal(shadow().textContent.includes(ids.record),false);
  input().value='';
  key('Backspace');
  await tick();
  assert.equal(shadow().all('option').some(option=>option.textContent.includes('System log')),true);
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  key('Enter');
  await tick();
  const escape=key('Escape');
  assert.equal(escape.stopped,true);
  assert.equal(shadow().all('dialog').length,1,'Escape from results goes back');
  assert.equal(status().textContent.includes('1 script'),false);
});

test('a click outside closes and restores focus; a click on a row runs it',async()=>{
  const {open,document,body,host,shadow,input,options,prior,requests,clipboard}=await page();
  await open();
  document.fire('pointerdown',{target:host(),isTrusted:false});
  assert.ok(host());
  options()[2].fire('click');
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(clipboard.length,0);
  assert.equal(host(),undefined,'an opened page closes the palette');
  await open();
  document.fire('pointerdown',{target:body});
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
  await open();
  const back=shadow().children.at(-1), press=(down,up,more)=>{ back.fire('mousedown',{target:down,...more}); back.fire('click',{target:up,...more}); };
  press(input(),back);
  assert.ok(host(),'a selection that ends outside the box');
  press(back,back,{isTrusted:false});
  assert.ok(host());
  press(back,back);
  assert.equal(host(),undefined);
});

test('a late reply, navigation, disconnect, a lost origin and an extension reload all remove or ignore it',async()=>{
  const {open,chrome,host,location,window,intervals,requests,input,inject,key}=await page();
  let release;
  chrome.runtime.sendMessage=async message=>{
    requests.push(message);
    if (message.do==='palette-find') return new Promise(resolve=>{ release=resolve; });
    return {rows:[{group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'}]};
  };
  await open();
  key('Enter');
  await tick();
  key('Escape');
  assert.equal(host(),undefined);
  release({matches:[{name:'Late',kind:'Script Include',scope:'global',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  await tick();
  assert.equal(host(),undefined);

  await open();
  window.fire('pagehide');
  assert.equal(host(),undefined);
  await open();
  location.href=origin+'/other.do';
  for (const fn of intervals) fn();
  assert.equal(host(),undefined);
  location.href=origin+'/incident.do?sys_id='+ids.record;
  await open();
  chrome.storage.onChanged.emit({origins:{newValue:[origin]}},'local');
  assert.ok(host());
  chrome.storage.onChanged.emit({origins:{newValue:[]}},'local');
  assert.equal(host(),undefined);
  inject();
  await open();
  chrome.runtime.onMessage.emit({do:'palette-disconnect'});
  assert.equal(host(),undefined);
  inject();
  await open();
  chrome.runtime.id=undefined;
  for (const fn of intervals) fn();
  assert.equal(host(),undefined);
});

test('results can be opened from the keyboard and focus stays on the combobox',async()=>{
  const {open,input,requests,shadow,setRows,setFound,document,key}=await page();
  setRows([{group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'}]);
  await open();
  setFound({matches:[{name:'Greeting',kind:'Script Include',scope:'global',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  key('Enter');
  await tick();
  assert.match(shadow().textContent,/Script Include/);
  const tab=key('Tab');
  assert.equal(tab.defaultPrevented,true);
  assert.equal(document.activeElement,input());
  key('Enter');
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(requests.at(-1).kind,'record');
  assert.equal(requests.at(-1).background,false);
});

test('Enter runs the first row for the text on screen, also when its rows are still on the way',async()=>{
  const {open,input,requests,clipboard,chrome,key}=await page();
  await open();
  const answers=[];
  chrome.runtime.sendMessage=message=>{ requests.push(message); return new Promise(resolve=>answers.push(resolve)); };
  key('ArrowDown');
  input().value='system log';
  input().fire('input');
  key('Enter',{ctrlKey:true});
  await tick();
  assert.equal(clipboard.length,0,'not a row of the old list');
  answers[0]({rows:[{group:'Go to',title:'System log',open:{kind:'goto',key:'syslog'}}]});
  await tick();
  assert.deepEqual({...requests.at(-1)},{do:'palette-open',kind:'goto',key:'syslog',background:true});
});

test('the page hears no key of the palette, and Enter that ends a composition runs nothing',async()=>{
  const {open,window,document,clipboard,host,key}=await page();
  await open();
  for (const type of ['keydown','keypress','keyup']) {
    assert.equal(window.fire(type,{key:'x',target:host()}).stopped,true,type);
    assert.equal(window.fire(type,{key:'x',target:document.body}).stopped,false,'a key elsewhere on the page');
  }
  key('Enter',{isComposing:true});
  await tick();
  assert.equal(clipboard.length,0);
  assert.equal(window.fire('keydown',{key:'Escape',target:document.body}).stopped,true,'Escape closes it from anywhere');
  assert.equal(host(),undefined);
});

test('focus returns into the form inside the shell',async()=>{
  const {open,document,prior,host,key}=await page();
  const frame=document.createElement('iframe'), shell={shadowRoot:{activeElement:frame}};
  for (const [inner,expected] of [[prior,prior],[new Element('body'),frame],[undefined,frame]]) {
    frame.contentDocument=inner && {activeElement:inner}; // none for another origin
    document.activeElement=shell;
    await open();
    key('Escape');
    assert.equal(host(),undefined);
    assert.equal(document.activeElement,expected);
  }
});

test('typing in the results goes back to the commands for that text',async()=>{
  const {open,input,options,requests,setRows,setFound,key}=await page();
  setRows([{group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'}]);
  setFound({matches:[{kind:'Script Include',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  await open();
  key('Enter');
  await tick();
  assert.match(options()[0].textContent,/Name not shown to you Script Include · Scope not shown to you/);
  input().value='Greet';
  input().fire('input');
  await tick();
  assert.equal(requests.at(-1).text,'Greet');
  assert.match(options()[0].textContent,/Search scripts/);
});

test('a row of a page that has moved on is not run',async()=>{
  const {open,location,clipboard,host,key}=await page();
  await open();
  location.href=origin+'/other.do';
  key('Enter');
  await tick();
  assert.equal(clipboard.length,0);
  assert.equal(host(),undefined);
});

test('an action without an answer says so',async()=>{
  const {open,status,chrome,setRows,key}=await page();
  for (const row of [{title:'System log',open:{kind:'goto',key:'syslog'}},{title:'Search',find:'Greeting'},{title:'Open in editor',run:'editor'}]) {
    setRows([row]);
    await open();
    const send=chrome.runtime.sendMessage;
    chrome.runtime.sendMessage=async()=>{ throw Error('Extension context invalidated'); };
    key('Enter');
    await tick();
    assert.match(status().textContent,/Reload the page and try again/,row.title);
    chrome.runtime.sendMessage=send;
    key('Escape');
  }
});

test('Show fields hands the focus to the panel, or stays open with the reason',async()=>{
  const {open,status,chrome,document,prior,input,host,setRows,key}=await page();
  setRows([{group:'This record',title:'Show fields',run:'fields'}]);
  await open();
  const send=chrome.runtime.sendMessage;
  let reply={status:'Could not identify a classic form in this tab.'}, before;
  chrome.runtime.sendMessage=async()=>{ before=[document.activeElement,document.nowsyncFocus]; return reply; };
  key('Enter');
  assert.equal(before[0],input(),'keys do not reach the form while the panel is asked');
  assert.equal(before[1],prior,'the panel can note where the focus was');
  await tick();
  assert.match(status().textContent,/Could not identify/);
  assert.equal(document.activeElement,input());
  assert.equal(document.nowsyncFocus,undefined);
  document.body.focus();
  await tick();
  assert.equal(document.activeElement,input(),'the box holds the focus again');
  reply={};
  key('Enter');
  const panel=document.createElement('input');
  panel.focus();
  await tick();
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,panel,'closing leaves the focus in the panel');
  chrome.runtime.sendMessage=send;
});

test('rows of a form that is gone are not run, and the palette leaves with the form',async()=>{
  for (const id of [ids.other,undefined,ids.record]) { // another record, a list, the same record loaded again
    const {open,show,advance,clipboard,host,key}=await page();
    show(ids.record,'form 1');
    await open();
    show(id);
    key('Enter');
    await tick();
    assert.deepEqual(clipboard,[],String(id));
    assert.equal(host(),undefined);
    show(ids.record,'form 1');
    await open();
    advance();
    assert.ok(host(),'nothing has changed');
    show(id);
    advance();
    assert.equal(host(),undefined,String(id));
  }
});

test('an answer that comes after the form has moved is dropped, also for a search',async()=>{
  const {open,show,chrome,host,key}=await page();
  show(ids.record,'form 1');
  await open();
  const answer=Promise.withResolvers();
  chrome.runtime.sendMessage=()=>answer.promise;
  key('End');
  key('Enter');
  show();
  answer.resolve({matches:[],notice:'None.'});
  await tick();
  assert.equal(host(),undefined);
});

test('an action names the form that its row was made for',async()=>{
  for (const run of ['fields','editor']) {
    const {open,show,setRows,requests,key}=await page();
    show(ids.record,'form 1');
    setRows([{group:'This record',title:'Run',run}]);
    await open();
    key('Enter');
    await tick();
    assert.deepEqual({...requests.at(-1)},{do:'palette-'+run,form:'form 1'});
  }
});

test('a page that takes the focus loses it to the box, and does not hear that',async()=>{
  const {open,document,window,prior,input,host,timeouts}=await page();
  await open();
  prior.focus();
  await tick();
  assert.equal(document.activeElement,input());
  for (let i=0;i<3;i++) { prior.focus(); await tick(); }
  assert.equal(document.activeElement,input(),'also several times before a timer can run');
  // Some fields take the focus back whenever they lose it. That must not become an endless loop.
  let taken=0;
  prior.addEventListener('blur',()=>{ if (++taken<1000) prior.focus(); });
  prior.focus();
  for (let i=0;i<3;i++) {
    const timers=[...timeouts];
    timeouts.clear();
    for (const {fn} of timers) fn();
    await tick();
  }
  assert.ok(taken>0 && taken<500,'a limited number of times for each timer: '+taken);
  prior.listeners.clear();
  for (const {fn} of [...timeouts]) fn();
  await tick();
  assert.equal(document.activeElement,input());
  for (const type of ['focus','focusin']) {
    assert.equal(window.fire(type,{target:host()}).stopped,true,type);
    assert.equal(window.fire(type,{target:prior}).stopped,false,type);
  }
  timeouts.clear();
  document.hasFocus=()=>false;
  prior.focus();
  await tick();
  assert.equal(document.activeElement,prior,'another window has the keyboard');
  for (const {fn} of [...timeouts]) fn();
  document.hasFocus=()=>true;
  window.fire('focus');
  await tick();
  assert.equal(document.activeElement,input());
});

test('the rows of the old text do not run, and keys wait for the new ones',async()=>{
  const {open,input,options,requests,clipboard,chrome,key}=await page();
  await open();
  const answers=[];
  chrome.runtime.sendMessage=message=>{ requests.push(message); return new Promise(resolve=>answers.push(resolve)); };
  input().value='log';
  input().fire('input');
  options()[0].fire('click');
  key('ArrowDown');
  key('Enter');
  await tick();
  assert.deepEqual(clipboard,[]);
  assert.equal(answers.length,1);
  answers[0]({rows:[{group:'Go to',title:'A log',open:{kind:'goto',key:'a'}},{group:'Go to',title:'B log',open:{kind:'goto',key:'b'}}]});
  await tick();
  assert.equal(requests.at(-1).key,'b');
});

test('one press is one action, and a second press does not repeat a running one',async()=>{
  const {open,requests,clipboard,chrome,options,key}=await page();
  await open();
  key('Enter',{repeat:true});
  await tick();
  assert.deepEqual(clipboard,[]);
  chrome.runtime.sendMessage=message=>{ requests.push(message); return new Promise(()=>{}); };
  key('End');
  key('Enter');
  key('Enter',{repeat:true});
  key('Enter');
  options().at(-1).fire('click');
  assert.equal(requests.filter(message=>message.do==='palette-find').length,1);
});

test('the timer of an earlier copy does not close a palette that was opened again',async()=>{
  const {open,key,host,timeouts,document,prior}=await page();
  await open();
  for (let i=0;i<2;i++) { key('Enter'); await tick(); }
  key('Escape');
  await open();
  for (const {fn} of [...timeouts]) fn();
  assert.ok(host());
  timeouts.clear();
  key('Enter');
  await tick();
  for (const {fn} of [...timeouts]) fn();
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
});

test('an answer that the worker gave up on ends the wait with a message',async()=>{
  const {open,chrome,status,host,setRows,key}=await page();
  for (const row of [{title:'Search',find:'Greeting'},{title:'System log',open:{kind:'goto',key:'syslog'}},{title:'Open in editor',run:'editor'},{title:'Show fields',run:'fields'}]) {
    setRows([row]);
    await open();
    const send=chrome.runtime.sendMessage;
    chrome.runtime.sendMessage=async()=>({dropped:true});
    key('Enter');
    await tick();
    assert.ok(host(),row.title);
    assert.match(status().textContent,/try again/,row.title);
    chrome.runtime.sendMessage=send;
    key('Escape');
  }
});

test('only the last of two searches counts, also after closing and opening again',async()=>{
  for (const reopen of [false,true]) {
    const {open,chrome,input,options,status,requests,key}=await page();
    const searches=[];
    chrome.runtime.sendMessage=message=>{
      requests.push(message);
      return message.do==='palette-find' ? new Promise(resolve=>searches.push(resolve))
        : Promise.resolve({rows:[{group:'Search',title:'Search',find:message.text}]});
    };
    const search=async text=>{ input().value=text; input().fire('input'); await tick(); key('Enter'); await tick(); };
    const result=name=>({matches:[{name,kind:'Script Include',scope:'global',open:{kind:'record',table:'sys_script_include',id:name}}],notice:name});
    await open();
    await search('old');
    if (reopen) { key('Escape'); await open(); }
    await search('new');
    searches[1](result('new'));
    await tick();
    searches[0](result('old'));
    await tick();
    assert.match(options()[0].textContent,/^new /);
    assert.equal(status().textContent,'new');
    key('Enter');
    await tick();
    assert.equal(requests.at(-1).id,'new');
  }
});

test('Backspace that empties the box keeps the results; the next one goes back',async()=>{
  const {open,input,options,setRows,setFound,requests,key}=await page();
  setRows([{group:'Search',title:'Search',find:'Greeting'}]);
  setFound({matches:[{name:'Greeting',kind:'Script Include',scope:'global',open:{}}],notice:'1 script.'});
  await open();
  key('Enter');
  await tick();
  input().value='G';
  const before=requests.length;
  assert.equal(key('Backspace').defaultPrevented,false,'the browser deletes the letter');
  assert.equal(requests.length,before);
  input().value='';
  assert.equal(key('Backspace').defaultPrevented,true);
  await tick();
  assert.equal(options()[0].textContent,'Search');
});

test('a very long name is cut before it is drawn, and its kind and scope stay readable',async()=>{
  const {open,setRows,setFound,options,status,key}=await page();
  setRows([{group:'Search',title:'Search',find:'Greeting'}]);
  setFound({matches:[{name:'Greeting '+'\u202e'.repeat(70000),kind:'Script Include',scope:'s'.repeat(70000),open:{}}],notice:'1 script.'});
  await open();
  key('Enter');
  await tick();
  assert.equal(status().textContent,'1 script.');
  assert.match(options()[0].textContent,/^Greeting (<U\+202E>)+… Script Include · s+…$/);
  assert.ok(options()[0].textContent.length<2500);
});

test('a closed palette is let go',async()=>{
  setFlagsFromString('--expose-gc');
  const gc=runInNewContext('gc');
  const p=await page();
  const gone=await (async()=>{
    p.show(ids.record,'form 1');
    await p.open();
    const all=[p.input(),p.status(),p.options()[0],p.frames[0].contentDocument].map(node=>new WeakRef(node));
    p.key('Escape');
    p.frames.length=0;
    return all;
  })();
  for (let i=0;i<5;i++) { await new Promise(resolve=>setTimeout(resolve,5)); gc(); }
  assert.deepEqual(gone.map(ref=>ref.deref()===undefined),[true,true,true,true]);
});

test('a form that gets ready later adds its commands once, and never runs or replaces something',async()=>{
  const {open,show,advance,frames,options,requests,setRows,setFound,clipboard,key}=await page();
  const go=[{group:'Go to',title:'Tables',open:{kind:'goto',key:'tables'}},{group:'Go to',title:'System log',open:{kind:'goto',key:'syslog'}}];
  const load=async rows=>{ setRows(rows); show(ids.record); frames[0].contentDocument.readyState='loading'; await open(); };
  const setForm=name=>{ const [frame]=frames; show(ids.record,name); frames[0]=frame; }; // still the same document
  const ready=()=>{ frames[0].contentDocument.readyState='complete'; setRows([{group:'This record',title:'Copy sys_id',copy:ids.record},...go]); setForm('form 1'); };
  const asked=()=>requests.filter(message=>message.do==='palette-query').length;
  await load(go);
  const before=asked();
  advance();
  assert.equal(asked(),before,'it still loads');
  ready();
  advance();
  await tick();
  assert.equal(options()[0].textContent,'Copy sys_id');
  advance();
  advance();
  await tick();
  assert.equal(asked(),before+1);
  assert.deepEqual(clipboard,[]);
  key('Escape');

  // An Enter during the refresh runs the row that was on screen.
  await load(go);
  ready();
  advance();
  key('Enter');
  await tick();
  assert.deepEqual(clipboard,[]);
  assert.equal(requests.at(-1).key,'tables');

  // The highlighted row stays the same one.
  await load(go);
  key('ArrowDown');
  ready();
  advance();
  await tick();
  key('Enter');
  await tick();
  assert.equal(requests.at(-1).key,'syslog');

  setFound({matches:[{name:'Greeting',kind:'Script Include',scope:'global',open:{}}],notice:'1 script.'});
  await load([{group:'Search',title:'Search',find:'Greeting'}]);
  key('Enter');
  await tick();
  ready();
  advance();
  await tick();
  assert.match(options()[0].textContent,/^Greeting /);
});
