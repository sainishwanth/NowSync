import test from 'node:test';
import assert from 'node:assert/strict';
import {Instance,ids,origin} from './instance.mjs';
import {Chrome} from './chrome.mjs';
import {dom} from './dom.mjs';
import {supported} from '../dist/contract.js';

const instance=new Instance(), elements=dom(), copied=[], messages=[], logged=[];
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{copied.push(text)}}});
for (const name of ['log','info','warn','error','debug']) console[name]=(...all)=>logged.push(all);
let every, stopped=0;
globalThis.setInterval=run=>{ every=run;return 1; };
globalThis.clearInterval=()=>{ every=undefined;stopped++; };
const browser=globalThis.chrome=new Chrome(instance), created=[];
browser.tabs.create=async o=>{created.push(o)};
// The service worker never answers: neither the search nor the values may need it.
browser.runtime.sendMessage=m=>{ messages.push(m);return new Promise(()=>{}); };
const row=(table,name,n)=>({sys_id:String(n).repeat(32),name,sys_class_name:table,sys_scope:ids.scope,'sys_scope.scope':'x_acme_app'});
for (const {table} of supported) instance.tables[table]=[];
instance.tables.sys_script=[row('sys_script','Greeting <b>rule</b>\u202e',6)];
instance.tables.sys_script_include=[row('sys_script_include','Greeting',1)];
const long='line\n'.repeat(100), odd='a\u202eb\u0007\r\n<img src=x>';
instance.tables.incident=[{sys_id:ids.record,priority:'2',description:'',literal:'(empty)',long,odd,broken:'\ud800'}];
instance.shown['incident.priority']='High';
const form=(id=ids.record)=>({getTableName:()=>'incident',getUniqueValue:()=>id,isNewRecord:()=>false});
const tab=browser.tab('/now/workspace/home',{active:true});
const settled=async()=>{ for (let i=0;i<60;i++) await new Promise(setImmediate); };
await import('../dist/popup.js');
await settled();
const atStart=instance.calls.length;
async function show(path,g_form) {
  Object.assign(tab,{url:origin+path,g_form,document:'d'+Math.random()});
  void elements.refresh.onclick();
  await settled();
  instance.calls.length=0;
}
async function search(text) {
  elements.text.value=text;
  let stopped=false;
  elements.find.onsubmit({preventDefault:()=>{stopped=true}});
  assert.ok(stopped,'the form does not reload the popup');
  await settled();
}
const results=()=>elements.matches.all('button');

