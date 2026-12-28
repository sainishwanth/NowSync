// Edge cases of the switcher: late writes, Disconnect in the middle, access that is missing, odd names, focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {start} from '../dist/background.js';
import {inspect} from '../dist/inspect.js';
import {origin,ids} from './instance.mjs';
import {event} from './chrome.mjs';
import {ask,button,globalSet,list,many,popup,puts,reload,saved,setup,target,type} from './switcher.mjs';

const picker='/api/now/ui/concoursepicker/';
const markerKey='switch:'+origin, undoKey='undo:'+origin, unverifiedKey='unverified:'+origin;
const session=()=>chrome.storage.session.data;
const stored=()=>chrome.storage.local.data.updateSets?.[origin];
const previous={sys_id:ids.set,name:'Greeting work',scope:ids.scope,scopeName:'Acme App'};
const back={id:ids.set,name:'Greeting work',scopeId:ids.scope,scopeName:'Acme App'};
const push={origin,table:'sys_script_include',recordId:ids.record,field:'script',text:'after',revision:'7',userId:ids.user,scopeId:ids.scope,updateSetId:ids.set,operationId:'op1'};
const local={...globalSet,sys_id:'6'.repeat(32),name:'Same scope',application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app'};
const switches=el=>['set-quick','set-list'].flatMap(id=>el[id].all('button')).filter(b=>b.textContent.startsWith('Switch'));
const rowOf=(el,name)=>['set-quick','set-list'].flatMap(id=>el[id].all('li')).find(li=>li.all('b')[0].textContent===name);
const switchTo=(el,name)=>rowOf(el,name).all('button').find(b=>b.textContent.startsWith('Switch'));
const isList=path=>path?.includes?.('/table/sys_update_set?');
// late makes one PUT time out. The returned function lets it reach the instance.
function late(instance,action) {
  let land;
  instance.before=(path,method,body)=>{
    if (method!=='PUT' || !path.endsWith(action)) return;
    instance.before=()=>{};
    land=()=>instance.reply(path,undefined,method,body);
    return {timeout:true};
  };
  return ()=>land();
}
// after runs something when the answer to a matching request is there, before the extension gets it.
function after(matches,run) {
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{
    const answer=await execute(request);
    if (matches(request.args?.[1])) await run();
    return answer;
  };
}

// Late writes

test('the marker of a late push keeps Undo, which comes back when the wait is over',async()=>{
  await setup();
  await ask({do:'switch-set',target});
  await chrome.storage.session.set({[markerKey]:{origin,phase:'push',time:Date.now()}});
  const el=await popup();
  assert.match(el['set-status'].textContent,/not known yet.*Last read: Zulu, Global.*until/);
  assert.equal(button(el,'Undo'),undefined);
  assert.ok(session()[undoKey]);
  await chrome.storage.session.remove(markerKey);
  await reload(el);
  await wait(10);
  assert.ok(button(el,'Undo'));
});

for (const minutes of [0,3]) test(`a late switch that a read ${minutes} minutes later finds in place gets Undo and a recent entry`,async t=>{
  const {instance}=await setup();
  const land=late(instance,'updateset');
  assert.equal((await ask({do:'switch-set',target})).problem,'pending');
  assert.equal(session()[markerKey].previous.setId,ids.set);
  land();
  const now=Date.now()+minutes*60000;
  if (minutes) t.mock.method(Date,'now',()=>now);
  const el=await popup();
  assert.match(el['set-status'].textContent,/^Now in Zulu, Global\. .*Undo returns to Greeting work, Acme App\./);
  assert.doesNotMatch(el['set-status'].textContent,/arrived|interrupted/);
  assert.equal(session()[markerKey],undefined);
  assert.deepEqual(session()[undoKey].previous,previous);
  assert.deepEqual(stored().recent,[saved(globalSet)]);
  await button(el,'Undo').onclick();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
});

test('a switch that never arrived leaves no Undo and no recent entry after the wait',async t=>{
  const {instance}=await setup();
  late(instance,'application');
  await ask({do:'switch-set',target});
  const now=Date.now()+180000;
  t.mock.method(Date,'now',()=>now);
  const el=await popup();
  assert.equal(el['set-status'].textContent,'');
  assert.equal(button(el,'Undo'),undefined);
  assert.equal(stored(),undefined);
  assert.equal(session()[markerKey],undefined);
  assert.equal(switchTo(el,'Zulu').disabled,false);
});

test('while a result is pending the popup shows the last read pair and time, and offers no switch, Undo or Go back',async()=>{
  const {instance}=await setup();
  let el=await popup();
  late(instance,'updateset');
  await switchTo(el,'Zulu').onclick();
  const sent=puts(instance).length;
  for (const reopen of [false,true]) {
    if (reopen) el=await popup();
    // The scope PUT came through, so the last read set is the new Default set of Global.
    assert.equal(el['set-current'].textContent,'Default · Global');
    assert.match(el['set-warning'].textContent,/^Default:/);
    assert.match(el['set-status'].textContent,/not known yet.*Last read: Default, Global.*wait until/);
    assert.deepEqual(el['set-actions'].all('button'),[]);
    for (const text of ['','Greeting']) {
      if (text) await type(el,text);
      assert.ok(switches(el).length);
      assert.ok(switches(el).every(b=>b.disabled));
      for (const b of switches(el)) await b.onclick();
    }
  }
  assert.equal(puts(instance).length,sent);
});

test('Disconnect keeps the marker of an unfinished switch and nothing else, and it still counts after Connect',async()=>{
  const {instance}=await setup();
  late(instance,'application');
  await ask({do:'pin-set',item:saved(globalSet)});
  await ask({do:'switch-set',target});
  await ask({do:'disconnect'});
  assert.deepEqual(Object.keys(session()),[markerKey]);
  assert.equal(stored(),undefined);
  chrome.granted.add(origin+'/*');
  await ask({do:'connect'});
  assert.equal((await ask({do:'switch-set',target})).problem,'pending');
  assert.equal(puts(instance).length,1);
});

// What happened: for 10 minutes a switch marker can explain the current set

// later opens the popup as if the given time had passed since now.
async function later(t,seconds) {
  const now=realNow()+seconds*1000;
  t.mock.restoreAll();
  t.mock.method(Date,'now',()=>now);
  return popup();
}
const realNow=Date.now;
const now=(pair,button)=>new RegExp(`^Now in ${pair}\\. .*${button} returns to Greeting work, Acme App\\.`);

test('a late scope change that lands on another set gets Go back once the wait is over, but no recent entry',async t=>{
  const {instance}=await setup();
  const land=late(instance,'application');
  await ask({do:'switch-set',target});
  land();
  let el=await later(t,30);
  assert.match(el['set-status'].textContent,/not known yet/);
  assert.deepEqual(el['set-actions'].all('button'),[]);
  for (const seconds of [130,140]) {
    el=await later(t,seconds);
    assert.match(el['set-status'].textContent,now('Default, Global','Go back'));
    assert.equal(button(el,'Undo'),undefined);
    assert.equal(session()[markerKey],undefined);
    assert.deepEqual(stored()?.recent ?? [],[]);
  }
  await button(el,'Go back').onclick();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
});

for (const [name,seconds,offered] of [['just before 10 minutes',599,true],['after 10 minutes',600,false]]) {
  test(`a switch marker ${name} ${offered?'still explains the current set':'goes silently, whoever chose the set'}`,async t=>{
    const {instance}=await setup();
    const land=late(instance,'updateset');
    await ask({do:'switch-set',target});
    land();
    const el=await later(t,seconds);
    assert.equal(el['set-current'].textContent,'Zulu · Global');
    if (offered) assert.match(el['set-status'].textContent,now('Zulu, Global','Undo'));
    else assert.equal(el['set-status'].textContent,'');
    assert.equal(Boolean(button(el,'Undo')),offered);
    assert.equal(stored()?.recent?.length ?? 0,offered?1:0);
    assert.equal(session()[markerKey],undefined);
  });
}

for (const [name,chosen] of [['is the one from before the switch',ids.set],['is in a scope that is not the target',ids.other]]) test('nothing is offered if the pair '+name,async t=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  late(instance,'updateset');
  await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}});
  instance.tables.sys_user_preference[0].value=chosen;
  const el=await later(t,130);
  assert.equal(el['set-status'].textContent,'');
  assert.deepEqual(el['set-actions'].all('button'),[]);
  assert.equal(session()[undoKey],undefined);
});

