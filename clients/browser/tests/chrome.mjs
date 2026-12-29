// The parts of the chrome API that the extension uses, in memory.
import {origin as home,token} from './instance.mjs';
export const event=()=>{
  const listeners=new Set();
  return {addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f),emit:(...a)=>[...listeners].map(f=>f(...a))};
};
const area=(onChange)=>{
  const data={};
  return {data,get:async key=>structuredClone(key==null?data:Array.isArray(key)?Object.fromEntries(key.filter(k=>k in data).map(k=>[k,data[k]])):key in data?{[key]:data[key]}:{}),
    set:async values=>{
      const changes={};
      for (const [k,v] of Object.entries(values)) { changes[k]={oldValue:structuredClone(data[k]),newValue:structuredClone(v)}; data[k]=structuredClone(v); }
      onChange?.(changes);
    },
    remove:async key=>{ delete data[key]; }};
};
export class Chrome {
  open=[]; // tabs
  granted=new Set();
  ports=[];
  badge='';
  title='';
  serial=0;
  scripts=new Map(); // registered content scripts by id
  injected=[]; // {tabId, files, allFrames, world}
  sent=[]; // {tabId, message}
  reloaded=[]; // tabId
  constructor(instance) {
    this.instance=instance;
    const onChanged=event();
    this.runtime={id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',lastError:undefined,onMessage:event(),onStartup:event(),onInstalled:event(),
      connectNative:name=>this.connect(name)};
    this.storage={local:area(c=>onChanged.emit(c,'local')),session:area(c=>onChanged.emit(c,'session')),onChanged};
    this.alarms={list:new Map(),onAlarm:event(),create:async(name,info)=>void this.alarms.list.set(name,info),clear:async name=>this.alarms.list.delete(name)};
    // A user can change or remove a shortcut. A removed one is an empty text.
    this.shortcuts={'open-in-editor':'Alt+Shift+O','show-fields':'Alt+Shift+F','command-palette':'Alt+Shift+K'};
    this.commands={onCommand:event(),getAll:async()=>Object.entries(this.shortcuts).map(([name,shortcut])=>({name,shortcut,description:''}))};
    this.action={setBadgeText:async({text})=>{this.badge=text},setTitle:async({title})=>{this.title=title}};
    this.permissions={onAdded:event(),onRemoved:event(),
      contains:async({origins})=>origins.every(o=>this.granted.has(o)),
      remove:async({origins})=>{origins.forEach(o=>this.granted.delete(o));this.permissions.onRemoved.emit({origins});return true}};
    this.tabs={onUpdated:event(),
      query:async q=>this.open.filter(t=>q.url?this.granted.has(q.url) && t.url.startsWith(q.url.slice(0,-1)):!q.active || t.active).map(({page,...t})=>t),
      // Each script answers only its own message, and only in a page where it runs.
      sendMessage:async(tabId,message,options)=>{
        this.sent.push({tabId,message,...options});
        const tab=this.open.find(t=>t.id===tabId);
        return ['toggle-palette','open-palette'].includes(message.do) && tab?.palette ? tab.keepsFocus ? {problem:'focus_taken'} : {palette:true} : message.do==='toggle-fields' && tab?.fields ? {fields:!tab.noPanel} : undefined;
      },
      reload:async tabId=>{ this.reloaded.push(tabId); }};
    this.scripting={
      executeScript:i=>this.execute(i),
      registerContentScripts:async list=>{ for (const s of list) this.scripts.set(s.id,structuredClone(s)); },
      updateContentScripts:async list=>{ for (const s of list) this.scripts.set(s.id,structuredClone({...this.scripts.get(s.id),...s})); },
      unregisterContentScripts:async filter=>{
        if (!filter?.ids) this.scripts.clear();
        else for (const id of filter.ids) this.scripts.delete(id);
      },
      getRegisteredContentScripts:async filter=>{
        const all=[...this.scripts.values()];
        return structuredClone(filter?.ids ? all.filter(s=>filter.ids.includes(s.id)) : all);
      }
    };
  }
  tab(url,more={}) {
    const id=++this.serial;
    const tab={id,frameId:0,children:[],url:new URL(url,home).href,active:false,status:'complete',discarded:false,lastAccessed:id,document:'d'+id,g_ck:token,...more};
    tab.loadedUrl=tab.url;
    this.open.push(tab);
    return tab;
  }
  frame(tab,url,more={}) {
    const frameId=++this.serial;
    const frame={frameId,document:'d'+frameId,url:new URL(url,home).href,...more};
    frame.loadedUrl=frame.url;
    tab.children.push(frame);
    return frame;
  }
  sender(tab,frame=tab) {
    return {id:this.runtime.id,tab:{id:tab.id,url:tab.url},url:frame.loadedUrl,documentId:frame.document,frameId:frame.frameId};
  }
  reloadExtension() {
    const old=this.runtime;
    this.runtime={...old,onMessage:event()};
    old.id=undefined;
    old.sendMessage=()=>{throw Error('Extension context invalidated')};
  }
  async execute({target,func,files,injectImmediately,args=[],world='ISOLATED'}) {
    const tab=this.open.find(t=>t.id===target.tabId);
    if (!tab) throw Error('No tab');
    if (files) {
      this.injected.push({tabId:target.tabId,files:[...files],allFrames:Boolean(target.allFrames),world});
      if (tab.hung) return new Promise(()=>{});
      if (tab.injectionFailed) throw Error('Tab closed');
      if (tab.loading && !injectImmediately) return new Promise(()=>{});
      if (files.includes('command-palette.js')) tab.palette=true;
      if (files.includes('form-fields.js')) tab.fields=true;
      return [{documentId:tab.document,result:undefined}];
    }
    const frames=[tab,...tab.children].filter(f=>target.allFrames || (target.documentIds
      ? target.documentIds.includes(f.document) : (target.frameIds??[0]).includes(f.frameId)));
    if (!frames.length) throw Error('No document');
    if (!injectImmediately && frames.some(f=>f.loading)) return new Promise(()=>{});
    return Promise.all(frames.map(frame=>this.executeFrame(tab,frame,func,args,world)));
  }
  async executeFrame(tab,frame,func,args,world) {
    if (tab.hung) return new Promise(()=>{});
    const fetch=async(url,o)=>{
      const u=new URL(url), r=this.instance.reply(u.pathname+u.search,o.headers['X-UserToken'],o.method,o.body);
      if (r.redirect) return {type:'opaqueredirect'};
      if (r.timeout) throw new DOMException('secret','TimeoutError'); // as from AbortSignal.timeout
      return new Response(r.body,{status:r.status,headers:{'content-type':r.type}});
    };
    const page=f=>({location:new URL(f.url),g_form:world==='MAIN'?f.g_form:undefined,g_ck:world==='MAIN'?f.g_ck:undefined});
    const labels=(frame.labels??[]).map(id=>({id,getAttribute:()=>frame.types?.[id]??null}));
    const unique={value:frame.unique};
    const document={readyState:frame.loading?'loading':'complete',getElementById:id=>id==='sys_uniqueValue'?unique:null,
      querySelectorAll:selector=>{
        if (selector.startsWith('iframe')) return tab.children.filter(f=>f.main).map(f=>({contentWindow:page(f)}));
        if (selector.includes('label.')) return labels;
        if (selector.includes('password')) return (frame.passwordInputs??[]).map(id=>({id}));
        if (selector.includes('sys_uniqueValue')) return frame.duplicateUnique?[unique,{...unique}]:frame.unique?[unique]:[];
        return [];
      }};
    globalThis.window={...page(frame),document,frames:[],fetch,frameElement:frame.main?{id:'gsft_main'}:null};
    window.top=frame===tab?window:{};
    window.parent=window.top;
    globalThis.location=window.location;
    const documentId=frame.document;
    const result=await (0,eval)('('+func+')')(...args);
    if (frame.document!==documentId) throw Error('Frame removed');
    return {frameId:frame.frameId,documentId,result:structuredClone(result)};
  }
}
