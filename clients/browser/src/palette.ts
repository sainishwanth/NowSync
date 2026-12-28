// The commands of the palette. The worker builds every URL here, and the content script only shows the rows.
import {isRecordId} from './contract.js';
import {canFind,kinds} from './lookup.js';

export type Open = {kind:'list'|'new'|'record'|'number'|'goto'; table?:string; id?:string; value?:string; key?:string};
export type Command = {group:'This record'|'Go to'|'Table'|'Search'; title:string; copy?:string; open?:Open; run?:'fields'|'editor'; find?:string};
export type RecordPage = {table:string; id:string; origin:string; editor:boolean};

const tableName = /^[a-z][a-z0-9_]{0,79}$/;
const numberValue = /^[A-Za-z0-9_-]{1,40}$/;
// For these names /{name}.do is a page of the platform and not a form, and just opening it can have an effect:
// it flushes the cache, ends the session or revokes a token. The list cannot be complete, because nothing names all such pages.
const notForms = new Set(['cache','cache_inspect','debugger_reset','external_logout_complete','login','login_with_sso','logout',
  'oauth_auth','oauth_initiator','oauth_redirect','oauth_revoke','oauth_revoke_token','oauth_token','poll_processor','replication',
  'security_interceptor','session_timeout','xmlhttp']);
const hasForm = (table:string) => tableName.test(table) && !notForms.has(table);

export const places: {key:string; title:string; path:string}[] = [
  ...Object.entries(kinds).map(([table,label]) => ({key:'list:'+table, title:'Open '+label+' list', path:`/${table}_list.do`})),
  {key:'updates', title:'Update sets in progress', path:'/sys_update_set_list.do?sysparm_query='+encodeURIComponent('state=in progress')},
  {key:'syslog', title:'System log', path:'/syslog_list.do'},
  {key:'jobs', title:'Scheduled jobs', path:'/sysauto_list.do'},
  {key:'tables', title:'Tables', path:'/sys_db_object_list.do'},
  {key:'dictionary', title:'Dictionary', path:'/sys_dictionary_list.do'},
  {key:'properties', title:'Properties', path:'/sys_properties_list.do'},
];

// Every typed word must occur. A word that starts a word in the title ranks ahead of a match in the middle.
export function filterCommands<T extends {title:string}>(commands:T[], typed:string): T[] {
  const tokens = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return commands.slice();
  const scored: {item:T; rank:number; index:number}[] = [];
  commands.forEach((item,index) => {
    const title = item.title.toLowerCase();
    if (!tokens.every(token => title.includes(token))) return;
    const words = title.split(/[^\p{L}\p{Nd}]+/u).filter(Boolean);
    const prefix = tokens.every(token => words.some(word => word.startsWith(token)));
    scored.push({item, rank:prefix ? 0 : 1, index});
  });
  scored.sort((a,b) => a.rank - b.rank || a.index - b.index);
  return scored.map(item => item.item);
}

export function parseTyped(text:string): Command[] {
  const [table,value,...more] = text.trim().split(/ +/);
  if (more.length || !tableName.test(table)) return [];
  const row = (title:string, open:Open):Command => ({group:'Table', title, open});
  if (value === undefined) return [
    row('Open list '+table, {kind:'list', table}),
    ...(hasForm(table) ? [row('New record in '+table, {kind:'new', table})] : []),
  ];
  if (isRecordId(value)) return hasForm(table) ? [row('Open record', {kind:'record', table, id:value})] : [];
  return numberValue.test(value) ? [row(`Find ${table} with number ${value}`, {kind:'number', table, value})] : [];
}

// pagePath checks every part again, because the page's process can change what the content script sends.
export function pagePath({kind,table = '',id,value = '',key}:Open): string|undefined {
  if (kind === 'goto') return places.find(place => place.key === key)?.path;
  if (kind === 'list' && tableName.test(table)) return `/${table}_list.do`;
  if (kind === 'new' && hasForm(table)) return `/${table}.do?sys_id=-1`;
  if (kind === 'record' && hasForm(table) && isRecordId(id)) return `/${table}.do?sys_id=${id}`;
  if (kind === 'number' && tableName.test(table) && numberValue.test(value)) return `/${table}_list.do?sysparm_query=${encodeURIComponent('number='+value)}`;
}

function recordCommands({table,id,origin,editor}:RecordPage): Command[] {
  const group = 'This record';
  return [
    {group, title:'Copy sys_id', copy:id},
    {group, title:'Copy link', copy:`${origin}/${table}.do?sys_id=${id}`},
    {group, title:'Copy encoded query', copy:'sys_id='+id},
    {group, title:'Open table list', open:{kind:'list', table}},
    {group, title:'Show fields', run:'fields'},
    ...(editor ? [{group, title:'Open in editor', run:'editor'} as const] : []),
  ];
}

export function commandsFor(record:RecordPage|undefined, typed:string): Command[] {
  const text = typed.trim();
  return [
    ...filterCommands([...(record ? recordCommands(record) : []),
      ...places.map(({key,title}):Command => ({group:'Go to', title, open:{kind:'goto', key}}))], text),
    ...parseTyped(text),
    ...(canFind(text) ? [{group:'Search', title:`Search scripts for "${text}"`, find:text} as const] : []),
  ];
}
