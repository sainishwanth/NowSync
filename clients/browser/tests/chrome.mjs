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
    this.commands={onCommand:event()};
    this.action={setBadgeText:async({text})=>{this.badge=text},setTitle:async()=>{}};
    this.permissions={onAdded:event(),onRemoved:event(),
      contains:async({origins})=>origins.every(o=>this.granted.has(o)),
      remove:async({origins})=>{origins.forEach(o=>this.granted.delete(o));this.permissions.onRemoved.emit({origins});return true}};
    this.tabs={onUpdated:event(),
      query:async q=>this.open.filter(t=>q.url?t.url.startsWith(q.url.slice(0,-1)):t.active).map(({page,...t})=>t),
      sendMessage:async(tabId,message)=>{ this.sent.push({tabId,message}); return {}; },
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
    const tab={id,url:new URL(url,home).href,active:false,status:'complete',discarded:false,lastAccessed:id,document:'d'+id,g_ck:token,...more};
    this.open.push(tab);
    return tab;
  }
  async execute({target,func,files,args=[],world='ISOLATED'}) {
    const tab=this.open.find(t=>t.id===target.tabId);
    if (!tab || target.documentIds && target.documentIds[0]!==tab.document) throw Error('No document');
    if (files) {
      this.injected.push({tabId:target.tabId,files:[...files],allFrames:Boolean(target.allFrames),world});
      return [{documentId:tab.document,result:undefined}];
    }
    if (tab.hung) return new Promise(()=>{});
    const fetch=async(url,o)=>{
      const u=new URL(url), r=this.instance.reply(u.pathname+u.search,o.headers['X-UserToken'],o.method,o.body);
      if (r.redirect) return {type:'opaqueredirect'};
      if (r.timeout) throw new DOMException('secret','TimeoutError'); // as from AbortSignal.timeout
      return new Response(r.body,{status:r.status,headers:{'content-type':r.type}});
    };
    globalThis.window={location:new URL(tab.url),document:{querySelectorAll:()=>[]},frames:[],fetch,g_form:tab.g_form,
      g_ck:world==='MAIN'?tab.g_ck:undefined};
    globalThis.location=window.location;
    // As in Chrome, the function arrives as text and its result is copied.
    const documentId=tab.document;
    const result=await (0,eval)('('+func+')')(...args);
    if (tab.document!==documentId) throw Error('Frame removed');
    return [{documentId,result:structuredClone(result)}];
  }
}
