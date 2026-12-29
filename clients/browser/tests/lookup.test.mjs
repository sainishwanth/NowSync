import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {find,kinds,values} from '../dist/lookup.js';
import {supported} from '../dist/contract.js';
import {inPage} from '../dist/provider.js';

const tables=[...new Set(supported.map(s=>s.table))];
test('find: every supported table has a plain label in contract order',()=>{
  assert.deepEqual(Object.keys(kinds),tables);
  assert.deepEqual(Object.values(kinds),['Script Include','Business rule','Client script','Widget','UI script',
    'UI action','UI page','UI macro','Catalog client script','Scheduled script','Fix script','Script action',
    'Scripted REST resource','Angular provider','Style sheet','Header or footer']);
});
const script=(table,n,more={})=>({sys_id:n.toString(16).padStart(32,'0'),name:'Greeting '+n,sys_class_name:table,sys_scope:ids.scope,'sys_scope.scope':'x_acme_app',script:'secret source',...more});
function setup() {
  const instance=new Instance();
  tables.forEach((table,i)=>{ instance.tables[table]=[script(table,i+1),script(table,i+101,{name:'Other'})]; });
  globalThis.chrome=new Chrome(instance);
  const tab=chrome.tab('/now/workspace/home');
  return {instance,tab,search:text=>inPage(tab.id,origin,fetch=>find(fetch,text)),
    load:(table='incident',id=ids.record)=>inPage(tab.id,origin,fetch=>values(fetch,table,id))};
}
const refused=outcome=>e=>e.outcome===outcome && e.message===outcome;
const asked=instance=>instance.calls.map(c=>new URL(c,origin));
const reply=value=>({status:200,type:'application/json',body:JSON.stringify(value)});

for (const [parent,child] of [['sp_widget','sp_header_footer'],['sys_script_client','catalog_script_client']]) {
  test(`find: ${child} also matches ${parent} but appears only under its own table`,async()=>{
    const {instance,search}=setup();
    const rows=JSON.parse(instance.reply(`/api/now/table/${parent}?sysparm_query=nameLIKEGreeting&sysparm_limit=51`).body).result;
    assert.deepEqual(rows.map(r=>r.sys_class_name),[parent,child]);
    const found=await search('Greeting');
    for (const row of rows) assert.deepEqual(found.matches.filter(m=>m.id===row.sys_id).map(m=>m.table),[row.sys_class_name]);
    instance.before=path=>path.includes(`/${parent}?`)?reply({result:rows}):undefined;
    await assert.rejects(search('Greeting'),refused('invalid_reply'));
  });
  test(`find: hidden classes keep distinct ${parent} and ${child} records but not a parent copy`,async()=>{
    const {instance,search}=setup();
    for (const table of [parent,child]) instance.hidden.add(table+'.sys_class_name');
    const expected=tables.map((table,i)=>[table,script(table,i+1).sys_id]);
    const matches=async()=> (await search('Greeting')).matches.map(m=>[m.table,m.id]);
    assert.deepEqual(await matches(),expected);
    const rows=JSON.parse(instance.reply(`/api/now/table/${parent}?sysparm_query=nameLIKEGreeting&sysparm_limit=51`).body).result;
    instance.before=path=>path.includes(`/${parent}?`)?reply({result:rows}):undefined;
    assert.deepEqual(await matches(),expected);
  });
}
test('find: a match in each supported table, with its name, type and scope',async()=>{
  const {search}=setup();
  assert.deepEqual(await search('eeting'),{denied:[],missing:[],more:[],hidden:[],searched:tables,unsearched:[],
    matches:tables.map((table,i)=>({table,id:script(table,i+1).sys_id,name:'Greeting '+(i+1),scope:'x_acme_app'}))});
});
test('find: one bounded query per table asks for names, never for script text',async()=>{
  const {instance,search}=setup();
  await search(' Greeting ');
  const urls=asked(instance), lists=urls.slice(1,-1);
  for (const url of [urls[0],urls.at(-1)]) assert.equal(url.pathname,'/api/now/table/sys_user');
  assert.deepEqual(lists.map(u=>u.pathname),tables.map(t=>'/api/now/table/'+t));
  lists.forEach((url,i)=>assert.deepEqual(Object.fromEntries(url.searchParams),{
    sysparm_query:`sys_class_name=${tables[i]}^nameLIKEGreeting^ORDERBYname`,sysparm_limit:'51',
    sysparm_fields:'sys_id,name,sys_class_name,sys_scope,sys_scope.scope',sysparm_display_value:'false',sysparm_exclude_reference_link:'true'}));
});
for (const text of ['a^active=true','javascript:gs.getUserID()','a','  a  ','','a,b','a%b','a\nb','x'.repeat(81)])
  test('find: sends nothing for '+JSON.stringify(text.slice(0,30)),async()=>{
    const {instance,search}=setup();
    await assert.rejects(search(text),refused('invalid_params'));
    assert.deepEqual(instance.calls,[]);
  });