for (const answered of [true,false]) test('a push '+(answered?'with':'without')+' an answer keeps the marker of the switch before it',async t=>{
  const {instance,service}=await setup();
  const land=late(instance,'application');
  await ask({do:'switch-set',target});
  t.mock.method(Date,'now',()=>realNow()+130000);
  if (!answered) instance.before=(_,method)=>method==='PATCH'?{timeout:true}:undefined;
  assert.equal(Boolean((await service.ask('provider.update',push)).result),answered);
  instance.before=()=>{};
  land();
  if (!answered) assert.match((await later(t,140))['set-status'].textContent,/not known yet/);
  const el=await later(t,300);
  assert.match(el['set-status'].textContent,now('Default, Global','Go back'));
  assert.ok(button(el,'Go back'));
  assert.equal(session()[markerKey],undefined);
});

// A write that still runs

// hold keeps every write back until the returned function is called.
function hold() {
  const gate=Promise.withResolvers(), execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{ if (request.args?.length===5) await gate.promise; return execute(request); };
  return gate.resolve;
}
for (const how of ['Refresh','a second popup']) test(how+' during a switch holds the rows, and the old answer changes nothing there',async()=>{
  const {instance}=await setup();
  let el=await popup();
  const release=hold();
  const running=switchTo(el,'Zulu').onclick();
  await wait(10);
  if (how==='Refresh') void el.refresh.onclick();
  else el=await popup();
  await wait(20);
  const check=()=>{
    assert.match(el['set-status'].textContent,/^A switch is still running.*Refresh/);
    assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
    assert.deepEqual(el['set-actions'].all('button'),[]);
  };
  check();
  release();
  await running;
  await wait(20);
  check();
  assert.equal(puts(instance).length,2);
  await reload(el);
  await wait(20);
  assert.equal(el['set-current'].textContent,'Zulu · Global');
  assert.ok(button(el,'Undo'));
  assert.equal(switchTo(el,'Greeting work').disabled,false);
});

test('a popup during a push holds the rows and names the push',async()=>{
  const {service}=await setup();
  const release=hold();
  const running=service.ask('provider.update',push);
  await wait(10);
  const el=await popup();
  assert.match(el['set-status'].textContent,/^A push is still running.*Refresh/);
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  release();
  assert.equal((await running).result.revision,'8');
  await reload(el);
  await wait(20);
  assert.equal(el['set-status'].textContent,'');
  assert.equal(switchTo(el,'Zulu').disabled,false);
});

// Disconnect in the middle of a switch

for (const reconnect of [false,true]) test('Disconnect between the two PUTs stops the second one'+(reconnect?', even after Connect':''),async()=>{
  const {instance}=await setup();
  after(path=>path===picker+'application' && puts(instance).length===1,async()=>{
    await ask({do:'disconnect'});
    if (reconnect) { chrome.granted.add(origin+'/*'); await ask({do:'connect'}); }
  });
  const res=await ask({do:'switch-set',target});
  assert.equal(res.ok,false);
  assert.equal(res.problem,reconnect?'not_connected':'unknown');
  if (reconnect) assert.deepEqual([res.scopeChanged,res.current.setName],[true,'Default']);
  await wait(10);
  assert.equal(puts(instance).length,1);
  assert.equal(session()[markerKey],undefined);
  assert.deepEqual(stored()?.recent ?? [],[]);
  if (!reconnect) assert.deepEqual(session(),{},'no Undo is stored after Disconnect');
});

test('Disconnect while the marker is written stops the request that follows it',async()=>{
  const {instance}=await setup();
  const set=chrome.storage.session.set;
  chrome.storage.session.set=async values=>{
    await set(values);
    if (markerKey in values) await ask({do:'disconnect'});
  };
  const res=await ask({do:'switch-set',target});
  assert.equal(res.problem,'not_connected');
  assert.deepEqual(puts(instance),[]);
  assert.equal(session()[markerKey],undefined);
});

test('nothing is saved after Disconnect: no pin, and no Undo of a switch that finishes later',async()=>{
  const {instance}=await setup();
  after(path=>path===picker+'updateset',()=>ask({do:'disconnect'}));
  await ask({do:'switch-set',target});
  assert.equal(puts(instance).length,2);
  await ask({do:'pin-set',item:saved(globalSet)});
  assert.equal(stored(),undefined);
  assert.equal(session()[undoKey],undefined);
});

test('an Undo that is being saved while Disconnect runs does not stay',async()=>{
  await setup();
  const set=chrome.storage.session.set;
  chrome.storage.session.set=async values=>{
    if (undoKey in values) await ask({do:'disconnect'});
    return set(values);
  };
  assert.equal((await ask({do:'switch-set',target})).ok,true);
  assert.deepEqual(session(),{});
  assert.equal(stored(),undefined);
});

test('site access lost while the worker sleeps clears pins, Undo and the last open result',async()=>{
  const {tab}=await setup();
  await ask({do:'pin-set',item:saved(globalSet)});
  await ask({do:'switch-set',target});
  await ask({do:'open',tabId:tab.id,recordId:ids.record,table:'sys_script_include'});
  assert.ok(session()[origin]);
  chrome.runtime.onMessage=event();
  chrome.permissions.onRemoved=event();
  chrome.granted.clear();
  start();
  await wait(20);
  assert.equal(stored(),undefined);
  assert.deepEqual(session(),{});
});

