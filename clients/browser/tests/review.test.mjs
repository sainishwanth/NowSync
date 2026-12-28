import {beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewPage} from '../dist/provider.js';
import {Chrome} from './chrome.mjs';
import {validReply} from './contract.mjs';
import {Instance,ids,origin} from './instance.mjs';
let remote, browser;
beforeEach(()=>{
  remote=new Instance();browser=globalThis.chrome=new Chrome(remote);browser.granted.add(origin+'/*');browser.tab('/now/nav/ui/home');
  remote.tables.sys_update_set.push({sys_id:work,name:'Other work',state:'in progress',is_default:'false',application:'global','application.name':'Global'});
  remote.tables.sys_update_xml=[
    entry(8,'sys_dictionary_x_acme_app_greeting_text',{action:'DELETE',type:'Dictionary',target_name:'Greeting text',application:'global','application.name':'Global',replace_on_upgrade:'true'}),
    entry(6,script),entry(7,'sys_script_'+ids.other,{type:'Business Rule',target_name:''}),
    elsewhere('a',script),elsewhere('b',script,{update_set:done,'update_set.state':'complete'}),elsewhere('c','sys_script_'+ids.other,{'update_set.state':'ignore'})];
});
const work='d'.repeat(32), done='e'.repeat(32), script='sys_script_include_'+ids.record, dictionary='sys_dictionary_x_acme_app_greeting_text';
const entry=(n,name,more)=>({sys_id:String(n).repeat(32),name,type:'Script Include',target_name:'Greeting',action:'INSERT_OR_UPDATE',table:'',update_set:ids.set,
  'update_set.name':'Greeting work','update_set.state':'in progress','update_set.application':ids.scope,'update_set.application.name':'Acme App',application:ids.scope,'application.name':'Acme App',
  replace_on_upgrade:'false',sys_updated_by:'dev.example',sys_updated_on:'2026-01-02 03:04:05',payload:'secret',...more});
const elsewhere=(n,name,more)=>entry(n,name,{update_set:work,'update_set.name':'Other work','update_set.application':'global','update_set.application.name':'Global',sys_updated_by:'other.example',...more});
const page={origin,updateSetId:ids.set,offset:0,limit:1000}, names=[script,'sys_script_'+ids.other,dictionary];
const acme={id:ids.scope,name:'Acme App'};
const ask=async params=>{
  const result=await reviewPage(params);
  assert.ok(validReply({jsonrpc:'2.0',id:'s1',result},'provider.reviewPage'),'the reply fits the contract');
  return result;
};
const refused=(params,outcome)=>assert.rejects(reviewPage(params),e=>e.outcome===outcome && e.message===outcome);
const answer=(part,result)=>{remote.before=path=>path.includes(part)?{status:200,type:'application/json',body:JSON.stringify({result})}:undefined};
const queries=()=>remote.calls.map(c=>new URL(c,origin)).filter(u=>u.pathname.endsWith('/sys_update_xml'));