test('any page of an instance offers the search, ready to type, and sends nothing before Enter',async()=>{
  assert.equal(elements.finder?.hidden,false);
  assert.equal(document.activeElement,elements.text);
  assert.equal(atStart,0);
  elements.text.value='Greeting';
  await settled();
  assert.equal(instance.calls.length,0);
});
test('shows name, type and scope as text, and opens the form in a new tab',async()=>{
  await search('Greeting');
  assert.deepEqual(results().map(b=>b.textContent),['Greeting Script Include · x_acme_app','Greeting <b>rule</b><U+202E> Business rule · x_acme_app']);
  assert.match(elements.found.textContent,/^2 scripts/);
  assert.equal(elements.matches.all('b').length,0);
  await results()[1].onclick();
  assert.deepEqual(created,[{url:origin+'/sys_script.do?sys_id='+'6'.repeat(32)}]);
});
test('an invalid text says what is allowed and sends nothing',async()=>{
  instance.calls.length=0;
  for (const text of ['a','a^b','javascript:x']) {
    await search(text);
    assert.match(elements.found.textContent,/2 to 80/);
    assert.equal(results().length,0);
  }
  assert.equal(instance.calls.length,0);
});
test('an empty answer never says that nothing exists',async()=>{
  await search('Nowhere');
  assert.equal(elements.found.textContent,'None that your account can see.');
});
test('one denied table is named beside the others; all denied is a failure',async t=>{
  t.after(()=>instance.denied.clear());
  instance.denied.add('sys_script');
  await search('Nowhere');
  assert.doesNotMatch(elements.found.textContent,/None|nothing/i);
  assert.match(elements.found.textContent,/Business rule/);
  await search('Greeting');
  assert.equal(results().length,1);
  assert.match(elements.found.textContent,/could not be read: Business rule/i);
  instance.denied.add('sys_ui_action');
  await search('Greeting');
  assert.equal(results().length,1);
  assert.match(elements.found.textContent,/Could not be read: Business rule, UI action\./);
  for (const {table} of supported) instance.denied.add(table);
  await search('Greeting');
  assert.match(elements.found.textContent,/^Access denied/);
  assert.equal(results().length,0);
});
test('missing and unreadable tables have separate notices beside the matches',async t=>{
  delete instance.tables.sp_header_footer;
  instance.denied.add('sys_script');
  t.after(()=>{ instance.tables.sp_header_footer=[]; instance.denied.clear(); });
  await search('Greeting');
  assert.equal(results().length,1);
  assert.match(elements.found.textContent,/Could not be read: Business rule\./);
  assert.match(elements.found.textContent,/Not on this instance: Header or footer\./);
});
test('more than 50 matches say that more exist',async t=>{
  const kept=instance.tables.sys_script;
  t.after(()=>{ instance.tables.sys_script=kept; instance.tables.sp_header_footer=[]; });
  instance.tables.sys_script=Array.from({length:51},(_,i)=>({...row('sys_script','Greeting '+i,6),sys_id:i.toString(16).padStart(32,'0')}));
  await search('Greeting ');
  assert.match(elements.found.textContent,/more exist.*Business rule/i);
  instance.tables.sp_header_footer=instance.tables.sys_script.map(r=>({...r,sys_class_name:'sp_header_footer'}));
  await search('Greeting ');
  assert.equal(results().length,101,'50 of each and one Script Include');
  assert.match(elements.found.textContent,/more exist: Business rule, Header or footer\./);
});
test('a hidden name or scope is said to be hidden',async()=>{
  instance.hidden.add('sys_script.name').add('sys_script.sys_scope.scope');
  await search('Greeting');
  assert.equal(results()[1].textContent,'Name not shown to you Business rule · Scope not shown to you');
  instance.hidden.clear();
});
test('a user who changed during the search sees nothing, and the text is not repeated',async()=>{
  const user=instance.user;
  instance.before=path=>{ if (path.includes('/sp_widget?')) instance.user={...user,sys_id:ids.other}; };
  await search('Greeting');
  assert.equal(results().length,0);
  assert.match(elements.found.textContent,/account changed/i);
  assert.doesNotMatch(elements.found.textContent,/Greeting/);
  instance.before=()=>{};instance.user=user;
});
test('a late popup search cannot replace a newer answer',async t=>{
  const original=browser.scripting.executeScript, gate=Promise.withResolvers();
  let hold=true;
  t.after(()=>{ browser.scripting.executeScript=original; });
  browser.scripting.executeScript=async args=>{
    if (hold && args.args?.[1]?.includes('/sys_script?')) { hold=false; await gate.promise; }
    return original(args);
  };
  await search('Greeting');
  assert.equal(hold,false);
  await search('Nowhere');
  gate.resolve();
  await settled();
  assert.equal(results().length,0);
  assert.equal(elements.found.textContent,'None that your account can see.');
});
test('Escape cancels the search in flight',async t=>{
  const original=browser.scripting.executeScript, gate=Promise.withResolvers();
  let hold=true;
  t.after(()=>{ browser.scripting.executeScript=original; });
  browser.scripting.executeScript=async args=>{
    if (hold && args.args?.[1]?.includes('/sys_script?')) { hold=false; await gate.promise; }
    return original(args);
  };
  await search('Greeting');
  assert.equal(hold,false);
  elements.text.onkeydown({key:'Escape',preventDefault(){}});
  gate.resolve();
  await settled();
  assert.equal(results().length,0);
  assert.equal(elements.found.textContent,'');
});
test('refresh drops the results, also those still on their way',async()=>{
  await search('Greeting');
  assert.equal(results().length,2);
  await show('/now/workspace/home');
  assert.equal(results().length,0);
  elements.find.onsubmit({preventDefault(){}});
  void elements.refresh.onclick();
  await settled();
  assert.equal(results().length,0);assert.equal(elements.found.textContent,'');
  assert.equal(elements.search.disabled,false);
});
test('a page of another site has no search',async()=>{
  Object.assign(tab,{url:'https://example.com/',g_ck:undefined});
  void elements.refresh.onclick();
  await settled();
  assert.equal(elements.finder.hidden,true);
  tab.g_ck='fictional-token';
});

