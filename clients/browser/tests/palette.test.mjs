import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ids,origin} from './instance.mjs';
import {kinds} from '../dist/lookup.js';
import {commandsFor,filterCommands,pagePath,parseTyped,places} from '../dist/palette.js';
import {explain,searchNotice,searchProblem} from '../dist/wording.js';

const manifest=JSON.parse(readFileSync('dist/manifest.json','utf8'));
const record={table:'incident',id:ids.record,origin,editor:false};
const titles=rows=>rows.map(row=>row.title);

test('the manifest adds the palette shortcut and no permission or stored script',()=>{
  assert.equal(manifest.commands['command-palette'].suggested_key.default,'Alt+Shift+K');
  assert.equal(manifest.commands['command-palette'].description.length>0,true);
  assert.deepEqual(manifest.permissions.toSorted(),['activeTab','alarms','nativeMessaging','scripting','storage']);
  assert.ok(!('content_scripts' in manifest));
  assert.deepEqual(manifest.optional_host_permissions,['https://*/*']);
});

test('an empty query keeps command order and a word start ranks ahead of a later match',()=>{
  const rows=[{title:'Open table list'},{title:'Enter scope'},{title:'Send report'},{title:'Copy link'}];
  assert.deepEqual(titles(filterCommands(rows,'')),titles(rows));
  assert.deepEqual(titles(filterCommands(rows,'   ')),titles(rows));
  // "en" starts Enter, and only occurs inside Open and Send.
  assert.deepEqual(titles(filterCommands(rows,'en')),['Enter scope','Open table list','Send report']);
  assert.deepEqual(titles(filterCommands(rows,'list')),['Open table list']);
  assert.deepEqual(titles(filterCommands(rows,'li')),['Open table list','Copy link']);
  assert.deepEqual(titles(filterCommands([{title:'Alpha list'},{title:'Beta list'},{title:'Gamma list'}],'LIST')),
    ['Alpha list','Beta list','Gamma list']);
});

test('every typed word must occur, and the check is not fuzzy',()=>{
  const rows=[{title:'Copy sys_id'},{title:'Copy link'},{title:'Copy encoded query'},{title:'Open table list'}];
  assert.deepEqual(titles(filterCommands(rows,'copy query')),['Copy encoded query']);
  assert.deepEqual(titles(filterCommands(rows,'copy sys')),['Copy sys_id']);
  assert.deepEqual(filterCommands(rows,'copy missing'),[]);
  assert.deepEqual(titles(filterCommands(rows,'  COPY   SYS  ')),['Copy sys_id']);
  assert.deepEqual(filterCommands(rows,'id^'),[]);
});

test('a typed table offers a list and a new record, never a claim that it exists',()=>{
  assert.deepEqual(titles(parseTyped('incident')),['Open list incident','New record in incident']);
  assert.deepEqual(parseTyped('incident').map(row=>row.open.kind),['list','new']);
  assert.ok(titles(parseTyped('incident')).every(title=>!/found/i.test(title)));
  assert.deepEqual(titles(parseTyped('  incident  ')),['Open list incident','New record in incident']);
  assert.deepEqual(parseTyped('a').map(row=>row.open.table),['a','a']);
  assert.deepEqual(parseTyped('a'.repeat(80)).length,2);
});

test('a table and a sys_id opens the record; a table and a number queries that number',()=>{
  const id=ids.record;
  assert.deepEqual(parseTyped('incident '+id).map(row=>row.title),['Open record']);
  assert.deepEqual(parseTyped('incident '+id)[0].open,{kind:'record',table:'incident',id});
  assert.equal(parseTyped('incident '+id)[0].title.includes(id),false);
  const numbered=parseTyped('incident INC0010001');
  assert.deepEqual(titles(numbered),['Find incident with number INC0010001']);
  assert.equal(/found/i.test(numbered[0].title),false);
  assert.deepEqual(numbered[0].open,{kind:'number',table:'incident',value:'INC0010001'});
  assert.deepEqual(parseTyped('incident  INC-1_2')[0].open.value,'INC-1_2');
  assert.equal(parseTyped('incident '+'A'.repeat(40)).length,1);
  // Upper case is not a sys_id, so it stays a number query.
  assert.equal(parseTyped('incident '+'A'.repeat(32))[0].open.kind,'number');
});

test('hostile or over-long text is not a table or a record, and a search only when find() allows it',()=>{
  const hostile=['incident^x','javascript:alert(1)','incident javascript:alert(1)','incident a^b',
    'incident a b','incident INC0010001 extra','cache.do','sys.scripts.do','incident cache.do',
    'a'.repeat(81),'incident '+'A'.repeat(41),'incident a b c',' incident^ ','../incident','incident\nINC1',
    'incident INC0010001^OR',' ','^','javascript:alert(1) incident'];
  for (const text of hostile) {
    assert.deepEqual(parseTyped(text),[],text);
    assert.equal(commandsFor(undefined,text).some(row=>row.group==='Table'),false,text);
    const searchable=/^[\p{L}\p{M}\p{Nd} _.-]{2,80}$/u.test(text.trim());
    assert.equal(commandsFor(undefined,text).some(row=>row.find),searchable,text);
  }
});

