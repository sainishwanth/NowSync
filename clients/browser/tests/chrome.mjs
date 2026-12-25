// The parts of the chrome API that the extension uses, in memory.
import {origin as home,token} from './instance.mjs';
export const event=()=>{
  const listeners=new Set();
  return {addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f),emit:(...a)=>[...listeners].map(f=>f(...a))};
};
const area=()=>{
  const data={};
  return {data,get:async key=>structuredClone(key==null?data:key in data?{[key]:data[key]}:{}),
    set:async values=>void Object.assign(data,structuredClone(values)),remove:async key=>void delete data[key]};
};
export class Chrome {
  open=[]; // tabs
  granted=new Set();
  ports=[];
  badge='';
  serial=0;
  constructor(instance) {
    this.instance=instance;
    this.runtime={id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',lastError:undefined,onMessage:event(),onStartup:event(),onInstalled:event(),
      connectNative:name=>this.connect(name)};
    this.storage={local:area(),session:area()};
    this.alarms={list:new Map(),onAlarm:event(),create:async(name,info)=>void this.alarms.list.set(name,info),clear:async name=>this.alarms.list.delete(name)};
    this.commands={onCommand:event()};
    this.action={setBadgeText:async({text})=>{this.badge=text},setTitle:async()=>{}};
    this.permissions={onAdded:event(),onRemoved:event(),
      contains:async({origins})=>origins.every(o=>this.granted.has(o)),
      remove:async({origins})=>{origins.forEach(o=>this.granted.delete(o));this.permissions.onRemoved.emit({origins});return true}};
    this.tabs={onUpdated:event(),
      query:async q=>this.open.filter(t=>q.url?t.url.startsWith(q.url.slice(0,-1)):t.active).map(({page,...t})=>t)};
    this.scripting={executeScript:i=>this.execute(i)};
  }
  tab(url,more={}) {
    const id=++this.serial;
    const tab={id,url:new URL(url,home).href,active:false,status:'complete',discarded:false,lastAccessed:id,document:'d'+id,g_ck:token,...more};
    this.open.push(tab);
    return tab;
  }
  async execute({target,func,args=[],world='ISOLATED'}) {
    const tab=this.open.find(t=>t.id===target.tabId);
    if (!tab || target.documentIds && target.documentIds[0]!==tab.document) throw Error('No document');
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
