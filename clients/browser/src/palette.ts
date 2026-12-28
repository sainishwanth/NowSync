// The commands of the palette. The worker builds every URL here, and the content script only shows the rows.
import {isRecordId} from './contract.js';
import {canFind,kinds} from './lookup.js';

export type Open = {kind:'list'|'new'|'record'|'id'|'number'|'goto'; table?:string; id?:string; value?:string; key?:string};
export type Command = {group:'This record'|'Go to'|'Table'|'Search'; title:string; copy?:string; open?:Open; run?:'fields'|'editor'; find?:string};
export type RecordPage = {table:string; id:string; origin:string; editor:boolean};

const tableName = /^[a-z][a-z0-9_]{0,79}$/;
const numberValue = /^[A-Za-z0-9_-]{1,40}$/;
// /{name}.do can also be a page or a processor that does something as soon as it opens, such as cache or logout.
// So only a supported table and current, the table of the form that is open now, are known to have a form.
const hasForm = (table:string, current?:string) => Object.hasOwn(kinds,table) || table === current;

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

export function parseTyped(text:string, current?:string): Command[] {
  const [table,value,...more] = text.trim().split(/ +/);
  if (more.length || !tableName.test(table)) return [];
  const row = (title:string, open:Open):Command => ({group:'Table', title, open});
  if (value === undefined) return [
    row('Open list '+table, {kind:'list', table}),
    ...(hasForm(table,current) ? [row('New record in '+table, {kind:'new', table})] : []),
  ];
  if (isRecordId(value)) return [hasForm(table,current) ? row('Open record', {kind:'record', table, id:value})
    : row(`Find ${table} with this sys_id`, {kind:'id', table, id:value})];
  return numberValue.test(value) ? [row(`Find ${table} with number ${value}`, {kind:'number', table, value})] : [];
}

// pagePath checks every part again, because the page's process can change what the content script sends.
export function pagePath({kind,table = '',id,value = '',key}:Open, current?:string): string|undefined {
  if (kind === 'goto') return places.find(place => place.key === key)?.path;
  if (!tableName.test(table)) return;
  if (kind === 'list') return `/${table}_list.do`;
  if (kind === 'new' && hasForm(table,current)) return `/${table}.do?sys_id=-1`;
  if (kind === 'record' && hasForm(table,current) && isRecordId(id)) return `/${table}.do?sys_id=${id}`;
  if (kind === 'id' && isRecordId(id)) return `/${table}_list.do?sysparm_query=${encodeURIComponent('sys_id='+id)}`;
  if (kind === 'number' && numberValue.test(value)) return `/${table}_list.do?sysparm_query=${encodeURIComponent('number='+value)}`;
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
    ...parseTyped(text,record?.table),
    ...(canFind(text) ? [{group:'Search', title:`Search scripts for "${text}"`, find:text} as const] : []),
  ];
}