test('pages are plain lists or forms, with no action and no script URL',()=>{
  assert.equal(pagePath({kind:'list',table:'incident'}),'/incident_list.do');
  assert.equal(pagePath({kind:'new',table:'incident'}),'/incident.do?sys_id=-1');
  assert.equal(pagePath({kind:'record',table:'incident',id:ids.record}),'/incident.do?sys_id='+ids.record);
  assert.equal(pagePath({kind:'number',table:'incident',value:'INC0010001'}),
    '/incident_list.do?sysparm_query='+encodeURIComponent('number=INC0010001'));
  for (const place of places) {
    const path=pagePath({kind:'goto',key:place.key});
    assert.equal(typeof path,'string',place.key);
    assert.match(path,/^\/[a-z][a-z0-9_]+_list\.do(?:\?sysparm_query=[A-Za-z0-9%._~-]+)?$/,place.title);
    assert.doesNotMatch(path,/cache\.do|sys\.scripts\.do|[?&](?:sysparm_)?action=/i,place.title);
  }
  assert.equal(places.filter(place=>place.key.startsWith('list:')).length,Object.keys(kinds).length);
  for (const path of ['javascript:alert(1)','/cache.do','/sys.scripts.do','https://evil.example/incident_list.do']) {
    assert.equal(pagePath({kind:'goto',key:path}),undefined,path);
  }
  assert.equal(pagePath({kind:'list',table:'javascript:alert(1)'}),undefined);
  assert.equal(pagePath({kind:'list',table:'Cache'}),undefined);
  assert.equal(pagePath({kind:'number',table:'incident',value:'a^b'}),undefined);
  assert.equal(pagePath({kind:'number',table:'incident',value:'a b'}),undefined);
  assert.equal(pagePath({kind:'record',table:'incident',id:'../secret'}),undefined);
  assert.equal(pagePath({kind:'new',table:'sys.scripts'}),undefined);
  assert.equal(pagePath({kind:'goto',key:'no-such'}),undefined);
});

test('a name that the platform uses for a page with an effect opens as a list only',()=>{
  // For example /cache.do flushes the cache and /logout.do ends the session, whatever follows.
  for (const table of ['cache','logout','oauth_revoke']) {
    assert.deepEqual(titles(parseTyped(table)),['Open list '+table]);
    assert.deepEqual(parseTyped(table+' '+ids.record),[]);
    assert.equal(pagePath({kind:'new',table}),undefined);
    assert.equal(pagePath({kind:'record',table,id:ids.record}),undefined);
    assert.equal(pagePath({kind:'list',table}),`/${table}_list.do`);
  }
  assert.equal(parseTyped('oauth_entity').length,2,'a table with a similar name');
});

test('commands for a saved record, a typed table and a search stay in that order',()=>{
  const rows=commandsFor(record,'');
  assert.deepEqual(titles(rows.filter(row=>row.group==='This record')),
    ['Copy sys_id','Copy link','Copy encoded query','Open table list','Show fields']);
  assert.equal(rows.some(row=>row.title==='Open in editor'),false);
  assert.equal(rows.find(row=>row.title==='Copy sys_id').copy,ids.record);
  assert.equal(rows.find(row=>row.title==='Copy link').copy,origin+'/incident.do?sys_id='+ids.record);
  assert.equal(rows.find(row=>row.title==='Copy encoded query').copy,'sys_id='+ids.record);
  assert.ok(rows.filter(row=>row.group==='This record').every(row=>!row.title.includes(ids.record)));
  assert.equal(rows.filter(row=>row.group==='Go to').length,Object.keys(kinds).length+6);
  assert.deepEqual([...new Set(rows.map(row=>row.group))],['This record','Go to']);

  const editable=commandsFor({...record,table:'sys_script_include',editor:true},'');
  assert.equal(editable.some(row=>row.run==='editor' && row.title==='Open in editor'),true);

  const typed=commandsFor(undefined,'incident');
  assert.deepEqual(titles(typed.filter(row=>row.group==='Table')),['Open list incident','New record in incident']);
  assert.equal(typed.at(-1).group,'Search');
  assert.equal(typed.at(-1).title,'Search scripts for "incident"');
  assert.equal(typed.at(-1).find,'incident');
  assert.equal(typed.filter(row=>row.find).length,1);

  const named=commandsFor(undefined,'Greeting');
  assert.equal(named.some(row=>row.group==='Table'),false);
  assert.equal(named.at(-1).find,'Greeting');
  assert.equal(commandsFor(undefined,'').some(row=>row.find),false);
  assert.equal(commandsFor(undefined,'a').some(row=>row.find),false);
});

test('search notices use the popup wording and do not say a script is missing from the instance',()=>{
  assert.equal(searchNotice({matches:[{table:'sys_script'}],denied:[],missing:[],more:[]}),'1 script.');
  assert.equal(searchNotice({matches:[],denied:[],missing:[],more:[]}),'None that your account can see.');
  assert.equal(searchNotice({matches:[],denied:['sys_script'],missing:['sp_header_footer'],more:['sys_script']}),
    'None that your account can see. Only the first 50 are shown and more exist: Business rule. Not on this instance: Header or footer. Could not be read: Business rule.');
  assert.equal(searchNotice({matches:[],denied:Object.keys(kinds),missing:[],more:[]}),'Access denied. No script table could be read.');
  assert.match(searchProblem('not_signed_in'),/Sign in .* try again from a classic form\.$/);
  assert.equal(searchProblem('internal_error'),'The search failed. Try again.');
});

test('the editor result names the outcome',()=>{
  assert.equal(explain({result:{route:'delivered',editor:'neovim',path:'/w/Greeting.script.js',choices:[],state:'created'}}),
    'Opened in Neovim. /w/Greeting.script.js');
  assert.match(explain({problem:'no_record'}),/saved script or widget/);
  assert.match(explain({problem:'field_unavailable',access:'denied'}),/Access denied/);
  assert.match(explain({problem:'provider_disconnected',host:'missing'}),/Native host unavailable/);
});
