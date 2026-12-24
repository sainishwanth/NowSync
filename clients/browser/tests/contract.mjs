// Checks messages against contracts/v1/schema.json. Knows only the keywords that this schema uses.
import {readFileSync} from 'node:fs';
const folder=new URL('../../../contracts/v1/',import.meta.url);
const schema=JSON.parse(readFileSync(new URL('schema.json',folder)));
export const fixtures=JSON.parse(readFileSync(new URL('fixtures/messages.json',folder)));
const known=new Set(['$ref','type','enum','pattern','minimum','maximum','anyOf','properties','required','additionalProperties','propertyNames','items','not','$defs','$schema']);
const typeOf=v=>v===null?'null':Array.isArray(v)?'array':Number.isInteger(v)?'integer':typeof v;
export function valid(value,s) {
  for (const key of Object.keys(s)) if (!known.has(key)) throw Error('unknown schema keyword '+key);
  if (s.$ref) return valid(value,schema.$defs[s.$ref.split('/').pop()]);
  if (s.anyOf && !s.anyOf.some(o=>valid(value,o))) return false;
  if (s.type && s.type!==typeOf(value)) return false;
  if (s.enum && !s.enum.includes(value)) return false;
  if (s.pattern && !new RegExp(s.pattern,'u').test(value)) return false;
  if (value<s.minimum || value>s.maximum) return false;
  if (s.not && valid(value,s.not)) return false;
  if (s.items && !value.every(v=>valid(v,s.items))) return false;
  if (typeOf(value)!=='object') return true;
  if (s.required?.some(k=>!(k in value))) return false;
  if (s.propertyNames && !Object.keys(value).every(k=>valid(k,s.propertyNames))) return false;
  return Object.entries(value).every(([k,v])=>s.properties?.[k]?valid(v,s.properties[k]):s.additionalProperties!==false);
}
const name=method=>method.split('.').map(w=>w[0].toUpperCase()+w.slice(1)).join('');
export const validRequest=m=>typeof m?.method==='string' && !!schema.$defs[name(m.method)+'Request'] && valid(m,schema.$defs[name(m.method)+'Request']);
export const validReply=(m,to)=>valid(m,schema.$defs.Failure) || valid(m,schema.$defs[name(to)+'Reply']);
