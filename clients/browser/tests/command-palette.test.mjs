import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
  focus(){ if (this.ownerDocument) this.ownerDocument.activeElement=this; }
  scrollIntoView(){}
  fire(name,props={}){
    const event={isTrusted:true,target:this,button:0,key:'',ctrlKey:false,metaKey:false,altKey:false,shiftKey:false,defaultPrevented:false,stopped:false,...props};
    event.preventDefault=()=>{ event.defaultPrevented=true; };
    event.stopPropagation=()=>{ event.stopped=true; };
    event.composedPath=()=>[this];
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
  const requests=[];
  const clipboard=[];
  const intervals=new Set();
  const timeouts=new Set();
  let rows=[
    {group:'This record',title:'Copy sys_id',copy:ids.record},
    {group:'This record',title:'Copy link',copy:origin+'/incident.do?sys_id='+ids.record},
    {group:'Go to',title:'System log',open:{kind:'goto',key:'syslog'}},
    {group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'},
  ];
  let found={matches:[],notice:''};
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
      window,document,location,Element,HTMLElement:Element,Node:Element,
      navigator:{platform:'Linux',clipboard:{writeText:async text=>{ clipboard.push(text); }}},
      setInterval(fn){ intervals.add(fn); return fn; },
      clearInterval(fn){ intervals.delete(fn); },
      setTimeout(fn){ const timer={fn}; timeouts.add(timer); return timer; },
      clearTimeout(timer){ timeouts.delete(timer); },
    });
    chrome.runtime.sendMessage=async message=>{
      requests.push(message);
      return message.do==='palette-find' ? found : {rows};
    };
  }
  inject();
  await tick();
  const host=()=>body.children.find(child=>child.getAttribute('data-nowsync-palette'));
  const shadow=()=>host()?.shadow;
  const input=()=>shadow()?.all('combobox')[0];
  const status=()=>shadow()?.all('status')[0];
  const options=()=>shadow()?.all('option')??[];
  async function open(){
    chrome.runtime.onMessage.emit({do:'toggle-palette'});
    await tick();
  }
  return {chrome,document,body,location,requests,clipboard,intervals,timeouts,window,prior,host,shadow,input,status,options,open,inject,
    setRows(next){ rows=next; },setFound(next){ found=next; }};
}

test('a frame that is not the top document does nothing',async()=>{
  const {host,chrome}=await page({top:false});
  chrome.runtime.onMessage.emit({do:'toggle-palette'});
  await tick();
  assert.equal(host(),undefined);
});

test('opening focuses the box, Escape restores focus, and the shortcut closes it',async()=>{
  const {open,host,shadow,input,prior,requests,document,chrome}=await page();
  assert.equal(host(),undefined);
  await open();
  assert.equal(requests.at(-1).do,'palette-query');
  assert.equal(document.activeElement,input());
  assert.equal(shadow().all('dialog')[0].getAttribute('aria-label'),'Command palette');
  assert.equal(input().getAttribute('aria-activedescendant'),optionsId(shadow()));
  assert.match(shadow().textContent,/Enter/);
  assert.match(shadow().textContent,/Esc/);
  const escape=input().fire('keydown',{key:'Escape'});
  assert.equal(escape.stopped,true);
  assert.equal(escape.defaultPrevented,true);
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
  await open();
  chrome.runtime.onMessage.emit({do:'toggle-palette'});
  await tick();
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
});

function optionsId(shadow){
  return shadow.all('option')[0]?.id;
}

test('untrusted keys and clicks do nothing, and a copy does not show the value',async()=>{
  const {open,input,options,status,clipboard,shadow,requests}=await page();
  await open();
  const before=requests.length;
  input().fire('keydown',{key:'Enter',isTrusted:false});
  options()[0].fire('click',{isTrusted:false});
  assert.equal(clipboard.length,0);
  assert.equal(requests.length,before);
  const trusted=input().fire('keydown',{key:'Enter'});
  assert.equal(trusted.stopped,true);
  await tick();
  assert.deepEqual(clipboard,[ids.record]);
  assert.equal(status().textContent,'Copied');
  assert.equal(shadow().textContent.includes(ids.record),false);
});