// The current pair and its warning

for (const isDefault of ['true','false']) test('without picker access the popup shows the pair that the worker read, default '+isDefault,async()=>{
  const {instance,rows}=await setup();
  rows[0].is_default=isDefault;
  instance.denied.add('concoursepicker');
  const el=await popup();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.equal(el['set-warning'].hidden,isDefault==='false');
  assert.match(el['set-warning'].textContent,isDefault==='true'?/will not push/:/^$/);
  assert.match(el['set-note'].textContent,/administrators/);
  assert.equal(button(el,'Undo'),undefined);
  await reload(el);
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.equal(el['set-warning'].hidden,isDefault==='false');
  instance.signedIn=false;
  await reload(el);
  assert.equal(el['set-current'].textContent,'','a later failed read shows nothing old');
});

for (const isDefault of ['true','false']) test('without picker access an unknown result still shows the pair that the worker read, default '+isDefault,async()=>{
  const {instance,rows,service}=await setup();
  instance.before=(_,method)=>method==='PATCH'?{timeout:true}:undefined;
  await service.ask('provider.update',push);
  rows[0].is_default=isDefault;
  instance.denied.add('concoursepicker');
  const el=await popup();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.match(el['set-warning'].textContent,isDefault==='true'?/will not push/:/^$/);
  assert.match(el['set-status'].textContent,/not known yet.*Last read: Greeting work, Acme App.*until/);
  assert.deepEqual(switches(el),[]);
  instance.signedIn=false;
  await el.refresh.onclick();
  await wait(20);
  assert.equal(el['set-current'].textContent,'','nothing old is shown without a new read');
  assert.equal(el['set-warning'].hidden,true);
});

for (const [flag,warning] of [['true',/will not push/],['false',/^$/],['',/unknown/]]) test('a current set without a name that can be shown still gets its warning: '+(flag || 'no flag'),async()=>{
  const {rows}=await setup();
  Object.assign(rows[0],{name:'Rel\u200bease',is_default:flag});
  const el=await popup();
  assert.match(el['set-current'].textContent,/cannot be shown/);
  assert.match(el['set-warning'].textContent,warning);
  assert.equal(el['set-warning'].hidden,flag==='false');
  await type(el,'Zulu');
  assert.match(el['set-warning'].textContent,warning);
  rows[0].is_default='false';
  await reload(el);
  assert.equal(el['set-warning'].hidden,true);
});

test('no warning is shown before the flag has been read, and a cleared search keeps the real one',async()=>{
  const {rows}=await setup();
  rows.push(...many(globalSet));
  const gate=Promise.withResolvers();
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{ if (isList(request.args?.[1])) await gate.promise; return execute(request); };
  let el=await popup();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.equal(el['set-warning'].hidden,true,'nothing is unknown while the list loads');
  gate.resolve();
  await wait(20);
  assert.equal(el['set-warning'].hidden,true);
  chrome.scripting.executeScript=execute;
  rows[0].is_default='true';
  el=await popup();
  assert.match(el['set-warning'].textContent,/^Default:/);
  after(isList,()=>wait(100));
  await type(el,'Zulu',500);
  await type(el,'',300);
  assert.match(el['set-warning'].textContent,/^Default:/);
  await type(el,'Alpha',600);
  assert.match(el['set-warning'].textContent,/^Default:/);
});

test('the flag of a current set outside the page is read by its ID',async()=>{
  const {rows}=await setup();
  rows[0].is_default='true';
  rows.push(...many(rows[0]).map(row=>({...row,is_default:'false'})));
  const el=await popup();
  assert.equal(rowOf(el,'Greeting work'),undefined);
  assert.match(el['set-warning'].textContent,/^Default:/);
});

test('a set named Default is warned about even if its flag says no, because a push refuses it',async()=>{
  const {rows,service}=await setup();
  rows[0].name=' DEFAULT';
  const el=await popup();
  assert.match(el['set-warning'].textContent,/will not push/);
  assert.equal((await service.ask('provider.update',push)).error.data.outcome,'update_rejected');
});

for (const name of ['Release\u200b 5','','\u{1F469}\u200d\u{1F4BB} work']) test('an odd name of the current set does not hide the list: '+JSON.stringify(name),async()=>{
  const {instance,rows,service}=await setup();
  await ask({do:'switch-set',target:{...target}});
  await ask({do:'switch-set',target:back});
  rows[0].name=name;
  const el=await popup();
  assert.deepEqual(rowOf(el,'Zulu').all('b')[0].textContent,'Zulu');
  assert.match(el['set-current'].textContent,/current set cannot be shown/);
  assert.equal(button(el,'Undo'),undefined);
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
  const before=puts(instance).length;
  await switches(el)[0].onclick();
  assert.equal((await ask({do:'switch-set',target})).problem,'current_unreadable');
  assert.equal((await service.ask('provider.update',push)).error.data.outcome,'update_rejected');
  assert.equal(puts(instance).length,before);
  assert.ok(!instance.calls.some(c=>c.startsWith('PATCH')));
});

// Search

test('typing always searches on the instance, after a pause, and one hidden row cannot hide a match',async()=>{
  const {rows,instance}=await setup();
  rows.push(...many(globalSet));
  // The instance removes unreadable rows after it has cut the page, so 201 rows arrive as 200.
  const reply=instance.reply.bind(instance);
  instance.reply=(path,...more)=>{
    const answer=reply(path,...more);
    if (isList(path)) answer.body=JSON.stringify({result:JSON.parse(answer.body).result.filter(row=>row.name!=='Alpha 7')});
    return answer;
  };
  const el=await popup();
  assert.equal(rowOf(el,'Zulu'),undefined);
  instance.calls=[];
  for (const text of ['Z','Zu','Zul']) await type(el,text,20);
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
  assert.ok(instance.calls.every(c=>decodeURIComponent(c).includes('nameLIKEZulu')),'quick keys send one search');
  assert.ok(instance.calls.length<=2);
});

test('a short list is searched on the instance too, by set name or scope',async()=>{
  const {rows,instance}=await setup();
  const el=await popup();
  rows.push({...local,name:'Made later'});
  await type(el,'Made');
  assert.deepEqual(list(el),['Made later']);
  await type(el,'Glob');
  assert.deepEqual(list(el),['Zulu']);
  await type(el,'x_acme');
  assert.deepEqual(list(el),['Greeting work','Made later']);
  assert.ok(instance.calls.some(c=>c.includes('x_acme')));
});