test('review: the set and every entry, without the payload',async()=>{
  assert.deepEqual(await ask(page),{origin,updateSetId:ids.set,offset:0,userId:ids.user,access:'present',count:3,
    updateSet:{id:ids.set,name:'Greeting work',state:'in progress',isDefault:false,scope:acme},entries:[
      {id:'6'.repeat(32),name:script,type:'Script Include',targetName:'Greeting',action:'INSERT_OR_UPDATE',scope:acme,replaceOnUpgrade:false,updatedBy:'dev.example',updatedOn:'2026-01-02 03:04:05'},
      {id:'7'.repeat(32),name:'sys_script_'+ids.other,type:'Business Rule',targetName:'',action:'INSERT_OR_UPDATE',scope:acme,replaceOnUpgrade:false,updatedBy:'dev.example',updatedOn:'2026-01-02 03:04:05'},
      {id:'8'.repeat(32),name:dictionary,type:'Dictionary',targetName:'Greeting text',action:'DELETE',scope:{id:'global',name:'Global'},replaceOnUpgrade:true,updatedBy:'dev.example',updatedOn:'2026-01-02 03:04:05'}]});
  assert.ok(!remote.calls.some(c=>/payload|^[A-Z]+ /.test(c)),'only GETs, and no payload');
  assert.deepEqual(remote.calls.map(c=>new URL(c,origin).pathname.split('/').slice(3,5).join('/')),
    ['table/sys_user','table/sys_update_set','stats/sys_update_xml','table/sys_update_xml','table/sys_user']);
});
test('review: a later page does not read the set again',async()=>{
  const got=await ask({...page,offset:1,limit:1});
  assert.deepEqual([got.count,got.updateSet,got.entries.map(e=>e.id)],[3,undefined,['7'.repeat(32)]]);
  assert.ok(!remote.calls.some(c=>c.includes('/sys_update_set/')));
});
test('review: hidden rows are counted, hidden fields are left out',async()=>{
  remote.withheld.add('6'.repeat(32));
  for (const field of ['name','action','application','sys_updated_by','replace_on_upgrade']) remote.hidden.add('sys_update_xml.'+field);
  const got=await ask(page);
  assert.equal(got.count,3);
  assert.deepEqual(got.entries[0],{id:'7'.repeat(32),type:'Business Rule',targetName:'',updatedOn:'2026-01-02 03:04:05'});
  assert.equal(got.entries.length,2);
  // Without the set in the row, nothing proves that the entry belongs to it.
  remote.hidden.add('sys_update_xml.update_set');
  assert.deepEqual([(await ask(page)).count,(await ask(page)).entries],[3,[]]);
});
const only=reply=>{remote.before=path=>path.includes('/table/sys_update_xml')?reply:undefined};
for (const [what,more] of [['the list',{}],['a later page',{offset:2}],['the overlaps',{names}]]) for (const empty of [false,true])
  test(`review: a refused table is denied, not ${empty?'empty':'hidden'}: ${what}`,async()=>{
    // The count can still be there: the instance does not filter it.
    if (empty) remote.tables.sys_update_xml=[];
    only({status:403,type:'application/json',body:'{}'});
    const got=await ask({...page,...more});
    assert.deepEqual([got.access,got.count,got.entries],['denied',0,[]]);
    // A missing table or page says nothing about the entries.
    only({status:404,type:'application/json',body:'{"error":{"message":"No Record found"},"status":"failure"}'});
    await refused({...page,...more},'instance_unavailable');
  });
test('review: a count that is missing is no answer',async()=>{
  remote.before=path=>path.includes('/stats/')?{status:404,type:'application/json',body:'{}'}:undefined;
  await refused(page,'instance_unavailable');
});
test('review: a list with a total and no rows is hidden, not empty',async()=>{
  for (const row of remote.tables.sys_update_xml) remote.withheld.add(row.sys_id);
  const got=await ask(page);
  assert.deepEqual([got.access,got.count,got.entries],['present',3,[]]);
});
test('review: a refused table and an unreadable set differ',async()=>{
  remote.denied.add('sys_update_xml');
  assert.deepEqual([(await ask(page)).access,(await ask(page)).count],['denied',0]);
  remote.denied.clear();remote.denied.add('sys_update_set');
  assert.equal((await ask(page)).updateSet,undefined);
  remote.denied.clear();remote.tables.sys_update_set=[];
  assert.equal((await ask(page)).updateSet,undefined);
});
// Without a current set, the service asks for the entries of no set, to learn whether the user may read sets at all.
const nobody={...page,updateSetId:'0'.repeat(32)};
for (const [name,deny,access] of [
  ['nothing is refused',()=>{},'present'],['only the sets are refused',()=>remote.denied.add('sys_update_set'),'denied'],
  ['only the entries and their count are refused',()=>remote.denied.add('sys_update_xml'),'denied'],
  ['only the entries are refused',()=>only({status:403,type:'application/json',body:'{}'}),'denied'],
  ['both are refused',()=>{remote.denied.add('sys_update_set');remote.denied.add('sys_update_xml');},'denied'],
]) test('review of no set: '+name,async()=>{
  deny();
  const got=await ask(nobody);
  assert.deepEqual([got.access,got.count,got.entries,got.updateSet],[access,0,[],undefined]);
});
test('review: a refused set does not hide the entries that the instance counts',async()=>{
  remote.denied.add('sys_update_set');
  assert.deepEqual([(await ask(page)).access,(await ask(page)).entries.length],['present',3]);
  for (const row of remote.tables.sys_update_xml) remote.withheld.add(row.sys_id);
  assert.deepEqual([(await ask(page)).access,(await ask(page)).count],['present',3]);
});
test('review: hidden facts of the set are left out, not guessed',async()=>{
  for (const field of ['name','state','is_default','application']) remote.hidden.add('sys_update_set.'+field);
  assert.deepEqual((await ask(page)).updateSet,{id:ids.set});
});
test('review: hostile text stays as it is, but always fits into a message',async()=>{
  remote.tables.sys_update_xml=[entry(6,'x\u001b[2K\nfake',{target_name:'a\ud800b',sys_updated_on:'yesterday',application:'../x'})];
  const [got]=(await ask(page)).entries;
  assert.deepEqual([got.name,got.targetName,got.updatedOn,got.scope],['x\u001b[2K\nfake','a\ufffdb',undefined,undefined]);
});
test('review: an instance that ignores the set is not trusted',async()=>{
  remote.ignored.add('update_set');
  await refused(page,'instance_unavailable');
});
test('review: one failing page, a bad count, too many rows and a changed user are refused',async()=>{
  remote.broken={table:'sys_update_xml',offset:1};
  assert.equal((await ask({...page,limit:1})).entries.length,1);
  await refused({...page,offset:1,limit:1},'instance_unavailable');
  remote.broken=undefined;
  for (const result of [{},{stats:{count:'many'}},{stats:{count:'9999999999'}}]) {
    answer('/stats/sys_update_xml',result);
    await refused(page,'instance_unavailable');
  }
  answer('/table/sys_update_xml',[entry(6,script),entry(7,script)]);
  await refused({...page,limit:1},'instance_unavailable');
  for (const result of [{},[null],[entry('x',script)]]) {
    answer('/table/sys_update_xml',result);
    await refused(page,'instance_unavailable');
  }
  remote.before=path=>{if (path.includes('/table/sys_update_xml')) remote.user={sys_id:ids.other,name:'Other'}};
  await refused(page,'identity_changed');
  remote.before=()=>{};remote.signedIn=false;
  await refused(page,'not_signed_in');
});

