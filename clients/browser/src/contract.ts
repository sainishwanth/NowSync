import type {ErrorData,Label,Outcome} from '../../../contracts/v1/types.js';

// The only fields this extension reads for the service, whatever the service asks.
// A Go test compares this list with internal/domain/descriptor.go. Keep one plain entry per line.
export const supported = [
  {table:'sys_script_include', field:'script'},
  {table:'sys_script', field:'script'},
  {table:'sys_script_client', field:'script'},
  {table:'sp_widget', field:'script'},
  {table:'sp_widget', field:'template'},
  {table:'sp_widget', field:'css'},
  {table:'sys_ui_script', field:'script'},
];
export const supports = (table:string, field:string) => supported.some(s => s.table === table && s.field === field);

export function isOrigin(v:unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('https://') || v.includes('*')) return false;
  try { return new URL(v).origin === v; } catch { return false; }
}
export const isRecordId = (v:unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
export const isLabel = (v:unknown): v is Label => typeof v === 'string' && /^[^\p{C}\p{Zl}\p{Zp}]{1,200}$/u.test(v);

// Refusal carries an outcome only. Nothing that a page or an instance said may get into an error.
export class Refusal extends Error {
  constructor(readonly outcome:Outcome, readonly data:ErrorData = {outcome}) { super(outcome); }
}
export const outcomeOf = (e:unknown): Outcome => e instanceof Refusal ? e.outcome : 'internal_error';

// The browser stops timers together with the worker, so none outlives its purpose.
export async function within<T>(ms:number, work:Promise<T>, late:() => T): Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([work, new Promise<T>((resolve,reject) => {
      timer = setTimeout(() => { try { resolve(late()); } catch (e) { reject(e); } }, ms);
    })]);
  } finally { clearTimeout(timer); }
}