test('search takes usual characters and refuses what could change the query',async()=>{
  const {rows,instance}=await setup();
  const name='STORY-12: fix (a/b) & more, 50% = "ok"';
  rows.push({...local,name});
  const el=await popup();
  await type(el,name);
  assert.deepEqual(list(el),[name]);
  for (const text of ['a^ORstate=complete','a\nb','a\u0000b','a\u2028b','a\u200bb','javascript:gs.getUserID()',' JavaScript :x','x'.repeat(81)]) {
    instance.calls=[];
    await type(el,text);
    assert.deepEqual(instance.calls,[],JSON.stringify(text));
    assert.match(el['set-note'].textContent,/80 characters.*\^.*control.*javascript:/);
  }
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
});

// Pins

test('a hidden state column removes no pin',async()=>{
  const {instance,rows}=await setup();
  rows.push(...many(rows[0]));
  await ask({do:'pin-set',item:saved(globalSet)});
  instance.hidden.add('sys_update_set.state');
  await popup();
  assert.deepEqual(stored().pinned,[saved(globalSet)]);
});

test('a pinned set that a readable answer does not hold is shown as not found and can be unpinned',async()=>{
  const {instance,rows}=await setup();
  const gone={sys_id:'d'.repeat(32),name:'Deleted',scope:'Global'};
  await ask({do:'pin-set',item:gone});
  let el=await popup();
  const row=rowOf(el,'Deleted');
  assert.match(row.textContent,/not found/i);
  assert.deepEqual(row.all('button').map(b=>[b.textContent,b.attributes['aria-label']]),[['Unpin','Unpin Deleted, Global']]);
  assert.deepEqual(stored().pinned,[gone],'never removed silently');
  // An answer that hides IDs, or no answer, does not prove that the set is missing.
  rows.push(...many(globalSet));
  for (const failure of [{status:200,type:'application/json',body:'{"result":[{"name":"x"}]}'},{timeout:true}]) {
    instance.before=path=>path.includes('sys_idIN')?failure:undefined;
    el=await popup();
    assert.equal(rowOf(el,'Deleted'),undefined);
  }
  instance.before=()=>{};
  el=await popup();
  const unpin=rowOf(el,'Deleted').all('button')[0];
  unpin.focus();
  await unpin.onclick();
  assert.equal(rowOf(el,'Deleted'),undefined);
  assert.deepEqual(stored().pinned,[]);
  assert.equal(document.activeElement,el['set-filter']);
});

test('pins saved at the same moment do not overwrite each other',async()=>{
  await setup();
  const other='https://betadev.service-now.com';
  chrome.granted.add(other+'/*');
  chrome.tab(other+'/');
  await ask({do:'connect',origin:other});
  await Promise.all([1,2,3,4].map(n=>ask({do:'pin-set',origin:n%2?origin:other,item:{sys_id:String(n).repeat(32),name:'P'+n,scope:'Global'}})));
  const names=of=>chrome.storage.local.data.updateSets[of].pinned.map(p=>p.name);
  assert.deepEqual([names(origin),names(other)],[['P3','P1'],['P4','P2']]);
});

test('the focus stays on the star after pinning and unpinning',async()=>{
  await setup();
  const el=await popup();
  for (const text of ['☆','★']) {
    const pin=rowOf(el,'Zulu').all('button')[0];
    assert.equal(pin.textContent,text);
    pin.focus();
    await pin.onclick();
    assert.equal(document.activeElement,rowOf(el,'Zulu').all('button')[0]);
  }
});

// Undo and Go back

test('Switch and Undo keep the keyboard focus in the switcher',async()=>{
  const {instance}=await setup();
  const el=await popup();
  const first=switchTo(el,'Zulu');
  first.focus();
  await first.onclick();
  assert.equal(document.activeElement,button(el,'Undo'));
  await button(el,'Undo').onclick();
  assert.equal(document.activeElement,button(el,'Undo'),'the way back can be undone too');
  late(instance,'application');
  const next=switchTo(el,'Zulu');
  next.focus();
  await next.onclick();
  assert.equal(document.activeElement,el['set-filter']);
  instance.signedIn=false;
  await reload(el);
  assert.equal(document.activeElement===document.body,false);
});

test('a lost result moves the focus to the button that checks again',async()=>{
  const {instance}=await setup();
  const el=await popup();
  instance.before=(_,method)=>{ if (method==='PUT') instance.signedIn=false; };
  const first=switchTo(el,'Zulu');
  first.focus();
  await first.onclick();
  assert.match(el['set-status'].textContent,/may have changed/);
  assert.equal(document.activeElement,el['set-reload-list']);
});

test('Undo cannot be clicked before the list is ready',async()=>{
  await setup();
  const el=await popup();
  const gate=Promise.withResolvers();
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{ if (isList(request.args?.[1])) await gate.promise; return execute(request); };
  const running=switchTo(el,'Zulu').onclick();
  await wait(20);
  assert.deepEqual(el['set-actions'].all('button').map(b=>b.disabled),[true,true]);
  gate.resolve();
  await running;
  assert.deepEqual(el['set-actions'].all('button').map(b=>b.disabled),[false,false]);
});

test('Refresh takes the old rows and Undo away until the new ones are read',async()=>{
  await setup();
  await ask({do:'switch-set',target});
  const el=await popup();
  const gate=Promise.withResolvers();
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async request=>{ if (request.args?.[1]===picker+'application') await gate.promise; return execute(request); };
  void el.refresh.onclick();
  await wait(20);
  assert.deepEqual(switches(el),[]);
  assert.equal(button(el,'Undo'),undefined);
  gate.resolve();
  await wait(20);
  assert.ok(button(el,'Undo'));
});

const lost={
  closed:rows=>{ rows[0].state='complete'; },
  deleted:rows=>{ rows.shift(); },
  moved:rows=>{ rows[0].application='global'; }
};
for (const [how,change] of Object.entries(lost)) test('an Undo to a set that was '+how+' is refused once and not offered again',async()=>{
  const {instance,rows}=await setup();
  await ask({do:'switch-set',target});
  const el=await popup();
  change(rows);
  const before=puts(instance).length;
  await button(el,'Undo').onclick();
  assert.match(el['set-status'].textContent,/Could not switch/);
  assert.equal(puts(instance).length,before);
  assert.equal(button(await popup(),'Undo'),undefined);
});

test('a refused switch to some closed set keeps the Undo of the last one',async()=>{
  const {rows}=await setup();
  rows.push({...local,state:'complete'});
  await ask({do:'switch-set',target});
  assert.equal((await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}})).reason,'not_in_progress');
  assert.ok(button(await popup(),'Undo'));
});