const rows=()=>elements.rows.all('li');
const rowOf=name=>rows().find(r=>r.all('b')[0].textContent===name);
const button=(name,label)=>rowOf(name).all('button').find(b=>label.test(b.textContent));
async function load() {
  await show('/incident.do?sys_id='+ids.record,form());
  void elements['show-values'].onclick();
  await settled();
}
const empty=()=>{ assert.equal(elements.values.hidden,true);assert.equal(rows().length,0);assert.equal(elements.filter.value,''); };
test('values are requested only by the click',async()=>{
  await show('/incident.do?sys_id='+ids.record,form());
  assert.equal(elements.commands.hidden,false);
  empty();
  void elements['show-values'].onclick();
  await settled();
  assert.equal(elements.values.hidden,false);
  assert.equal(instance.calls.length,3);
  assert.deepEqual(rows().map(r=>r.all('b')[0].textContent),['broken','description','literal','long','odd','priority','sys_id']);
  assert.match(rowOf('priority').textContent,/2.*Shown as.*High/);
  assert.doesNotMatch(rowOf('sys_id').textContent,/Shown as/);
});
test('hidden fields offer only Copy name and cannot be found by stored or display text',async t=>{
  const result={sys_id:{value:ids.record},user_password:{value:'private',display_value:'masked'},session_token:{value:'token123'}};
  instance.before=path=>path.includes('/incident/')?{status:200,type:'application/json',body:JSON.stringify({result})}:undefined;
  t.after(()=>{instance.before=()=>{}});
  await load();
  for(const name of ['user_password','session_token']) {
    assert.match(rowOf(name).textContent,/hidden/);
    assert.deepEqual(rowOf(name).all('button').map(b=>b.textContent),['Copy name']);
  }
  assert.doesNotMatch(elements.rows.textContent,/private|masked|token123|Shown as/);
  for(const text of ['private','masked','token123']) {
    elements.filter.value=text;elements.filter.oninput();
    assert.ok(rows().every(r=>r.hidden));
  }
});
test('null and odd popup fields are individually unavailable beside readable values',async t=>{
  const result={sys_id:{value:ids.record},blank:null,odd:{value:[],display_value:'discard'},good:{value:'readable'}};
  instance.before=path=>path.includes('/incident/')?{status:200,type:'application/json',body:JSON.stringify({result})}:undefined;
  t.after(()=>{instance.before=()=>{}});
  await load();
  assert.equal(rows().length,4);
  assert.match(rowOf('good').textContent,/readable/);
  for(const name of ['odd','blank']) {
    assert.match(rowOf(name).textContent,/unavailable/);
    assert.doesNotMatch(rowOf(name).textContent,/discard|Copy value/);
  }
});
test('an empty value differs from one that holds that text',async()=>{
  await load();
  const mark=name=>rowOf(name).all('i').map(i=>i.textContent);
  assert.deepEqual(mark('description'),['(empty)']);
  assert.match(rowOf('literal').textContent,/\(empty\)/);
  assert.deepEqual(mark('literal'),['(7 characters of text)']);
});
test('controls and direction marks are visible, and copied unchanged',async()=>{
  assert.match(rowOf('odd').textContent,/a<U\+202E>b<U\+0007>\n<img src=x>/);
  assert.equal(rowOf('odd').all('img').length,0);
  await button('odd',/value/).onclick();
  assert.equal(copied.at(-1),odd);
  await button('odd',/name/).onclick();
  assert.equal(copied.at(-1),'odd');
  assert.equal(button('odd',/value/).attributes['aria-label'],'Copy value of odd');
});
test('a long value is shortened with a way to see all, and copied whole',async()=>{
  const more=button('long',/all/i);
  assert.ok(rowOf('long').textContent.length<300);
  assert.equal(more.attributes['aria-expanded'],'false');
  await button('long',/value/).onclick();
  assert.equal(copied.at(-1),long);
  more.onclick();
  assert.ok(rowOf('long').textContent.includes(long));
  assert.equal(more.attributes['aria-expanded'],'true');
  more.onclick();
  assert.ok(rowOf('long').textContent.length<300);
});
test('a value that the clipboard would change is not copied',async()=>{
  const before=copied.length;
  await button('broken',/value/).onclick();
  assert.equal(copied.length,before);
  assert.match(elements.read.textContent,/cannot be copied exactly/);
});
test('the filter matches name, stored and display value without a request',async()=>{
  instance.calls.length=0;
  for (const [text,names] of [['PRIO',['priority']],['high',['priority']],['<img',['odd']],['1111',['sys_id']],['nothing',[]]]) {
    elements.filter.value=text;elements.filter.oninput();
    assert.deepEqual(rows().filter(r=>!r.hidden).map(r=>r.all('b')[0].textContent),names,text);
    assert.equal(elements.count.textContent,`${names.length} of 7 fields`);
  }
  assert.equal(instance.calls.length,0);
});
test('refresh, another record, and a page that went away clear the values',async()=>{
  await load();
  await show('/incident.do?sys_id='+ids.record,form());
  empty();
  for (const change of [{url:origin+'/incident.do?sys_id='+ids.other,g_form:form(ids.other)},{url:origin+'/incident_list.do',g_form:undefined},{document:'reloaded'}]) {
    await load();
    assert.ok(rows().length && every);
    Object.assign(tab,change);
    await every();
    empty();
    assert.equal(every,undefined,'the check stops with the values');
    assert.match(elements.read.textContent,/page changed/i);
  }
});
test('a copy after the page changed copies nothing and clears the values',async()=>{
  await load();
  const before=copied.length;
  Object.assign(tab,{url:origin+'/incident.do?sys_id='+ids.other,g_form:form(ids.other)});
  await button('odd',/value/).onclick();
  assert.equal(copied.length,before);
  empty();
});
test('another record before the click sends nothing; one during the read shows nothing',async()=>{
  await show('/incident.do?sys_id='+ids.record,form());
  const move=()=>{ Object.assign(tab,{url:origin+'/incident.do?sys_id='+ids.other,g_form:form(ids.other)}); };
  move();
  await elements['show-values'].onclick();
  assert.equal(instance.calls.length,0);empty();
  await show('/incident.do?sys_id='+ids.record,form());
  instance.before=path=>{ if (path.includes('/incident/')) move(); };
  await elements['show-values'].onclick();
  instance.before=()=>{};
  empty();assert.match(elements.read.textContent,/page changed/i);
});
test('a refresh during the read shows nothing',async()=>{
  await show('/incident.do?sys_id='+ids.record,form());
  void elements['show-values'].onclick();
  void elements.refresh.onclick();
  await settled();
  empty();assert.equal(elements.read.textContent,'');assert.equal(elements['show-values'].disabled,false);
});
test('another user, a denied read and a failed copy show a reason without a value',async()=>{
  const user=instance.user;
  for (const [change,reason] of [[()=>{ instance.user={...user,sys_id:ids.other}; },/account changed/i],[()=>{ instance.denied.add('incident'); },/not found or your account may not read it/]]) {
    instance.before=path=>{ if (path.includes('/incident/')) change(); };
    await load();
    empty();assert.match(elements.read.textContent,reason);
    instance.before=()=>{};instance.user=user;instance.denied.clear();
  }
  await load();
  navigator.clipboard.writeText=async text=>{throw Error(text)};
  await button('priority',/value/).onclick();
  assert.match(elements.read.textContent,/could not copy/i);
  await show('/incident_list.do');
});
test('neither values nor search texts reach the worker, storage or a log',()=>{
  assert.deepEqual([...new Set(messages.map(m=>m.do))],['state']);
  assert.deepEqual(messages.filter(m=>Object.keys(m).some(k=>!['do','tabId','url'].includes(k))),[]);
  assert.deepEqual([browser.storage.local.data,browser.storage.session.data,browser.ports,logged],[{},{},[],[]]);
});