for (const text of ['ab','x_acme.Util-2 b','Größe','x'.repeat(80)]) test('find: accepts '+text.slice(0,20),async()=>{
  assert.deepEqual(await setup().search(text),{matches:[],denied:[],missing:[],more:[],hidden:[],searched:tables,unsearched:[]});
});
test('find: a missing table leaves the other 15 results intact, unlike a record read',async()=>{
  const {instance,search,load}=setup();
  delete instance.tables.sp_header_footer;
  const found=await search('Greeting');
  assert.deepEqual(found.missing,['sp_header_footer']);
  assert.deepEqual(found.denied,[]);
  assert.deepEqual(found.matches.map(m=>m.table),tables.filter(t=>t!=='sp_header_footer'));
  await assert.rejects(load('sp_header_footer'),refused('instance_unavailable'));
});
test('find: other bad requests still fail the search',async()=>{
  for (const message of ['Invalid query','Invalid table sys_script_include']) {
    const {instance,search}=setup();
    instance.before=path=>path.includes('/sys_script?')?{...reply({error:{message,detail:null},status:'failure'}),status:400}:undefined;
    await assert.rejects(search('Greeting'),refused('instance_unavailable'));
  }
});
test('find: a denied table is named and the others stay visible',async()=>{
  const {instance,search}=setup();
  instance.denied.add('sys_script');
  const found=await search('Greeting');
  assert.deepEqual(found.denied,['sys_script']);
  assert.deepEqual(found.matches.map(m=>m.table),tables.filter(t=>t!=='sys_script'));
});
test('find: hidden rows on full and empty answers, never inferred on cut pages',async()=>{
  const {instance}=setup();
  const page=await find(async path=>{
    if(path.includes('/sys_script?')) return {...reply({result:[]}),total:1};
    if(path.includes('/sp_widget?')) return {...instance.reply(path),total:2};
    if(path.includes('/sys_ui_script?')) return {...reply({result:[]}),total:5,hasNext:true};
    return instance.reply(path);
  },'Greeting');
  assert.deepEqual(page.hidden,['sys_script','sp_widget']);
  assert.deepEqual(page.more,['sys_ui_script']);
  assert.deepEqual(page.searched,tables);
  const {searchNotice}=await import('../dist/wording.js');
  assert.match(searchNotice(page),/hidden from your account: Business rule, Widget/);
});
test('find: another search stops the previous search before its next request',async()=>{
  const {instance}=setup();
  chrome.granted.add(origin+'/*');
  const {findScripts}=await import('../dist/lookup.js');
  let next,old=0;
  instance.before=path=>{ if(path.includes('Greeting') && ++old===1) next=findScripts({origin,text:'Nowhere'}); };
  await assert.rejects(findScripts({origin,text:'Greeting'}),refused('search_replaced'));
  assert.deepEqual((await next).searched,tables);
  assert.ok(old<=2);
});
test('find: stalled reads cannot consume the final account check',async()=>{
  for (const changed of [false,true]) {
    const {instance}=setup();
    let users=0;
    const page=find(async path=>{
      if(path.includes('/sys_user?')) {
        if(++users===2 && changed) instance.user={...instance.user,sys_id:ids.other};
        return instance.reply(path);
      }
      if(path.includes('/sys_script_include?')) return instance.reply(path);
      return new Promise(()=>{});
    },'Greeting',Date.now()+4600);
    if(changed) await assert.rejects(page,refused('identity_changed'));
    else assert.deepEqual((await page).unsearched,tables.slice(1));
    assert.equal(users,2);
  }
});
test('find: deadline keeps finished tables and checks the user again',async t=>{
  const {instance}=setup();
  let now=0, users=0, calls=0;
  t.mock.method(Date,'now',()=>now);
  const page=await find(async path=>{
    if(path.includes('/sys_user?')) users++;
    else if(++calls>=3) now=15000;
    return instance.reply(path);
  },'Greeting');
  assert.equal(users,2);
  assert.ok(page.matches.length>0 && page.matches.length<tables.length);
  assert.deepEqual([...page.searched,...page.unsearched].sort(),[...tables].sort());
  const {searchNotice}=await import('../dist/wording.js');
  assert.match(searchNotice(page),/Not searched: .*Header or footer/);
});
test('find: an unexpected name leaves the other rows and marks the table incomplete',async()=>{
  const {instance,search}=setup();
  instance.before=path=>path.includes('/sys_script?')?reply({result:[script('sys_script',2),script('sys_script',3,{name:'Other'})]}):undefined;
  const page=await search('Greeting');
  assert.deepEqual(page.more,['sys_script']);
  assert.equal(page.matches.length,tables.length);
});
test('find: a missing endpoint is distinct from denied access',async()=>{
  const {instance,search}=setup();
  instance.before=path=>path.includes('/sys_script?')?{...reply({}),status:404}:undefined;
  const result=await search('Greeting');
  assert.deepEqual(result.missing,['sys_script']);
  assert.deepEqual(result.denied,[]);
});
test('find: a next page means cut even if ACLs left this page empty',async()=>{
  const {instance}=setup();
  const page=await find(async path=>path.includes('/sys_script?')?{...reply({result:[]}),hasNext:true}:instance.reply(path),'Nowhere');
  assert.deepEqual(page.more,['sys_script']);
});
test('find: 51 matches give 50 and say that more exist; 50 do not',async()=>{
  const {instance,search}=setup();
  for (const [count,more] of [[51,['sys_script']],[50,[]]]) {
    instance.tables.sys_script=Array.from({length:count},(_,i)=>script('sys_script',i+1));
    const found=await search('Greeting');
    assert.equal(found.matches.filter(m=>m.table==='sys_script').length,50);
    assert.deepEqual(found.more,more);
  }
});
test('find: a hidden name or scope is left out, not blank',async()=>{
  const {instance,search}=setup();
  for (const field of ['name','sys_scope','sys_scope.scope']) instance.hidden.add('sys_script.'+field);
  assert.deepEqual((await search('Greeting')).matches[1],{table:'sys_script',id:script('',2).sys_id});
});
for (const [name,row] of [
  ['another table',{sys_class_name:'incident'}],['an ID that is none',{sys_id:'-1'}],['no ID',{sys_id:undefined}],
  ['a scope that is none',{sys_scope:'x^y'}],['a name that is no text',{name:{secret:1}}],
]) test('find: a reply with '+name+' drops everything',async()=>{
  const {instance,search}=setup();
  instance.before=path=>path.includes('/sys_script?')?reply({result:[script('sys_script',2),script('sys_script',3,row)]}):undefined;
  await assert.rejects(search('Greeting'),refused('invalid_reply'));
});
test('find: a name in other letter case or with an accent is still a match',async()=>{
  const {instance,search}=setup();
  instance.before=path=>path.includes('/sys_script?')?reply({result:[script('sys_script',2,{name:'GRÉETING'})]}):undefined;
  assert.equal((await search('greeting').catch(e=>e)).matches[0].name,'GRÉETING');
});
test('find: a changed user, a sign-out and a broken instance give no partial result',async()=>{
  for (const [outcome,change] of [
    ['identity_changed',i=>{ i.user={...i.user,sys_id:ids.other}; }],
    ['not_signed_in',i=>{ i.signedIn=false; }],
    ['instance_unavailable',()=>({status:500,type:'application/json',body:'{"error":{"message":"secret"}}'})],
    ['timeout',()=>({timeout:true})]]) {
    const {instance,search}=setup();
    instance.before=path=>path.includes('/sys_ui_script?')?change(instance):undefined;
    await assert.rejects(search('Greeting'),refused(outcome));
  }
});
test('find: two requests at a time, stop on a 202 without a result',async()=>{
  const {instance}=setup();
  let active=0, peak=0, calls=0;
  await assert.rejects(find(async path=>{
    peak=Math.max(peak,++active);
    await new Promise(setImmediate);
    active--;
    if (++calls===3) return {status:202,type:'application/json',body:'{}'};
    return instance.reply(path);
  },'Greeting'),refused('instance_unavailable'));
  assert.equal(peak,2);
  assert.ok(calls<=4);
});
test('a page that went away is not replaced by another tab',async()=>{
  const {instance,tab,search}=setup();
  chrome.tab('/other.do');
  instance.before=()=>{ tab.document='next'; };
  await assert.rejects(search('Greeting'),refused('tab_unavailable'));
  assert.equal(instance.calls.length,1);
});