test('arrows move the active row and Ctrl+Enter asks for a background tab',async()=>{
  const {open,input,requests,shadow}=await page();
  await open();
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'ArrowDown'});
  assert.equal(input().getAttribute('aria-activedescendant'),shadow().all('option')[2].id);
  input().fire('keydown',{key:'Enter',ctrlKey:true});
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(requests.at(-1).kind,'goto');
  assert.equal(requests.at(-1).key,'syslog');
  assert.equal(requests.at(-1).background,true);
  assert.equal(requests.at(-1).url,undefined);
});

test('search sends nothing until the row is chosen, and Escape or Backspace returns',async()=>{
  const {open,input,requests,status,shadow,setFound}=await page();
  await open();
  input().value='Greeting';
  input().fire('input');
  await tick();
  assert.ok(requests.every(message=>message.do==='palette-query'));
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'ArrowDown'});
  const previous=requests.length;
  // The chosen search is the first palette-find. A later reply must not be required for this check.
  const seen=requests.length;
  void seen;
  setFound({matches:[{name:'Hello <b>\u202e',scope:'global',kind:'Script Include',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  input().fire('keydown',{key:'Enter'});
  await tick();
  assert.equal(requests.at(-1).do,'palette-find');
  assert.equal(requests.at(-1).text,'Greeting');
  assert.equal(requests.filter(message=>message.do==='palette-find').length,1);
  assert.equal(previous<requests.length,true);
  assert.match(shadow().textContent,/Hello <b><U\+202E>/);
  assert.match(status().textContent,/1 script/);
  assert.equal(shadow().textContent.includes(ids.record),false);
  input().value='';
  input().fire('keydown',{key:'Backspace'});
  await tick();
  assert.equal(shadow().all('option').some(option=>option.textContent.includes('System log')),true);
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'ArrowDown'});
  input().fire('keydown',{key:'Enter'});
  await tick();
  const escape=input().fire('keydown',{key:'Escape'});
  assert.equal(escape.stopped,true);
  assert.equal(shadow().all('dialog').length,1,'Escape from results goes back');
  assert.equal(status().textContent.includes('1 script'),false);
});

test('a click outside closes and restores focus; a click on a row runs it',async()=>{
  const {open,document,body,host,options,prior,requests,clipboard}=await page();
  await open();
  document.fire('pointerdown',{target:host(),isTrusted:false});
  assert.ok(host());
  options()[2].fire('click');
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(clipboard.length,0);
  document.fire('pointerdown',{target:body});
  assert.equal(host(),undefined);
  assert.equal(document.activeElement,prior);
});

test('a late reply, navigation, disconnect, a lost origin and an extension reload all remove or ignore it',async()=>{
  const {open,chrome,host,location,window,intervals,requests,input,inject}=await page();
  let release;
  chrome.runtime.sendMessage=async message=>{
    requests.push(message);
    if (message.do==='palette-find') return new Promise(resolve=>{ release=resolve; });
    return {rows:[{group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'}]};
  };
  await open();
  input().fire('keydown',{key:'Enter'});
  await tick();
  input().fire('keydown',{key:'Escape'});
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
  const {open,input,requests,shadow,setRows,setFound,document}=await page();
  setRows([{group:'Search',title:'Search scripts for "Greeting"',find:'Greeting'}]);
  await open();
  setFound({matches:[{name:'Greeting',kind:'Script Include',scope:'global',open:{kind:'record',table:'sys_script_include',id:ids.record}}],notice:'1 script.'});
  input().fire('keydown',{key:'Enter'});
  await tick();
  assert.match(shadow().textContent,/Script Include/);
  const tab=input().fire('keydown',{key:'Tab'});
  assert.equal(tab.defaultPrevented,true);
  assert.equal(document.activeElement,input());
  input().fire('keydown',{key:'Enter'});
  await tick();
  assert.equal(requests.at(-1).do,'palette-open');
  assert.equal(requests.at(-1).kind,'record');
  assert.equal(requests.at(-1).background,false);
});