test('Undo and Go back name their set and scope, also after reopening, and the second Reload click is announced',async()=>{
  const {instance}=await setup();
  let el=await popup();
  for (const [label,run] of [['Undo',()=>switchTo(el,'Zulu').onclick()],['Go back',async()=>{
    await button(el,'Undo').onclick();
    instance.lastSet.clear(); // else entering Global selects Zulu at once
    instance.before=path=>path.endsWith('/updateset')?{status:403,type:'application/json',body:'{}'}:undefined;
    await switchTo(el,'Zulu').onclick();
    instance.before=()=>{};
  }]]) {
    await run();
    for (const reopen of [false,true]) {
      if (reopen) el=await popup();
      assert.equal(button(el,label).attributes['aria-label'],label+': back to Greeting work, Acme App');
      assert.ok(el['set-status'].textContent.includes(label+' returns to Greeting work, Acme App.'));
    }
  }
  await button(el,'Reload active tab').onclick();
  assert.match(el['set-status'].textContent,/unsaved changes.*Reload and lose changes/);
});

test('a scope that refused entry loses its switch buttons',async()=>{
  const {instance}=await setup();
  const el=await popup();
  instance.unavailableScopes.add('global');
  await switchTo(el,'Zulu').onclick();
  assert.equal(switchTo(el,'Zulu'),undefined);
  assert.match(rowOf(el,'Zulu').textContent,/does not let you enter this scope/);
});

test('a history that cannot be saved changes no verified result, and the popup says so',async()=>{
  await setup();
  const set=chrome.storage.session.set;
  chrome.storage.session.set=async values=>{ if (undoKey in values) throw Error('quota'); return set(values); };
  const el=await popup();
  await switchTo(el,'Zulu').onclick();
  assert.match(el['set-status'].textContent,/^Now in Zulu, Global\. Could not save switch history\./);
});

test('an Undo that cannot be saved is not offered, and the older one is forgotten',async()=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}});
  assert.ok(session()[undoKey]);
  const el=await popup();
  const set=chrome.storage.session.set;
  chrome.storage.session.set=async values=>{ if (undoKey in values) throw Error('quota'); return set(values); };
  await switchTo(el,'Zulu').onclick();
  assert.match(el['set-status'].textContent,/^Now in Zulu, Global\. Could not save switch history\./);
  assert.doesNotMatch(el['set-status'].textContent,/Undo/);
  assert.deepEqual(el['set-actions'].all('button').map(b=>b.textContent),['Reload active tab']);
  assert.equal(session()[undoKey],undefined);
  const land=late(instance,'application');
  await ask({do:'switch-set',target:back});
  land();
  const again=await popup();
  assert.match(again['set-status'].textContent,/^Now in Same scope|not known yet/);
  assert.equal(button(again,'Undo'),undefined);
});

// Reload

const form=(modified,isNew=false)=>({getTableName:()=>'sys_script_include',getUniqueValue:()=>ids.record,isNewRecord:()=>isNew,modified});
const unreadable={...form(false),get modified() { throw Error('no'); }};
for (const [name,url,outer,inner,clicks] of [
  ['a clean form','?sys_id='+ids.record,form(false),undefined,1],
  ['a new form without edits','?sys_id=-1',form(false,true),undefined,2],
  ['a clean form around an edited one','?sys_id='+ids.record,form(false),form(true),2],
  ['a clean form around an unreadable one','?sys_id='+ids.record,form(false),unreadable,2],
  ['a clean form around one that does not say','?sys_id='+ids.record,form(false),form(undefined),2],
  ['a clean form around a new one','?sys_id='+ids.record,form(false),form(false,true),2]
]) test('Reload: '+name+' needs '+clicks+(clicks===1?' click':' clicks'),async()=>{
  const {tab,rows}=await setup();
  rows.push({...local});
  tab.url=origin+'/sys_script_include.do'+url;
  tab.g_form=outer;
  if (inner) chrome.frame(tab,inner.isNewRecord()?'/sys_script_include.do?sys_id=-1':tab.url,{main:true,g_form:inner});
  const el=await popup();
  await switchTo(el,'Same scope').onclick();
  const again=button(el,'Reload active tab');
  for (let n=1;n<=clicks;n++) {
    assert.deepEqual(chrome.reloaded,[]);
    await again.onclick();
  }
  assert.deepEqual(chrome.reloaded,[tab.id]);
});

test('inspect does not believe a page that says clean and unsaved',async()=>{
  const {tab}=await setup();
  const claim=page=>{ chrome.scripting.executeScript=async()=>[{result:{servicenow:true,...page}}]; return inspect(tab.id,origin); };
  assert.equal((await claim({clean:true,unsaved:true})).clean,undefined);
  assert.equal((await claim({clean:true})).clean,undefined);
  assert.equal((await claim({clean:true,unsaved:false})).clean,true);
});

// ↻ Sets during a running or unclear write

test('Sets refresh during a running push shows held state and disables switches',async()=>{
  const {service}=await setup();
  const el=await popup();
  const release=hold();
  const running=service.ask('provider.update',push);
  await wait(15);
  await reload(el);
  assert.match(el['set-status'].textContent,/^A push is still running.*Refresh/);
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  assert.deepEqual(el['set-actions'].all('button'),[]);
  release();
  assert.equal((await running).result.revision,'8');
  await reload(el);
  await wait(15);
  assert.equal(el['set-status'].textContent,'');
  assert.equal(switchTo(el,'Zulu').disabled,false);
});

test('Sets refresh during a running switch shows held state and disables switches',async()=>{
  await setup();
  const el=await popup();
  const release=hold();
  const running=ask({do:'switch-set',target});
  await wait(15);
  await reload(el);
  assert.match(el['set-status'].textContent,/^A switch is still running.*Refresh/);
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  assert.deepEqual(el['set-actions'].all('button'),[]);
  release();
  await running;
});

test('Sets refresh after an unclear write elsewhere shows not known yet with the time and disables switches',async()=>{
  const {instance}=await setup();
  const el=await popup();
  late(instance,'application');
  const res=await ask({do:'switch-set',target});
  assert.equal(res.problem,'pending');
  await reload(el);
  assert.match(el['set-status'].textContent,/not known yet.*wait until/);
  assert.ok(el['set-status'].textContent.includes(new Date(res.until).toLocaleTimeString()));
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  assert.deepEqual(el['set-actions'].all('button'),[]);
});

// Definite writes whose read-back failed