const incident={sys_id:ids.record,short_description:'Printer',priority:'2',description:'',__note:'(empty)'};
function record() {
  const s=setup();
  s.instance.tables.incident=[incident];
  s.instance.shown['incident.priority']='2 - High';
  return s;
}
test('values: one GET of the record between two user checks, without a field list or the dictionary',async()=>{
  const {instance,load}=record();
  await load();
  const urls=asked(instance);
  assert.deepEqual(urls.map(u=>u.pathname),['/api/now/table/sys_user','/api/now/table/incident/'+ids.record,'/api/now/table/sys_user']);
  assert.deepEqual(Object.fromEntries(urls[1].searchParams),{sysparm_display_value:'all',sysparm_exclude_reference_link:'true'});
});
test('values: every returned field by name, with a display value only where it differs',async()=>{
  assert.deepEqual(await record().load(),[
    {name:'__note',value:'(empty)'},{name:'description',value:''},{name:'priority',value:'2',display:'2 - High'},
    {name:'short_description',value:'Printer'},{name:'sys_id',value:ids.record}]);
});
test('values: a hidden field is missing, also the sys_id',async()=>{
  const {instance,load}=record();
  instance.hidden.add('incident.sys_id').add('incident.priority');
  assert.deepEqual((await load()).map(f=>f.name),['__note','description','short_description']);
});
test('values without form types still strip secrets and isolate unreadable fields',async()=>{
  const {instance,load}=record();
  for (const secret of ['not a pair',{value:null,display_value:'x'},{value:'private',display_value:'shown'}]) {
    instance.before=path=>path.includes('/incident/')?reply({result:{secret,odd:null,good:{value:'ok'}}}):undefined;
    assert.deepEqual(await load(),[{name:'good',value:'ok'},{name:'odd',unavailable:true},{name:'secret',hidden:true}]);
  }
});
test('values: denied, missing, changed user and too large show nothing',async()=>{
  for (const [outcome,change] of [
    ['field_unavailable',i=>{ i.denied.add('incident'); }],
    ['field_unavailable',i=>{ i.tables.incident=[]; }],
    ['identity_changed',i=>{ i.user={...i.user,sys_id:ids.other}; }],
    ['not_signed_in',i=>{ i.signedIn=false; }],
    ['too_large',()=>reply({result:{x:{value:'x'.repeat(8<<20),display_value:''}}})],
    ['too_large',()=>({status:504,type:'application/json',body:JSON.stringify({result:{x:{value:'x'.repeat(8<<20),display_value:''}}})})],
    ['invalid_reply',()=>reply({result:{sys_id:{value:ids.other,display_value:ids.other},secret:{value:'s',display_value:'s'}}})],
    ['invalid_reply',()=>reply({result:{sys_id:'not a pair'}})],
    ['invalid_reply',()=>reply({result:{sys_id:{value:null,display_value:'x'}}})],
    ['invalid_reply',()=>reply({result:[]})]]) {
    const {instance,load}=record();
    instance.before=path=>path.includes('/incident/')?change(instance):undefined;
    await assert.rejects(load(),refused(outcome));
  }
});
