// Command list for the palette. The worker builds every URL. The content script only displays rows.
import {isRecordId} from './contract.js';
import {canFind,kinds} from './lookup.js';

export type Open = {kind:'list'|'new'|'record'|'number'|'goto'; table?:string; id?:string; value?:string; key?:string};
export type Command = {group:'This record'|'Go to'|'Table'|'Search'; title:string; copy?:string; open?:Open; run?:'fields'|'editor'; find?:string};
export type RecordPage = {table:string; id:string; origin:string; editor:boolean};

const tableName = /^[a-z][a-z0-9_]{0,79}$/;
const numberValue = /^[A-Za-z0-9_-]{1,40}$/;
// A list or a form, and optionally one encoded query. Nothing here runs a processor.
const plainPage = /^\/[a-z][a-z0-9_]{0,79}(?:_list)?\.do(?:\?(?:sys_id=-1|sys_id=[a-f0-9]{32}|sysparm_query=[A-Za-z0-9%._~-]+))?$/;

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
  const parts = text.trim().split(/ +/).filter(Boolean);
  if (parts.length === 1 && tableName.test(parts[0])) return [
    {group:'Table', title:'Open list '+parts[0], open:{kind:'list', table:parts[0]}},
    {group:'Table', title:'New record in '+parts[0], open:{kind:'new', table:parts[0]}},
  ];
  if (parts.length !== 2 || !tableName.test(parts[0]) || !numberValue.test(parts[1])) return [];
  if (isRecordId(parts[1])) return [{group:'Table', title:'Open record', open:{kind:'record', table:parts[0], id:parts[1]}}];
  return [{group:'Table', title:`Find ${parts[0]} with number ${parts[1]}`, open:{kind:'number', table:parts[0], value:parts[1]}}];
}

export function pagePath(open:Open): string|undefined {
  if (open.kind === 'goto') {
    const path = places.find(place => place.key === open.key)?.path;
    return path && plainPage.test(path) && !/[?&](?:sysparm_)?action=/i.test(path) ? path : undefined;
  }
  const table = open.table ?? '';
  if (!tableName.test(table)) return;
  const path = open.kind === 'list' ? `/${table}_list.do`
    : open.kind === 'new' ? `/${table}.do?sys_id=-1`
    : open.kind === 'record' && isRecordId(open.id) ? `/${table}.do?sys_id=${open.id}`
    : open.kind === 'number' && numberValue.test(open.value ?? '') ? `/${table}_list.do?sysparm_query=${encodeURIComponent('number='+open.value)}`
    : '';
  return plainPage.test(path) ? path : undefined;
}

function recordCommands(record:RecordPage): Command[] {
  if (!isRecordId(record.id)) return [];
  const rows: Command[] = [
    {group:'This record', title:'Copy sys_id', copy:record.id},
    {group:'This record', title:'Copy encoded query', copy:'sys_id='+record.id},
  ];
  if (tableName.test(record.table)) {
    rows.splice(1, 0, {group:'This record', title:'Copy link', copy:`${record.origin}/${record.table}.do?sys_id=${record.id}`});
    rows.push(
      {group:'This record', title:'Open table list', open:{kind:'list', table:record.table}},
      {group:'This record', title:'Show fields', run:'fields'},
    );
    if (record.editor) rows.push({group:'This record', title:'Open in editor', run:'editor'});
  }
  return rows;
}

export function commandsFor(record:RecordPage|undefined, typed:string): Command[] {
  const text = typed.slice(0, 200);
  const fixed = filterCommands([...(record ? recordCommands(record) : []), ...places.map(place => (
    {group:'Go to' as const, title:place.title, open:{kind:'goto' as const, key:place.key}}
  ))], text);
  const extra = parseTyped(text);
  const search = canFind(text) ? [{group:'Search' as const, title:`Search scripts for "${text.trim()}"`, find:text.trim()}] : [];
  return [...fixed, ...extra, ...search];
}