for (const fail of ['timeout','503']) test('definite PUTs followed by failed read-back ('+fail+') reconcile on next verified read without blocking writes',async()=>{
  const {instance,service}=await setup();
  instance.before=p=>p.endsWith('/current') && puts(instance).length===2
    ? (fail==='timeout' ? {timeout:true} : {status:503,type:'text/plain',body:'down'}) : undefined;
  const res=await ask({do:'switch-set',target});
  assert.equal(res.ok,false);
  assert.equal(res.problem,'unknown');
  assert.equal(res.until,undefined);
  assert.equal(session()[markerKey],undefined);
  instance.before=()=>{};
  // The unverified record must not block a push.
  instance.tables.sys_user_preference[0].value=ids.set;
  assert.equal((await service.ask('provider.update',push)).result?.revision,'8');
  instance.tables.sys_user_preference[0].value=target.id;
  const beforePuts=puts(instance).length;
  const el=await popup();
  assert.equal(puts(instance).length,beforePuts,'never repeats a write');
  assert.equal(session()[unverifiedKey],undefined);
  assert.match(el['set-status'].textContent,now('Zulu, Global','Undo'));
  assert.doesNotMatch(el['set-status'].textContent,/arrived|interrupted|you chose/i);
  assert.deepEqual(stored()?.recent,[saved(globalSet)]);
  await button(el,'Undo').onclick();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
});

test('sign-out after entering target scope reconciles to Go back once signed back in, without recent',async()=>{
  const {instance}=await setup();
  instance.before=p=>{ if (p.endsWith('/updateset')) instance.signedIn=false; };
  const res=await ask({do:'switch-set',target});
  assert.equal(res.ok,false);
  assert.equal(res.problem,'unknown');
  assert.equal(session()[markerKey],undefined);
  instance.before=()=>{};
  instance.signedIn=true;
  const beforePuts=puts(instance).length;
  const el=await popup();
  assert.equal(puts(instance).length,beforePuts);
  assert.equal(session()[unverifiedKey],undefined);
  assert.equal(el['set-current'].textContent,'Default · Global');
  assert.match(el['set-warning'].textContent,/^Default:/);
  assert.match(el['set-status'].textContent,now('Default, Global','Go back'));
  assert.equal(button(el,'Undo'),undefined);
  assert.deepEqual(stored()?.recent ?? [],[]);
  await button(el,'Go back').onclick();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
});

test('unverified read-back record expires after 10 minutes and is removed by Disconnect or a new switch',async t=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  const failReadback=async()=>{
    const base=puts(instance).length;
    instance.before=p=>p.endsWith('/current') && puts(instance).length===base+2 ? {timeout:true} : undefined;
    assert.equal((await ask({do:'switch-set',target})).problem,'unknown');
    instance.before=()=>{};
  };
  await failReadback();
  const el=await later(t,600);
  assert.equal(el['set-status'].textContent,'');
  assert.equal(button(el,'Undo'),undefined);
  assert.deepEqual(stored()?.recent ?? [],[]);
  t.mock.restoreAll();

  instance.tables.sys_user_preference[0].value=ids.set;
  await failReadback();
  await ask({do:'disconnect'});
  assert.deepEqual(session(),{});

  chrome.granted.add(origin+'/*');
  await ask({do:'connect'});
  instance.tables.sys_user_preference[0].value=ids.set;
  await failReadback();
  assert.equal((await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}})).ok,true);
  assert.deepEqual(Object.keys(session()),[undoKey]);
});

// Invalid search + ↻ Sets

test('Sets refresh after an invalid search keeps the search box editable',async()=>{
  await setup();
  const el=await popup();
  await type(el,'^');
  assert.match(el['set-note'].textContent,/80 characters.*\^/);
  assert.equal(el['set-filter'].disabled,false);
  await reload(el);
  assert.match(el['set-note'].textContent,/80 characters.*\^/);
  assert.equal(el['set-filter'].disabled,false);
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
});

// Item 1: unverified recovery without write lock

test('unverified recovery reads without holding the write lock and saves nothing if a write started meanwhile',async()=>{
  const same={id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'};
  async function startUnverified() {
    const ctx=await setup();
    ctx.rows.push({...local});
    ctx.instance.before=p=>p.endsWith('/current') && puts(ctx.instance).length ? {timeout:true} : undefined;
    assert.equal((await ask({do:'switch-set',target:same})).problem,'unknown');
    ctx.instance.before=()=>{};
    assert.ok(session()[unverifiedKey]);
    return ctx;
  }
  // Concurrent push succeeds while unverified recovery is reading; recovery then saves nothing.
  {
    const {service}=await startUnverified();
    const entered=Promise.withResolvers(), gate=Promise.withResolvers();
    after(p=>p?.endsWith('/current'),()=>{ entered.resolve(); return gate.promise; });
    const pending=ask({do:'recover-sets'});
    await entered.promise;
    const pushed=await service.ask('provider.update',{...push,updateSetId:local.sys_id});
    assert.equal(pushed.result?.revision,'8');
    gate.resolve();
    const reply=await pending;
    assert.deepEqual(reply.recovery,{ok:false,problem:'overtaken'});
    assert.equal(session()[undoKey],undefined);
    assert.deepEqual(stored()?.recent ?? [],[]);
    // A push does not change the selection, so the next check can still use the record.
    assert.equal((await ask({do:'recover-sets'})).recovery.ok,true);
    assert.equal(session()[undoKey].current.sys_id,local.sys_id);
  }
  // Concurrent switch succeeds while unverified recovery is reading; recovery saves nothing over it.
  {
    await startUnverified();
    const entered=Promise.withResolvers(), gate=Promise.withResolvers();
    let held=false;
    after(p=>{
      if (!held && p?.endsWith('/current')) { held=true; return true; }
      return false;
    },()=>{ entered.resolve(); return gate.promise; });
    const pending=ask({do:'recover-sets'});
    await entered.promise;
    const sw=await ask({do:'switch-set',target});
    assert.equal(sw.ok,true);
    gate.resolve();
    const reply=await pending;
    assert.deepEqual(reply.recovery,{ok:false,problem:'overtaken'});
    assert.equal(session()[undoKey].current.sys_id,target.id);
    assert.deepEqual(stored()?.recent,[saved(globalSet)]);
  }
  // Stored unverified record replaced mid-read: recovery saves nothing.
  {
    await startUnverified();
    const entered=Promise.withResolvers(), gate=Promise.withResolvers();
    after(p=>p?.endsWith('/current'),()=>{ entered.resolve(); return gate.promise; });
    const pending=ask({do:'recover-sets'});
    await entered.promise;
    session()[unverifiedKey]={...session()[unverifiedKey],time:session()[unverifiedKey].time-1};
    gate.resolve();
    const reply=await pending;
    assert.deepEqual(reply.recovery,{ok:false,problem:'unread'});
    assert.ok(session()[unverifiedKey],'the new record stays');
    assert.equal(session()[undoKey],undefined);
    assert.deepEqual(stored()?.recent ?? [],[]);
  }
});

test('a push that starts while recovery waits in the history queue keeps the recent entry out until the next check',async()=>{
  const {instance,rows,service}=await setup();
  rows.push({...local});
  instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
  await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}});
  instance.before=()=>{};
  const gate=Promise.withResolvers(), set=chrome.storage.local.set;
  chrome.storage.local.set=async values=>{ await gate.promise; return set(values); };
  const pin=ask({do:'pin-set',item:saved(globalSet)});
  const pending=ask({do:'recover-sets'});
  await wait(20);
  assert.equal((await service.ask('provider.update',{...push,updateSetId:local.sys_id})).result?.revision,'8');
  gate.resolve();
  await pin;
  assert.equal((await pending).recovery.problem,'overtaken');
  assert.deepEqual(stored().recent,[]);
  assert.equal((await ask({do:'recover-sets'})).recovery.ok,true);
  assert.deepEqual(stored().recent,[saved(local)]);
});

