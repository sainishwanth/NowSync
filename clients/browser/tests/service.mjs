// The local service behind connectNative. Every message from the extension must satisfy the contract.
import assert from 'node:assert/strict';
import {event} from './chrome.mjs';
import {validReply,validRequest} from './contract.mjs';
export const opened={handle:'1',path:'/w/Greeting.script.js',revision:'7',remoteRevision:'7',state:'created',remoteChanged:false,
  route:'delivered',editor:'neovim',choices:[],production:false};
export class Service {
  reason; // set to make the host fail at once
  received=[];
  waiting=new Map();
  serial=0;
  answers={
    'session.hello':p=>({major:1,minor:1,enabled:p.wanted,disabled:[]}),
    'provider.register':()=>({connection:'c1'}),
    'field.open':()=>opened,
  };
  constructor(browser) {
    this.browser=browser;
    browser.connect=name=>{
      assert.equal(name,'com.nowsync.host');
      const port={onMessage:event(),onDisconnect:event(),disconnect:()=>{port.gone=true},postMessage:m=>{
        assert.ok(!port.gone,'message on a closed port');
        this.receive(port,structuredClone(m));
      }};
      browser.ports.push(port);
      if (this.reason) queueMicrotask(()=>this.kill(this.reason,port));
      return port;
    };
  }
  get port() { return this.browser.ports.at(-1); }
  receive(port,m) {
    if (!m.method) {
      const w=this.waiting.get(m.id);
      assert.ok(validReply(m,w.method),JSON.stringify(m));
      return w.resolve(m);
    }
    assert.ok(validRequest(m),JSON.stringify(m));
    this.received.push([m.method,m.params]);
    if (this.received.filter(r=>r[0]==='session.hello').length===0) assert.fail('no hello');
    queueMicrotask(async()=>{
      let reply;
      try { reply={result:await this.answers[m.method](m.params)} }
      catch (e) { reply={error:{code:-32000,message:'x',data:e.data}} }
      if (!port.gone) port.onMessage.emit({jsonrpc:'2.0',id:m.id,...reply});
    });
  }
  // ask sends a request to the extension and returns its whole reply.
  ask(method,params) {
    const id='s'+(++this.serial);
    return new Promise(resolve=>{
      this.waiting.set(id,{method,resolve});
      this.port.onMessage.emit({jsonrpc:'2.0',id,method,params});
    });
  }
  kill(reason='Native host has exited.',port=this.port) {
    if (port.gone) return;
    port.gone=true;
    chrome.runtime.lastError={message:reason};
    port.onDisconnect.emit(port);
    chrome.runtime.lastError=undefined;
  }
  sent(method) { return this.received.filter(r=>r[0]===method).map(r=>r[1]); }
}
export const refuse=(outcome,more)=>()=>{throw Object.assign(Error(outcome),{data:{outcome,...more}})};