export function searchNotice(found:{matches:unknown[]; denied:string[]; missing:string[]; more:string[]}, labels:Record<string,string>): string {
  const names = (tables:string[]) => tables.map(table => labels[table] ?? table).join(', ')+'.';
  if (found.denied.length === Object.keys(labels).length && found.denied.length) return 'Access denied. No script table could be read.';
  const count = found.matches.length;
  return [
    count ? count+(count === 1 ? ' script.' : ' scripts.') : 'None that your account can see.',
    found.more.length && 'Only the first 50 are shown and more exist: '+names(found.more),
    found.missing.length && 'Not on this instance: '+names(found.missing),
    found.denied.length && 'Could not be read: '+names(found.denied),
  ].filter(Boolean).join(' ');
}

const editorNames: Record<string,string> = {neovim:'Neovim', vscode:'VS Code', emacs:'Emacs'};
const editorName = (name?:string) => editorNames[name ?? ''] ?? 'the editor';

export function editorText(outcome:{result?:{route?:string; editor?:string; path?:string; choices?:string[]; state?:string}; problem?:string; host?:string; access?:string}): string {
  const host: Record<string,string> = {
    missing:'Native host unavailable. Install NowSync for this browser.',
    failed:'The native host failed. Run nowsync doctor and try again.',
    connecting:'Reconnecting to NowSync. Try again.',
    extension_old:'Update the NowSync extension and reload it.',
    service_old:'Update the NowSync service and restart it.',
  };
  const problem: Record<string,string> = {
    not_signed_in:'Sign in to the instance and try again.',
    not_connected:'Connect this instance first.',
    no_record:'Open the form of a saved script or widget and try again.',
    unsupported_field:'This table has no editor field.',
    identity_changed:'Your account changed. Try again.',
    timeout:'The request timed out. Try again.',
    too_large:'The record exceeds the size limit.',
    invalid_reply:'Unexpected response. Nothing from it is shown.',
    provider_disconnected:'NowSync is not running. Try again.',
  };
  const {result,problem:why,host:which,access} = outcome;
  if (which && which !== 'ready') return host[which] ?? 'NowSync is not ready. Try again.';
  if (why === 'field_unavailable') return access === 'hidden' ? 'The API hid this field. Check field permissions.'
    : access === 'denied' ? 'Access denied. Check Table API permissions.' : 'Record or field missing. Try again.';
  if (why) return problem[why] ?? 'NowSync could not open the editor. Try again.';
  if (!result) return 'NowSync could not open the editor. Try again.';
  const name = editorName(result.editor);
  const route: Record<string,string> = {
    delivered:'Opened in '+name+'.',
    launched:'Started '+name+'. Waiting for it to open the file.',
    choose:'Choose an editor in the popup and try again.',
    none:'File only.',
    not_found:'Editor not found. Choose another editor in the popup.',
    not_configured:'Editor not configured. Choose another editor in the popup.',
    no_answer:'The editor did not confirm. Check the editor or choose another.',
  };
  return [result.state === 'local_changes' && 'Local changes kept.', route[result.route ?? ''] ?? 'NowSync could not open the editor. Try again.',
    result.choices?.length && 'Available editors include '+result.choices.map(editorName).join(', ')+'.', result.path].filter(Boolean).join(' ');
}

export function findProblem(outcome:string): string {
  if (outcome === 'invalid_params') return 'Type 2 to 80 letters, digits, spaces or _ . -';
  if (outcome === 'not_signed_in') return 'Sign in to the instance and try again. If you are signed in, try again from a classic form.';
  if (outcome === 'identity_changed') return 'Your account changed. Try again.';
  if (outcome === 'tab_unavailable') return 'The page changed. Try again.';
  if (outcome === 'timeout') return 'The request timed out. Try again.';
  if (outcome === 'instance_unavailable') return 'Check the instance and Table API access. If you are signed in, try again from a classic form.';
  return 'The search failed. Try again.';
}