test('a popup whose check was overtaken by a push still offers Undo',async()=>{
  const {instance,rows,service}=await setup();
  rows.push({...local});
  instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
  await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}});
  instance.before=()=>{};
  const gate=Promise.withResolvers();
  after(p=>p?.endsWith('/current'),()=>gate.promise);
  const el=await popup();
  assert.equal((await service.ask('provider.update',{...push,updateSetId:local.sys_id})).result?.revision,'8');
  gate.resolve();
  await wait(30);
  assert.ok(button(el,'Undo'));
  assert.equal(session()[unverifiedKey],undefined);
});

// Item 2: late recovery read after Disconnect+reconnect or crossing 10-minute expiry

for (const kind of ['unverified','marker']) for (const reconnect of [true,false]) test(`late ${kind} recovery read after Disconnect${reconnect?' and reconnect':''} restores neither Undo nor recent`,async()=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  const same={id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'};
  if (kind==='unverified') {
    instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
    assert.equal((await ask({do:'switch-set',target:same})).problem,'unknown');
    instance.before=()=>{};
  } else {
    const land=late(instance,'updateset');
    assert.equal((await ask({do:'switch-set',target:same})).problem,'pending');
    land();
  }
  const entered=Promise.withResolvers(), gate=Promise.withResolvers();
  after(p=>p?.endsWith('/current'),()=>{ entered.resolve(); return gate.promise; });
  const pending=ask({do:'recover-sets'});
  await entered.promise;
  await ask({do:'disconnect'});
  assert.equal(session()[undoKey],undefined);
  if (reconnect) {
    chrome.granted.add(origin+'/*');
    await ask({do:'connect'});
  }
  gate.resolve();
  await pending;
  assert.equal(session()[undoKey],undefined);
  assert.deepEqual(stored()?.recent ?? [],[]);
  if (reconnect) assert.equal(button(await popup(),'Undo'),undefined);
});

for (const kind of ['unverified','marker']) test(`${kind} recovery read crossing the 10-minute limit mid-read saves neither Undo nor recent`,async t=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  const same={id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'};
  if (kind==='unverified') {
    instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
    assert.equal((await ask({do:'switch-set',target:same})).problem,'unknown');
    instance.before=()=>{};
  } else {
    const land=late(instance,'updateset');
    assert.equal((await ask({do:'switch-set',target:same})).problem,'pending');
    land();
  }
  const key=kind==='unverified' ? unverifiedKey : markerKey;
  const start=session()[key].time;
  let clock=start+599900;
  t.mock.method(Date,'now',()=>clock);
  const entered=Promise.withResolvers(), gate=Promise.withResolvers();
  after(p=>p?.endsWith('/current'),()=>{ entered.resolve(); return gate.promise; });
  const pending=ask({do:'recover-sets'});
  await entered.promise;
  clock=start+600100;
  gate.resolve();
  await pending;
  assert.equal(session()[key],undefined);
  assert.equal(session()[undoKey],undefined);
  assert.deepEqual(stored()?.recent ?? [],[]);
});

// Item 3: ↻ Sets without picker access

test('Sets refresh without picker access reads fresh current set and Default warning, never shows stale pair',async()=>{
  const {instance,rows}=await setup();
  rows.push({...local,is_default:'false'});
  rows[0].is_default='true';
  instance.denied.add('concoursepicker');
  const el=await popup();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.match(el['set-warning'].textContent,/^Default:/);
  assert.deepEqual(list(el),[]);

  // Change current set on the instance; ↻ Sets must read it freshly.
  instance.tables.sys_user_preference[0].value=local.sys_id;
  await reload(el);
  assert.equal(el['set-current'].textContent,'Same scope · Acme App');
  assert.equal(el['set-warning'].hidden,true);
  assert.deepEqual(list(el),[]);

  // When session read also fails, never keep the old pair.
  instance.denied.add('sys_update_set');
  await reload(el);
  assert.equal(el['set-current'].textContent,'');
  assert.equal(el['set-warning'].hidden,true);
  assert.deepEqual(list(el),[]);
});

test('Sets refresh after an unclear write without picker access still shows fresh current set and Default warning',async()=>{
  const {instance,rows}=await setup();
  rows[0].is_default='true';
  const el=await popup();
  late(instance,'application');
  assert.equal((await ask({do:'switch-set',target})).problem,'pending');
  instance.denied.add('concoursepicker');
  await reload(el);
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.match(el['set-warning'].textContent,/^Default:/);
  assert.match(el['set-status'].textContent,/not known yet/);
  assert.deepEqual(list(el),[]);
});

// Item 4: search-specific read failure keeps search box editable

test('Sets refresh after a search-specific failure keeps the search box editable, but lost access disables it',async()=>{
  const {instance}=await setup();
  const el=await popup();
  instance.before=p=>p.includes('nameLIKE') ? {status:503,type:'text/plain',body:'down'} : undefined;
  await type(el,'Alpha');
  assert.equal(el['set-filter'].disabled,false);
  await reload(el);
  assert.equal(el['set-filter'].disabled,false);
  await type(el,'Zulu');
  assert.equal(el['set-filter'].disabled,false);
  instance.before=()=>{};
  await reload(el);
  assert.deepEqual(list(el),['Zulu']);

  // Losing access disables the search box.
  instance.denied.add('sys_update_set');
  await reload(el);
  assert.equal(el['set-filter'].disabled,true);
  instance.denied.clear();
  // A refused search alone does not: the base list can still be read.
  instance.before=p=>p.includes('nameLIKE') ? {status:403,type:'application/json',body:'{}'} : undefined;
  await reload(el);
  assert.equal(el['set-filter'].disabled,false);
});

