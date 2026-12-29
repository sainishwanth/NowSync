import {validSearch} from './lookup.js';
// One connection to the local service. Both sides send requests on it at any time.
import type {ErrorData,Fault,Outcome} from '../../../contracts/v1/types.js';
import {Refusal,isOrigin,isRecordId,outcomeOf} from './contract.js';

const maxMessage = 8 << 20; // UTF-8 bytes that the service accepts
const codes:Partial<Record<Outcome,number>> = {invalid_request:-32600, method_not_found:-32601, invalid_params:-32602, internal_error:-32603, unsupported:-32001};
const isName = (v:unknown) => typeof v === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(v);
const isID = (v:unknown) => typeof v === 'string' ? /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v) : Number.isInteger(v) && v === (v as number | 0);
const only = (value:unknown, ...members:string[]) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => members.includes(k));

// What the service may ask this extension. Anything else in a request is refused.
const requests:Record<string,(params:any) => boolean> = {
  'provider.find': p => only(p,'origin','text') && isOrigin(p.origin) && validSearch(p.text),
  'provider.identity': p => only(p, 'origin') && isOrigin(p.origin),
  'provider.read': p => only(p, 'origin', 'table', 'recordId', 'fields') && isOrigin(p.origin) && isName(p.table) && isRecordId(p.recordId)
    && Array.isArray(p.fields) && p.fields.length > 0 && p.fields.every(isName) && new Set(p.fields).size === p.fields.length,
  'provider.update': p => only(p, 'origin', 'table', 'recordId', 'field', 'text', 'revision', 'userId', 'scopeId', 'updateSetId', 'operationId')
    && isOrigin(p.origin) && isName(p.table) && isRecordId(p.recordId) && isName(p.field) && typeof p.text === 'string'
    && /^[0-9]{1,10}$/.test(p.revision) && isRecordId(p.userId) && (p.scopeId === 'global' || isRecordId(p.scopeId))
    && isRecordId(p.updateSetId) && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(p.operationId),
  'provider.capture': p => only(p, 'origin', 'table', 'recordId', 'updateSetId')
    && isOrigin(p.origin) && isName(p.table) && isRecordId(p.recordId) && isRecordId(p.updateSetId),
  'provider.scope': p => only(p, 'origin', 'scope') && isOrigin(p.origin) && typeof p.scope === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(p.scope),
  'provider.list': p => only(p, 'origin', 'table', 'scopeId', 'offset', 'limit') && isOrigin(p.origin) && isName(p.table)
    && (p.scopeId === 'global' || isRecordId(p.scopeId)) && Number.isInteger(p.offset) && p.offset >= 0
    && Number.isInteger(p.limit) && p.limit > 0 && p.limit <= 1000,
  'provider.updates': p => only(p, 'origin', 'updateSetId', 'offset', 'limit') && isOrigin(p.origin) && isRecordId(p.updateSetId)
    && Number.isInteger(p.offset) && p.offset >= 0 && Number.isInteger(p.limit) && p.limit > 0 && p.limit <= 1000,
  // The names go into a query, so only those that cannot change its meaning are accepted.
  'provider.reviewPage': p => only(p, 'origin', 'updateSetId', 'offset', 'limit', 'names') && isOrigin(p.origin) && isRecordId(p.updateSetId)
    && Number.isInteger(p.offset) && p.offset >= 0 && Number.isInteger(p.limit) && p.limit > 0 && p.limit <= 1000
    && (p.names === undefined || Array.isArray(p.names) && p.names.length > 0 && p.names.length <= 50
      && p.names.every((name:unknown) => typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}$/.test(name))),
};

function check(message:any) {
  if (!only(message, 'jsonrpc', 'id', 'method', 'params') || message.jsonrpc !== '2.0' || !isID(message.id) || typeof message.method !== 'string') throw new Refusal('invalid_request');
  if (!Object.hasOwn(requests, message.method)) throw new Refusal('method_not_found');
  if (!requests[message.method](message.params)) throw new Refusal('invalid_params');
}

type Waiting = {resolve:(value:any) => void; reject:(e:Refusal) => void};

export class Session {
  // The browser's reason for the end, empty when this side closed.
  readonly closed:Promise<string>;
  // Optional operations that the service of this connection did not enable.
  off:ReadonlySet<string> = new Set();
  private end!:(reason:string) => void;
  private ended = false;
  private serial = 0;
  private waiting = new Map<number,Waiting>();

  constructor(private port:chrome.runtime.Port, private answer:(method:string, params:any) => Promise<unknown>) {
    this.closed = new Promise(resolve => { this.end = resolve; });
    port.onMessage.addListener(m => { void this.receive(m); });
    port.onDisconnect.addListener(() => this.finish(chrome.runtime.lastError?.message ?? ''));
  }

  call(method:string, params:unknown, ms:number): Promise<any> {
    if (this.ended) return Promise.reject(new Refusal('provider_disconnected'));
    const id = ++this.serial;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => settle(() => reject(new Refusal('timeout'))), ms);
      const settle = (finish:() => void) => { clearTimeout(timer); this.waiting.delete(id); finish(); };
      this.waiting.set(id, {resolve:v => settle(() => resolve(v)), reject:e => settle(() => reject(e))});
      this.send({jsonrpc:'2.0', id, method, params});
    });
  }

  close() {
    this.finish('');
    this.port.disconnect();
  }

  private finish(reason:string) {
    if (this.ended) return;
    this.ended = true;
    this.end(reason);
    for (const w of [...this.waiting.values()]) w.reject(new Refusal('provider_disconnected'));
  }

  private send(message:object) {
    // The connection can end while an answer is prepared. onDisconnect deals with it.
    try { if (!this.ended) this.port.postMessage(message); } catch { /* disconnected */ }
  }

  private async receive(message:any) {
    if (message === null || typeof message !== 'object') return;
    if (!('method' in message)) {
      const waiting = this.waiting.get(message.id);
      if (!message.error) return waiting?.resolve(message.result);
      const data = (message.error as Partial<Fault>).data;
      return waiting?.reject(typeof data?.outcome === 'string' ? new Refusal(data.outcome, data) : new Refusal('internal_error'));
    }
    // A notification has no one who waits for an answer.
    if (!('id' in message)) return;
    const {id} = message;
    try {
      check(message);
      if (this.off.has(message.method)) throw new Refusal('method_not_found');
      const reply = {jsonrpc:'2.0', id, result:await this.answer(message.method, message.params)};
      if (new TextEncoder().encode(JSON.stringify(reply)).length > maxMessage) throw new Refusal('too_large');
      this.send(reply);
    } catch (e) {
      const outcome = outcomeOf(e), data:ErrorData = {outcome};
      this.send({jsonrpc:'2.0', id:isID(id) ? id : null, error:{code:codes[outcome] ?? -32000, message:outcome, data}});
    }
  }
}