test('review with names: the same names in other sets in progress',async()=>{
  assert.deepEqual(await ask({...page,limit:200,names}),{origin,updateSetId:ids.set,offset:0,userId:ids.user,access:'present',count:1,entries:[
    {id:'a'.repeat(32),name:script,type:'Script Include',targetName:'Greeting',action:'INSERT_OR_UPDATE',scope:acme,replaceOnUpgrade:false,updatedBy:'other.example',updatedOn:'2026-01-02 03:04:05',
      updateSet:{id:work,name:'Other work',state:'in progress',scope:{id:'global',name:'Global'}}}]});
  const query=`nameIN${names}^update_set!=${ids.set}^update_set.state=in progress`;
  assert.deepEqual(queries().map(u=>u.searchParams.get('sysparm_query')),[query,query+'^ORDERBYsys_id']);
  // Every field of the condition is requested, so that each row can be checked.
  for (const field of ['name','update_set','update_set.state']) assert.ok(queries()[1].searchParams.get('sysparm_fields').split(',').includes(field),field);
  assert.ok(!remote.calls.some(c=>/payload|^[A-Z]+ /.test(c)));
});
for (const field of ['name','update_set','update_set.state']) test('review with names: an instance that ignores '+field+' is not trusted',async()=>{
  remote.tables.sys_update_xml.push(elsewhere('f','sys_ui_page_'+ids.other));
  remote.ignored.add(field);
  await refused({...page,names},'instance_unavailable');
});
test('review with names: rows and sets that are not shown are only counted',async()=>{
  remote.withheld.add('a'.repeat(32));
  assert.deepEqual([(await ask({...page,names})).count,(await ask({...page,names})).entries],[1,[]]);
  remote.withheld.clear();
  // An unreadable state can be missing or empty. Neither proves that the set is in progress.
  for (const state of [undefined,'']) {
    answer('/table/sys_update_xml',[elsewhere('a',script,{'update_set.state':state})]);
    assert.deepEqual([(await ask({...page,names})).count,(await ask({...page,names})).entries],[1,[]]);
  }
  remote.before=()=>{};remote.hidden.add('sys_update_xml.update_set.name');
  assert.deepEqual((await ask({...page,names})).entries[0].updateSet,{id:work,state:'in progress',scope:{id:'global',name:'Global'}});
});
test('review with names: a name in other letters is another name',async()=>{
  answer('/table/sys_update_xml',[elsewhere('a',script.toUpperCase())]);
  // The count stays that of the instance. The service has to know which of its rows were left out for this reason.
  const {count,otherCase,entries}=await ask({...page,names});
  assert.deepEqual([count,otherCase,entries],[1,1,[]]);
});
test('review with names: a name in other letters uses up a place in a full page',async()=>{
  remote.tables.sys_update_xml=Array.from({length:201},(_,i)=>elsewhere('a',i?'foo':'FOO',{sys_id:i.toString(16).padStart(32,'0')}));
  remote.ignored.add('name'); // the fake compares letters exactly, an instance does not
  const {count,otherCase,entries}=await ask({...page,limit:200,names:['foo']});
  assert.deepEqual([count,otherCase,entries.length],[201,1,199]);
});
test('review with names: an entry without any set is not trusted',async()=>{
  answer('/table/sys_update_xml',[elsewhere('a',script,{update_set:'','update_set.state':''})]);
  await refused({...page,names},'instance_unavailable');
});