test('a search text that the instance refuses with 403 can be changed and cleared after Sets',async()=>{
  const {instance}=await setup();
  const el=await popup();
  instance.before=p=>p.includes('nameLIKEAlpha') ? {status:403,type:'application/json',body:'{}'} : undefined;
  await type(el,'Alpha');
  await reload(el);
  await reload(el);
  assert.equal(el['set-filter'].disabled,false);
  assert.match(el['set-note'].textContent,/No access/);
  assert.deepEqual(list(el),[]);
  await type(el,'Zulu');
  assert.deepEqual(list(el),['Zulu']);
  await type(el,'Alpha');
  await reload(el);
  await type(el,'');
  assert.equal(list(el).length,2);
  // A sign-in that is lost between the base list and the search still disables the box.
  await type(el,'Alpha');
  instance.before=p=>p.includes('nameLIKE') ? {status:401,type:'application/json',body:'{}'} : undefined;
  await reload(el);
  assert.equal(el['set-filter'].disabled,true);
});

test('Undo with a failing search text keeps the search box editable',async()=>{
  const {instance}=await setup();
  await ask({do:'switch-set',target});
  const el=await popup();
  instance.before=p=>p.includes('nameLIKE') ? {status:503,type:'text/plain',body:'down'} : undefined;
  await type(el,'Alpha');
  await button(el,'Undo').onclick();
  assert.equal(el['set-current'].textContent,'Greeting work · Acme App');
  assert.equal(el['set-filter'].disabled,false);
});

// Item 5: failed worker recovery read followed by good popup read retries once

test('failed worker recovery read followed by successful popup read retries recovery once and shows Undo',async()=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  const same={id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'};
  instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
  assert.equal((await ask({do:'switch-set',target:same})).problem,'unknown');
  let reads=0;
  instance.before=p=>p.endsWith('/current') && ++reads===1 ? {status:503,type:'text/plain',body:'down'} : undefined;
  const el=await popup();
  assert.equal(el['set-current'].textContent,'Same scope · Acme App');
  assert.ok(button(el,'Undo'));
  assert.equal(session()[unverifiedKey],undefined);
  assert.deepEqual(stored()?.recent,[saved(local)]);
});

test('failed worker recovery read retries at most once when the retry also fails',async()=>{
  const {instance,rows}=await setup();
  rows.push({...local});
  const same={id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'};
  instance.before=p=>p.endsWith('/current') && puts(instance).length ? {timeout:true} : undefined;
  assert.equal((await ask({do:'switch-set',target:same})).problem,'unknown');
  let reads=0;
  // 1st (worker state): 503, 2nd (popup list.load): 200, 3rd (worker retry): 503 -> must stop!
  instance.before=p=>p.endsWith('/current') && ++reads!==2 ? {status:503,type:'text/plain',body:'down'} : undefined;
  const el=await popup();
  await wait(20);
  assert.equal(reads,3);
  assert.equal(el['set-current'].textContent,'Same scope · Acme App');
  assert.equal(button(el,'Undo'),undefined);
  assert.ok(session()[unverifiedKey]);
});

// A check that a write has overtaken

// unverified leaves the instance in Same scope after a switch whose final read failed.
async function unverified() {
  const ctx=await setup();
  ctx.rows.push({...local});
  ctx.instance.before=p=>p.endsWith('/current') && puts(ctx.instance).length ? {timeout:true} : undefined;
  assert.equal((await ask({do:'switch-set',target:{id:local.sys_id,name:local.name,scopeId:ids.scope,scopeName:'Acme App'}})).problem,'unknown');
  ctx.instance.before=()=>{};
  return ctx;
}
// holdRead keeps the answer to the nth read of the current pair until release is called.
function holdRead(n) {
  const entered=Promise.withResolvers(), gate=Promise.withResolvers();
  let reads=0;
  after(p=>p?.endsWith('/current') && ++reads===n,()=>{ entered.resolve(); return gate.promise; });
  return {entered:entered.promise,release:gate.resolve};
}

test('a refused switch during recovery keeps the way back for the next check',async()=>{
  const {instance,rows}=await unverified();
  const before=puts(instance).length;
  const read=holdRead(1);
  const pending=ask({do:'recover-sets'});
  await read.entered;
  rows.find(row=>row.sys_id===target.id).state='complete';
  assert.equal((await ask({do:'switch-set',target})).reason,'not_in_progress');
  assert.equal(puts(instance).length,before,'nothing was written');
  read.release();
  assert.equal((await pending).recovery.problem,'overtaken');
  assert.ok(session()[unverifiedKey]);
  const el=await popup();
  assert.ok(button(el,'Undo'));
  assert.deepEqual(stored()?.recent,[saved(local)]);
});

// retryHeld opens a popup whose first check failed, and holds the answer to its second and last check.
async function retryHeld() {
  const ctx=await unverified();
  let reads=0, asked=0;
  ctx.instance.before=p=>p.endsWith('/current') && ++reads===1 ? {status:503,type:'text/plain',body:'down'} : undefined;
  chrome.runtime.sendMessage=m=>{ if (m.do==='recover-sets') asked++; return ask(m); };
  const read=holdRead(3);
  const el=await popup();
  await read.entered;
  assert.equal(el['set-current'].textContent,'Same scope · Acme App');
  return {...ctx,el,release:async()=>{ read.release(); await wait(30); assert.equal(asked,1,'no further check'); }};
}

test('a last check overtaken by a switch that still runs shows that and holds the rows',async()=>{
  const {el,release}=await retryHeld();
  const entered=Promise.withResolvers(), gate=Promise.withResolvers(), set=chrome.storage.session.set;
  chrome.storage.session.set=async values=>{
    await set(values);
    if (values[markerKey]?.phase==='updateset') { entered.resolve(); await gate.promise; }
  };
  const running=ask({do:'switch-set',target});
  await entered.promise;
  await release();
  assert.equal(el['set-current'].textContent,'Default · Global');
  assert.match(el['set-warning'].textContent,/^Default:/);
  assert.match(el['set-status'].textContent,/switch is still running/);
  assert.ok(switches(el).length && switches(el).every(b=>b.disabled));
  assert.deepEqual(el['set-actions'].all('button'),[]);
  gate.resolve();
  assert.equal((await running).ok,true);
  await reload(el);
  await wait(10);
  assert.equal(el['set-current'].textContent,'Zulu · Global');
  assert.ok(button(el,'Undo'));
});

for (const fresh of [true,false]) test(`a last check overtaken by a finished switch ${fresh?'shows the fresh pair':'without a fresh pair clears the current set'} and offers no action`,async()=>{
  const {instance,el,release}=await retryHeld();
  assert.equal((await ask({do:'switch-set',target})).ok,true);
  if (!fresh) instance.signedIn=false;
  await release();
  assert.equal(el['set-current'].textContent,fresh?'Zulu · Global':'');
  assert.match(el['set-status'].textContent,/may have changed.*Refresh/);
  assert.ok(switches(el).every(b=>b.disabled));
  assert.deepEqual(el['set-actions'].all('button'),[]);
  instance.signedIn=true;
  await reload(el);
  await wait(10);
  assert.equal(el['set-current'].textContent,'Zulu · Global');
  assert.ok(button(el,'Undo'));
});
