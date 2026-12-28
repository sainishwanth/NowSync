import {beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {capture,identity,names as list,read,scope,update,updates} from '../dist/provider.js';
import {Chrome} from './chrome.mjs';
import {Instance,ids,origin} from './instance.mjs';
let remote, browser;
beforeEach(()=>{remote=new Instance();browser=globalThis.chrome=new Chrome(remote);browser.granted.add(origin+'/*');browser.tab('/now/nav/ui/home')});
const ask={origin,table:'sys_script_include',recordId:ids.record,fields:['script']};
const refused=async(promise,outcome)=>assert.rejects(promise,e=>{
  assert.equal(e.outcome,outcome);assert.equal(e.message,outcome);return true;
});
const html={status:200,type:'text/html;charset=UTF-8',body:'<html>secret login'};

test('identity: user, session scope, update set and production hint',async()=>{
  assert.deepEqual(await identity(origin),{origin,user:{id:ids.user,name:'Dev Example'},scope:{id:ids.scope,name:'Acme App'},
    updateSet:{id:ids.set,name:'Greeting work',state:'in progress',isDefault:false},production:false});
  const api='/api/now/table/', raw='&sysparm_display_value=false&sysparm_exclude_reference_link=true';
  assert.deepEqual(remote.calls.map(decodeURIComponent).toSorted(),[
    api+'sys_properties?sysparm_query=name=glide.installation.production&sysparm_limit=2&sysparm_fields=value'+raw,
    api+'sys_scope/'+ids.scope+'?sysparm_fields=sys_id,name'+raw,
    api+'sys_update_set/'+ids.set+'?sysparm_fields=sys_id,name,state,is_default,application'+raw,
    api+'sys_user?sysparm_query=sys_id=javascript:gs.getUserID()&sysparm_limit=2&sysparm_fields=sys_id,name,user_name'+raw,
    api+`sys_user_preference?sysparm_query=user=${ids.user}^nameINsys_update_set,apps.current_app&sysparm_limit=10&sysparm_fields=user,name,value`+raw,
  ]);
});
test('identity: a renamed default update set is still the default one',async()=>{
  Object.assign(remote.tables.sys_update_set[0],{name:'Default (Acme)',is_default:'true'});
  assert.deepEqual((await identity(origin)).updateSet,{id:ids.set,name:'Default (Acme)',state:'in progress',isDefault:true});
});
test('identity: an unreadable default flag is left out, not guessed',async()=>{
  const known={id:ids.set,name:'Greeting work',state:'in progress'};
  for (const value of ['','1',null]) {
    remote.tables.sys_update_set[0].is_default=value;
    assert.deepEqual((await identity(origin)).updateSet,known);
  }
  remote.hidden.add('sys_update_set.is_default');
  assert.deepEqual((await identity(origin)).updateSet,known);
});
// The last check before a push needs the application of the set. The service holds the push at the review when no scope comes with a set.
test('identity: the preference does not stand in for a hidden, empty or invalid set application',async()=>{
  for (const application of [undefined,'','invalid']) {
    remote.tables.sys_update_set[0].application=application;
    const got=await identity(origin);
    assert.deepEqual([got.updateSet?.id,got.scope],[ids.set,undefined]);
  }
});

test('identity: the set wins over a stale application preference without picker access',async()=>{
  remote.denied.add('concoursepicker');
  remote.tables.sys_user_preference[1].value='global';
  assert.deepEqual((await identity(origin)).scope,{id:ids.scope,name:'Acme App'});
  remote.denied.add('sys_update_set');
  assert.deepEqual((await identity(origin)).scope,{id:'global',name:'Global'});
});
test('identity: the global scope needs no lookup',async()=>{
  remote.tables.sys_update_set[0].application='global';
  remote.tables.sys_user_preference[1].value='global';
  assert.deepEqual((await identity(origin)).scope,{id:'global',name:'Global'});
  assert.ok(!remote.calls.some(c=>c.includes('/sys_scope/')));
});
test('identity: without a readable set, a user who never chose an application works in global',async()=>{
  remote.denied.add('sys_update_set');
  remote.tables.sys_user_preference=remote.tables.sys_user_preference.filter(p=>p.name!=='apps.current_app');
  assert.deepEqual((await identity(origin)).scope,{id:'global',name:'Global'});
  remote.tables.sys_user_preference.push({name:'apps.current_app',value:'',user:ids.user});
  assert.equal((await identity(origin)).scope,undefined);
});
for (const [name,change] of [
  ['no preferences',()=>{remote.tables.sys_user_preference=[]}],
  ['preferences refused',()=>remote.denied.add('sys_user_preference')],
  ['records gone',()=>{remote.tables.sys_update_set=[];remote.tables.sys_scope=[]}],
  ['names hidden',()=>{remote.hidden.add('sys_update_set.name');remote.hidden.add('sys_scope.name')}],
  ['not a sys_id',()=>{for (const p of remote.tables.sys_user_preference) p.value='../x'}],
  ['two different values',()=>remote.tables.sys_user_preference.push(...['sys_update_set','apps.current_app'].map(name=>({name,value:ids.other,user:ids.user})))],
]) test('identity: unknown context is left out: '+name,async()=>{
  change();
  assert.deepEqual(await identity(origin),{origin,user:{id:ids.user,name:'Dev Example'},production:false});
});
for (const [name,change] of [
  ['only of another user',()=>{remote.tables.sys_user_preference=[{user:ids.other,name:'sys_update_set',value:ids.set},{user:ids.other,name:'apps.current_app',value:ids.scope}]}],
  ['of this user and of another one',()=>{}],
]) test('identity: when the instance ignores the user, preferences are not used: '+name,async()=>{
  remote.ignored.add('user');
  change();
  assert.deepEqual(await identity(origin),{origin,user:{id:ids.user,name:'Dev Example'},production:false});
});
test('identity: when the instance ignores the names, preferences are not used',async()=>{
  remote.ignored.add('name');
  remote.tables.sys_user_preference.push({name:'rowcount',value:'20',user:ids.user});
  const got=await identity(origin);
  assert.deepEqual([got.updateSet,got.scope],[undefined,undefined]);
});
test('identity: preferences without a visible owner are not used',async()=>{
  remote.hidden.add('sys_user_preference.user');
  const got=await identity(origin);
  assert.deepEqual([got.updateSet,got.scope],[undefined,undefined]);
});
// The scope preference is read together with the set. When it is odd, the set is read once more alone.
const combined=(rows,alone)=>{remote.before=path=>{
  const query=new URL(path,origin).searchParams.get('sysparm_query'), result=query?.includes('^nameIN')?rows:query?.includes('^name=sys_update_set')?alone:undefined;
  return result && {status:200,type:'application/json',body:JSON.stringify({result})};
}};
const preferenceReads=()=>remote.calls.filter(c=>c.includes('/sys_user_preference?')).map(c=>new URL(c,origin).searchParams.get('sysparm_query'));
for (const [name,row] of [
  ['its name in other letters',{user:ids.user,name:'Apps.Current_App',value:'global'}],['no visible name',{user:ids.user,value:'global'}],
  ['no visible owner',{name:'apps.current_app',value:'global'}],['another owner',{user:ids.other,name:'apps.current_app',value:'global'}],
]) test('identity: an odd scope preference does not hide the current set: '+name,async()=>{
  combined([remote.tables.sys_user_preference[0],row]);
  const got=await identity(origin);
  assert.deepEqual([got.updateSet?.id,got.scope],[ids.set,{id:ids.scope,name:'Acme App'}]);
  assert.deepEqual(preferenceReads(),[`user=${ids.user}^nameINsys_update_set,apps.current_app`,`user=${ids.user}^name=sys_update_set`]);
  // Without the application of the set nothing says which scope it is, not even that it is global.
  remote.hidden.add('sys_update_set.application');
  const unknown=await identity(origin);
  assert.deepEqual([unknown.updateSet?.id,unknown.scope],[ids.set,undefined]);
});
for (const [name,rows] of [
  ['no visible owner',[{name:'sys_update_set',value:ids.set}]],['another owner',[{user:ids.other,name:'sys_update_set',value:ids.set}]],
  ['a name in other letters',[{user:ids.user,name:'Sys_Update_Set',value:ids.set}]],
  ['a good row and one of another user',[ids.user,ids.other].map(user=>({user,name:'sys_update_set',value:ids.set}))],
  ['two values',[ids.set,ids.other].map(value=>({user:ids.user,name:'sys_update_set',value}))],
]) test('identity: the set that is read alone needs the same proof: '+name,async()=>{
  combined([...rows,{user:ids.user,name:'Apps.Current_App',value:ids.scope}],rows);
  const got=await identity(origin);
  assert.deepEqual([got.updateSet,got.scope],[undefined,undefined]);
  assert.equal(preferenceReads().length,2);
});
test('identity: a failed read of the preferences is not repeated',async()=>{
  remote.before=path=>path.includes('/sys_user_preference?')?{status:500,type:'text/plain',body:'no'}:undefined;
  assert.equal((await identity(origin)).updateSet,undefined);
  assert.equal(preferenceReads().length,1);
});
test('identity: a user without a readable name keeps the login name, then the ID',async()=>{
  remote.hidden.add('sys_user.name');
  assert.equal((await identity(origin)).user.name,'dev.example');
  remote.user.user_name='bad\u202ename';
  assert.equal((await identity(origin)).user.name,ids.user);
});
for (const [host,property,production] of [
  ['dev12345','true',false],['dev123','true',true],['acmedev12345','true',true],['dev12345-acme','true',true],
  ['acmedev','true',true],['acme','false',false],['acmedev',undefined,false],['dev12345',undefined,false],['acme-test2',undefined,false],
  ['acmeuat',undefined,false],['acme',undefined,true],['contest',undefined,true],['devices',undefined,true],['acmedev','maybe',false],
]) test(`identity: production is ${production} for ${host} with property ${property}`,async()=>{
  const at=`https://${host}.service-now.com`;
  browser.granted.add(at+'/*');
  browser.tab(at+'/');
  remote.tables.sys_properties=property?[{name:'glide.installation.production',value:property}]:[];
  assert.equal((await identity(at)).production,production);
});
test('identity: another domain works and counts as production unless the property denies it',async()=>{
  const at='https://dev.acme.example';
  browser.granted.add(at+'/*');
  browser.tab(at+'/');
  assert.equal((await identity(at)).production,false);
  remote.tables.sys_properties=[];
  assert.equal((await identity(at)).production,true);
});
for (const [name,reply] of [
  ['a timeout',{timeout:true}],['a server error',{status:500,type:'application/json',body:'{"error":{"message":"secret"}}'}],
  ['too many requests',{status:429,type:'text/plain',body:'secret'}],['an error in a good reply',{status:200,type:'application/json',body:'{"error":{"message":"secret"},"status":"failure"}'}],
  ['a reply without a list',{status:200,type:'application/json',body:'{"result":{}}'}],
]) test('identity: an instance counts as production when its property cannot be read: '+name,async()=>{
  remote.before=path=>path.includes('/sys_properties?')?reply:undefined;
  assert.equal((await identity(origin)).production,true);
});
test('identity: the name decides when the property is refused or not there',async()=>{
  remote.denied.add('sys_properties');
  assert.equal((await identity(origin)).production,false);
  remote.denied.clear();remote.tables.sys_properties=[];
  assert.equal((await identity(origin)).production,false);
});
for (const [name,reply] of [['401',undefined],['a login page',html],['a redirect',{redirect:true}]])
  test('not signed in: '+name,async()=>{
    if (reply) remote.before=()=>reply; else remote.signedIn=false;
    await refused(identity(origin),'not_signed_in');
    await refused(read(ask),'not_signed_in');
  });
test('the user must be certain',async()=>{
  const many=JSON.stringify({result:[{sys_id:ids.user,name:'A'},{sys_id:ids.other,name:'B'}]});
  for (const body of [many,'{"result":[]}','{"result":[{"name":"A"}]}','{"result":{}}','null','no json']) {
    remote.before=path=>path.includes('/sys_user?')?{status:200,type:'application/json',body}:undefined;
    await refused(identity(origin),'instance_unavailable');
  }
});

test('read: the exact stored text with its evidence',async()=>{
  assert.deepEqual(await read(ask),{origin,table:'sys_script_include',recordId:ids.record,userId:ids.user,name:'Greeting',revision:'7',
    updatedOn:'2026-01-02 03:04:05',updatedBy:'dev.example',scope:{id:ids.scope,name:'x_acme_app'},
    fields:[{field:'script',access:'present',text:'// saved\r\nvar λ = "<b>";'}]});
  // The user is read before and after the record.
  assert.deepEqual(remote.calls.map(c=>new URL(c,origin).pathname.split('/')[4]),['sys_user','sys_script_include','sys_user']);
  assert.equal(decodeURIComponent(remote.calls[1]),'/api/now/table/sys_script_include/'+ids.record+
    '?sysparm_fields=sys_id,name,script,sys_scope,sys_scope.scope,sys_mod_count,sys_updated_on,sys_updated_by&sysparm_display_value=false&sysparm_exclude_reference_link=true');
});
test('read: an empty script is present',async()=>{
  remote.record.script='';
  assert.deepEqual((await read(ask)).fields,[{field:'script',access:'present',text:''}]);
});
test('read: missing, hidden and denied differ',async()=>{
  const access=async()=>(await read(ask)).fields;
  remote.hidden.add('sys_script_include.script');
  assert.deepEqual(await access(),[{field:'script',access:'hidden'}]);
  remote.denied.add('sys_script_include');
  assert.deepEqual(await access(),[{field:'script',access:'denied'}]);
  remote.denied.clear();remote.tables.sys_script_include=[];
  assert.deepEqual(await access(),[{field:'script',access:'missing'}]);
  // Some releases answer 200 with the error.
  remote.before=path=>path.includes('/sys_script_include/')?{status:200,type:'application/json',body:'{"error":{"message":"No Record found"},"status":"failure"}'}:undefined;
  assert.deepEqual(await access(),[{field:'script',access:'missing'}]);
});
test('read: optional evidence that is unreadable or malformed is left out',async()=>{
  Object.assign(remote.record,{name:'',sys_updated_on:'yesterday',sys_updated_by:'a\nb','sys_scope.scope':''});
  assert.deepEqual(Object.keys(await read(ask)).toSorted(),['fields','origin','recordId','revision','table','userId']);
});
for (const [name,result] of [
  ['another record',{sys_id:ids.other,script:'secret',sys_mod_count:'7'}],['no revision',{sys_id:ids.record,script:'secret'}],
  ['a revision that is no number',{sys_id:ids.record,script:'secret',sys_mod_count:'x'}],['no text',{sys_id:ids.record,script:{value:'secret'},sys_mod_count:'7'}],
  ['a list',[{sys_id:ids.record,script:'secret',sys_mod_count:'7'}]],['text that is not Unicode',{sys_id:ids.record,script:'\ud800',sys_mod_count:'7'}],
]) test('read: refuses '+name,async()=>{
  remote.before=path=>path.includes('/sys_script_include/')?{status:200,type:'application/json',body:JSON.stringify({result})}:undefined;
  await refused(read(ask),'instance_unavailable');
});
test('read: server errors',async()=>{
  for (const reply of [{status:500,type:'application/json',body:'{"error":{"message":"secret"}}'},{status:429,type:'text/plain',body:'secret'},{status:503,type:'text/html',body:'secret'},{status:404,type:'text/html',body:'secret'}]) {
    remote.before=path=>path.includes('/sys_script_include/')?reply:undefined;
    await refused(read(ask),'instance_unavailable');
  }
});
test('read: too large',async()=>{
  remote.record.script='x'.repeat(8<<20);
  await refused(read(ask),'too_large');
});
test('read: the user changed meanwhile',async()=>{
  remote.before=path=>{if (path.includes('/sys_script_include/')) remote.user={sys_id:ids.other,name:'Other'}};
  await refused(read(ask),'identity_changed');
});

test('no usable tab',async()=>{
  browser.open=[];
  await refused(read(ask),'tab_unavailable');
  browser.tab('/',{discarded:true});browser.tab('/',{frozen:true});browser.tab('https://example.net/');
  await refused(read(ask),'tab_unavailable');
  assert.equal(remote.calls.length,0);
});
test('a tab that does not react is skipped',async()=>{
  browser.open=[];
  browser.tab('/',{hung:true,active:true});browser.tab('/now/workspace');
  assert.equal((await read(ask)).userId,ids.user);
});
test('a tab with an old session is skipped when another one is signed in',async()=>{
  browser.open=[];
  browser.tab('/',{g_ck:'old',active:true});browser.tab('/now/workspace');
  assert.equal((await read(ask)).userId,ids.user);
});
test('navigation during the read starts it again in the new page',async()=>{
  let moved=false;
  remote.before=path=>{if (!moved && path.includes('/sys_script_include/')) {moved=true;browser.open[0].document='next'}};
  assert.equal((await read(ask)).fields[0].access,'present');
});
test('a reply that the page changed is not trusted',async()=>{
  browser.scripting.executeScript=async i=>i.args?[{documentId:'d1',result:{kind:'reply',status:'200',type:null,body:{}}}]:[{documentId:'d1',result:origin}];
  await refused(read(ask),'instance_unavailable');
});
test('a page cannot bypass the response byte limit',async()=>{
  browser.scripting.executeScript=async i=>i.args?[{result:{kind:'reply',status:200,type:'application/json',
    body:' '.repeat(8<<20)+'{}'}}]:[{documentId:'d1',result:origin}];
  await refused(identity(origin),'too_large');
});
const change={origin,table:'sys_script_include',recordId:ids.record,field:'script',text:'next\r\n',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op'};
test('update: one PATCH when the revision still matches, and no second try',async()=>{
  assert.deepEqual(await update(change),{origin,table:'sys_script_include',recordId:ids.record,revision:'8',updatedOn:'2026-01-02 03:05:06',updatedBy:'dev.example'});
  const patches=remote.calls.filter(c=>String(c).startsWith('PATCH'));
  assert.deepEqual(patches,[`PATCH /api/now/table/sys_script_include/${ids.record} ${JSON.stringify({script:'next\r\n'})}`]);
  assert.equal(remote.record.script,'next\r\n');
});
test('update: a different revision or user is refused before anything is sent',async()=>{
  await refused(update({...change,revision:'6'}),'update_rejected');
  await refused(update({...change,userId:ids.other}),'update_rejected');
  assert.equal(remote.calls.some(c=>String(c).startsWith('PATCH')),false);
});
test('update: a lost reply after the PATCH is not described as a refusal',async()=>{
  remote.before=(path,method)=>method==='PATCH'?{status:500,type:'text/plain',body:'no'}:undefined;
  await refused(update(change),'instance_unavailable');
  assert.equal(remote.calls.filter(c=>String(c).startsWith('PATCH')).length,1);
});
test('update: a page change after the PATCH is not sent again',async()=>{
  browser.tab(origin+'/');
  remote.before=(path,method)=>{ if (method==='PATCH') for (const tab of browser.open) tab.document='moved'; };
  await refused(update(change),'instance_unavailable');
  assert.equal(remote.calls.filter(c=>String(c).startsWith('PATCH')).length,1);
});
test('update: another update set is refused before anything is sent',async()=>{
  remote.tables.sys_user_preference.find(p=>p.name==='sys_update_set' && p.user===ids.user).value=ids.other;
  await refused(update(change),'update_rejected');
  assert.equal(remote.calls.some(c=>String(c).startsWith('PATCH')),false);
});
test('update: the current set of another user is no permission to send',async()=>{
  remote.tables.sys_user_preference=[{user:ids.other,name:'sys_update_set',value:ids.set}];
  remote.ignored.add('user');
  await refused(update(change),'update_rejected');
  remote.ignored.clear();remote.tables.sys_user_preference[0].user=ids.user;remote.hidden.add('sys_user_preference.user');
  await refused(update(change),'update_rejected');
  assert.equal(remote.calls.some(c=>String(c).startsWith('PATCH')),false);
});
for (const [name,alter] of [
  ['the default set under another name',()=>Object.assign(remote.tables.sys_update_set[0],{name:'Default (Acme)',is_default:'true'})],
  ['a set named Default',()=>{remote.tables.sys_update_set[0].name=' default ';}],
  ['a set without a readable flag',()=>remote.hidden.add('sys_update_set.is_default')],
  ['a set that cannot be read',()=>remote.denied.add('sys_update_set')],
]) test('update: '+name+' is refused before anything is sent',async()=>{
  alter();
  await refused(update(change),'update_rejected');
  assert.equal(remote.calls.some(c=>String(c).startsWith('PATCH')),false);
});
const scoped=()=>{
  remote.tables.sys_metadata=[...['sys_script_include','sys_script_include','sys_ui_page',''].map(sys_class_name=>({sys_class_name,sys_scope:ids.scope})),
    {sys_class_name:'sys_script',sys_scope:'global'}];
  remote.tables.sys_script_include=[ids.other,ids.record].map(sys_id=>({sys_id,name:'Greeting',sys_class_name:'sys_script_include',sys_scope:ids.scope}));
};
const page={origin,table:'sys_script_include',scopeId:ids.scope,offset:0,limit:1000};
test('scope: the tables of one scope with their number of records',async()=>{
  scoped();
  assert.deepEqual(await scope({origin,scope:'x_acme_app'}),{origin,userId:ids.user,access:'present',scope:{id:ids.scope,name:'x_acme_app'},
    tables:[{table:'sys_script_include',count:2},{table:'sys_ui_page',count:1}]});
  assert.ok(remote.calls.map(decodeURIComponent).includes('/api/now/stats/sys_metadata?sysparm_query=sys_scope='+ids.scope+'&sysparm_count=true&sysparm_group_by=sys_class_name'));
  assert.deepEqual((await scope({origin,scope:'global'})).tables,[{table:'sys_script',count:1}]);
});
test('scope: missing and denied differ',async()=>{
  scoped();
  assert.deepEqual(await scope({origin,scope:'x_acme_typo'}),{origin,userId:ids.user,access:'missing',tables:[]});
  remote.denied.add('sys_metadata');
  assert.equal((await scope({origin,scope:'global'})).access,'denied');
  remote.denied.add('sys_scope');
  assert.equal((await scope({origin,scope:'x_acme_app'})).access,'denied');
});
test('scope: an instance that ignored the condition is not trusted',async()=>{
  remote.before=path=>path.includes('/sys_scope?')?{status:200,type:'application/json',body:JSON.stringify({result:[{sys_id:ids.other,scope:'x_acme_other'}]})}:undefined;
  await refused(scope({origin,scope:'x_acme_app'}),'instance_unavailable');
});
test('list: one page of names, in a stable order and without the text',async()=>{
  scoped();
  assert.deepEqual(await list(page),{origin,table:'sys_script_include',scopeId:ids.scope,offset:0,userId:ids.user,access:'present',
    records:[{id:ids.record,name:'Greeting'},{id:ids.other,name:'Greeting'}]});
  assert.deepEqual((await list({...page,offset:1,limit:1})).records,[{id:ids.other,name:'Greeting'}]);
  assert.ok(!remote.calls.some(c=>/fields=[^&]*script/.test(decodeURIComponent(c).split('?')[1])));
  remote.denied.add('sys_script_include');
  assert.equal((await list(page)).access,'denied');
});
test('list: a record of another scope or class is not trusted',async()=>{
  for (const change of [{sys_scope:'global'},{sys_class_name:'sys_script'},{sys_id:'x'}]) {
    scoped();
    remote.before=path=>path.includes('/sys_script_include?')?{status:200,type:'application/json',body:JSON.stringify({result:[{...remote.record,...change}]})}:undefined;
    await refused(list(page),'instance_unavailable');
  }
});
test('scope and list: the user changed meanwhile',async()=>{
  scoped();
  remote.before=path=>{if (/sys_metadata|sys_script_include/.test(path)) remote.user={sys_id:remote.user.sys_id===ids.user?ids.other:ids.user,name:'Other'}};
  await refused(scope({origin,scope:'global'}),'identity_changed');
  await refused(list(page),'identity_changed');
});
const entry=(n,name,more)=>({sys_id:String(n).repeat(32),name,target_name:'Greeting',update_set:ids.set,payload:'secret',...more});
const changes=()=>{remote.tables.sys_update_xml=[
  entry(8,'sys_dictionary_x_acme_app_greeting_text'),entry(7,'x_acme_app_greeting_'+ids.other,{target_name:''}),entry(6,'sys_script_include_'+ids.record),
  entry(9,'sys_script_'+ids.record,{update_set:ids.other})]};
const part={origin,updateSetId:ids.set,offset:0,limit:1000};
const seen=async()=>{const {access,count,entries}=await updates(part);return {access,count,entries}};
test('updates: the records of one update set, without their payload',async()=>{
  changes();
  assert.deepEqual(await updates(part),{origin,updateSetId:ids.set,offset:0,userId:ids.user,access:'present',count:3,entries:[
    {id:'6'.repeat(32),table:'sys_script_include',recordId:ids.record,name:'Greeting'},
    {id:'7'.repeat(32),table:'x_acme_app_greeting',recordId:ids.other},{id:'8'.repeat(32)}]});
  assert.deepEqual((await updates({...part,offset:1,limit:1})).entries.map(e=>e.id),['7'.repeat(32)]);
  assert.ok(!remote.calls.some(c=>/payload|^[A-Z]+ /.test(c)),'only GETs, and no payload');
});
test('updates: what the user may not read is counted but not described',async()=>{
  changes();remote.hidden.add('sys_update_xml.name');
  assert.deepEqual(await seen(),{access:'present',count:3,entries:[]});
  remote.hidden.clear();
  remote.denied.add('sys_update_xml');
  assert.deepEqual(await seen(),{access:'denied',count:0,entries:[]});
});
for (const empty of [true,false]) for (const offset of [0,2]) test(`updates: a refused table is denied, not ${empty?'empty':'hidden'}: page at ${offset}`,async()=>{
  // The count can still be there: the instance does not filter it.
  changes();
  if (empty) remote.tables.sys_update_xml=[];
  const only=reply=>{remote.before=path=>path.includes('/table/sys_update_xml')?reply:undefined};
  only({status:403,type:'application/json',body:'{}'});
  const {access,count,entries}=await updates({...part,offset});
  assert.deepEqual([access,count,entries],['denied',0,[]]);
  // A missing table or page says nothing about the entries.
  only({status:404,type:'application/json',body:'{"error":{"message":"No Record found"},"status":"failure"}'});
  await refused(updates({...part,offset}),'instance_unavailable');
});
test('updates: a count that is missing is no answer',async()=>{
  remote.before=path=>path.includes('/stats/')?{status:404,type:'application/json',body:'{}'}:undefined;
  await refused(updates(part),'instance_unavailable');
});
test('updates: an entry of another update set, a bad count or a changed user is not trusted',async()=>{
  changes();
  const answer=(part,result)=>{remote.before=path=>path.includes(part)?{status:200,type:'application/json',body:JSON.stringify({result})}:undefined};
  answer('/table/sys_update_xml',[entry(9,'sys_script_'+ids.record,{update_set:ids.other})]);
  await refused(updates(part),'instance_unavailable');
  for (const result of [{},{stats:{count:'many'}},{stats:{count:'9999999999'}}]) {
    answer('/stats/sys_update_xml',result);
    await refused(updates(part),'instance_unavailable');
  }
  remote.before=path=>{if (path.includes('/table/sys_update_xml')) remote.user={sys_id:ids.other,name:'Other'}};
  await refused(updates(part),'identity_changed');
});
test('capture: a refused read is not an empty list',async()=>{
  remote.denied.add('sys_update_xml');
  await refused(capture({origin,table:'sys_script_include',recordId:ids.record,updateSetId:ids.set}),'instance_unavailable');
});
test('capture: the entries for this record in the reviewed update set',async()=>{
  remote.tables.sys_update_xml=[{sys_id:ids.other,update_set:ids.set,name:`sys_script_include_${ids.record}`,sys_mod_count:'3',sys_updated_on:'2026-01-02 03:04:05',sys_updated_by:'dev.example'}];
  const got=await capture({origin,table:'sys_script_include',recordId:ids.record,updateSetId:ids.set});
  assert.deepEqual(got.entries,[{id:ids.other,updateSetId:ids.set,revision:'3',updatedOn:'2026-01-02 03:04:05',updatedBy:'dev.example'}]);
  assert.ok(remote.calls.some(c=>decodeURIComponent(c).includes(`name=sys_script_include_${ids.record}`)));
});
