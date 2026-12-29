// Draws the first page of the popup in every state in a real browser, checks its layout, and takes pictures.
// The popup runs with a small chrome API in the page. Reads of the instance go to the fictional one in instance.mjs.
// Alone: BROWSER_PATH=/usr/bin/brave node tests/popup-states.mjs [folder for pictures]
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Instance,ids} from './instance.mjs';
import {supported} from '../dist/contract.js';

const base='https://popup.test/', origin='https://dev-example.service-now.com';
const info=(more={})=>({origin,user:{id:ids.user,name:'Mara Lindqvist'},scope:{id:ids.scope,name:'Invoice Tools'},
  updateSet:{id:ids.set,name:'INV-204 Matching rules',state:'in progress',isDefault:false},production:false,...more});
const script={kind:'ok',status:200,record:{id:ids.record,name:'InvoiceMatcher',script:'var InvoiceMatcher = Class.create();\n// Matches an invoice with its order.',
  scope:'x_example_invoice',scopeName:'Invoice Tools',revision:'17',updated:'2026-12-28 13:41:07',author:'mara.lindqvist',active:true}};
const on=(table,unsaved=false)=>({look:{servicenow:true,unsaved,record:{table,id:ids.record}},path:`/${table}.do?sys_id=${ids.record}`});
const scriptPage={...on('sys_script_include'),probe:script};
const list={look:{servicenow:true,unsaved:false},path:'/sys_script_include_list.do'};
const undo={current:{sys_id:'b'.repeat(32),name:'INV-211 Supplier import',scope:ids.scope,scopeName:'Invoice Tools'},
  previous:{sys_id:ids.set,name:'INV-204 Matching rules',scope:ids.scope,scopeName:'Invoice Tools'},ok:true};
const longName='InvoiceMatcherForSuppliersWithSeveralBankAccountsAndDeviatingToleranceSettingsV2';
const longSet='Default for the shared services accounts payable rollout wave 3 (please do not use without asking)';
const signedOut={state:{instance:undefined,host:undefined,problem:'not_signed_in'}};
const install={host:'missing'};
// lead: the only filled button. focus: where the keyboard starts. sees and lacks: visible text.
export const states={
  script:{...scriptPage,lead:'open',focus:'open',sees:['InvoiceMatcher','Script Include · Active','Saved 2026-12-28 13:41:07 by mara.lindqvist','Saved source','Alt+Shift+F'],lacks:['GET','No request']},
  widget:{...on('sp_widget',true),lead:'open',focus:'open',sees:['Widget record','sp_widget','Field','Unsaved changes stay here'],lacks:['Saved source','preview only']},
  record:{...on('incident'),lead:'show-fields-btn',focus:'show-fields-btn',sees:['Record','incident',ids.record],lacks:['Saved source','Open in']},
  new:{look:{servicenow:true,unsaved:false,newRecord:true},path:'/incident.do?sys_id=-1',lead:'show-fields-btn',focus:'show-fields-btn',sees:['New record'],lacks:['Copy']},
  list:{...list,recent:true,focus:'text',sees:['Switch to','INV-211 Supplier import','FIN-88 Ledger export','Command palette'],lacks:['Show fields','Copy']},
  off:{...scriptPage,state:{connected:false,instance:undefined,host:undefined},lead:'connect',focus:'connect',sees:['Connect this instance','Not connected','Copy','Field names and values','Saved source'],lacks:['Command palette','Alt+Shift+F','Settings']},
  'off-list':{...list,state:{connected:false,instance:undefined,host:undefined},lead:'connect',focus:'text',sees:['Connect this instance']},
  nohost:{...scriptPage,state:install,lead:'copy',focus:'copy',sees:['Install NowSync for this browser','nowsync host install'],lacks:['Open in']},
  'nohost-record':{...on('incident'),state:install,lead:'show-fields-btn',focus:'show-fields-btn',sees:['nowsync host install','Copy command']},
  'nohost-list':{...list,state:install,focus:'text',sees:['nowsync host install','Copy command']},
  oldhost:{...scriptPage,state:{host:'service_old'},lead:'again',focus:'again',sees:['Update NowSync on this computer','Update the NowSync service and restart it.']},
  oldextension:{...scriptPage,state:{host:'extension_old'},lead:'again',focus:'again',sees:['Update the NowSync extension and reload it.']},
  failed:{...scriptPage,state:{host:'failed'},lead:'again',focus:'again',sees:['NowSync does not answer','nowsync doctor']},
  connecting:{...scriptPage,state:{host:'connecting'},lead:'again',focus:'again',sees:['Reconnecting to NowSync']},
  signedout:{...list,...signedOut,remote:r=>{r.signedIn=false},lead:'again',focus:'again',sees:['Signed out','Sign in to continue','Sign in to the instance and refresh.'],lacks:['update set']},
  none:{look:{servicenow:false,unsaved:false},url:'https://example.com/',state:{origin:undefined,connected:false},sees:['No ServiceNow page here','Open your HTTPS ServiceNow instance'],lacks:['Settings','Find']},
  default:{...scriptPage,remote:r=>{r.tables.sys_update_set[0].is_default='true'},lead:'open',focus:'open',sees:['Default: changes here are hard to move']},
  unknown:{...scriptPage,remote:r=>{r.denied.add('concoursepicker')},lead:'open',focus:'open',state:{instance:info({updateSet:{id:ids.set,name:'INV-204 Matching rules',state:'in progress'}})},sees:['INV-204 Matching rules','Default status unknown.']},
  switched:{...scriptPage,look:on('sys_script_include',true).look,undo,remote:r=>{r.tables.sys_user_preference[0].value='b'.repeat(32)},lead:'open',focus:'open',sees:['Now in INV-211 Supplier import','Undo','Reload active tab']},
  pending:{...scriptPage,state:{recovery:{ok:false,problem:'pending',until:Date.parse('2026-12-29T14:58:00'),current:{setId:ids.set,setName:'INV-204 Matching rules',scopeId:ids.scope,scopeName:'Invoice Tools'}}},lead:'open',focus:'open',sees:['not known yet','New pushes and switches wait until'],lacks:['Undo']},
  refused:{...scriptPage,open:['set-open'],click:'Switch to this set',reply:{ok:false,reason:'not_in_progress'},lead:'open',sees:['no longer in progress']},
  sets:{...scriptPage,open:['set-open'],lead:'open',sees:['Find set','Switch','FIN-88 Ledger export']},
  production:{...scriptPage,state:{instance:info({production:true})},lead:'open',focus:'open',sees:['Treat as production']},
  denied:{...scriptPage,probe:{kind:'http',status:403},lead:'open',focus:'open',sees:['Script Include record','The saved copy could not be read. Access denied.','GET 403'],lacks:['Saved source']},
  source:{...scriptPage,open:['preview'],lead:'open',sees:['Revision','Wrap lines','Class.create()']},
  settings:{...on('incident'),open:['settings'],lead:'show-fields-btn',sees:['Send scripts to','Double-click form to show fields',origin,'Disconnect','Alt+Shift+O uses this choice too.']},
  values:{...on('incident'),open:['show-values'],lead:'show-fields-btn',sees:['Saved values only','short_description','Printer stops']},
  long:{...scriptPage,look:on('sys_script_include',true).look,probe:{...script,record:{...script.record,name:longName,scopeName:'Accounts payable automation for shared services',scope:'x_example_accounts_payable',author:'maximiliane.von-der-hohenstrasse'}},
    state:{instance:info({user:{id:ids.user,name:'Maximiliane von der Hohenstrasse-Lindqvist'}})},
    remote:r=>Object.assign(r.tables.sys_update_set[0],{name:longSet,is_default:'true'}),lead:'open',focus:'open',sees:[longName,longSet]},
  find:{...scriptPage,type:'voice',lead:'open',sees:['2 scripts.','InvoiceMatcher','Check invoice']},
};
const set=(sys_id,name,application,scope,more={})=>({sys_id,name,state:'in progress',is_default:'false',application,'application.name':scope,
  'application.scope':application==='global'?'global':'x_example',sys_updated_on:'2026-12-22 10:00:00',...more});
function fixture({remote,recent}) {
  const instance=new Instance(), t=instance.tables, finance='f'.repeat(32);
  for (const {table} of supported) t[table]??=[];
  Object.assign(t.sys_update_set[0],{name:'INV-204 Matching rules','application.name':'Invoice Tools','application.scope':'x_example_invoice'});
  t.sys_update_set.push(set('b'.repeat(32),'INV-211 Supplier import',ids.scope,'Invoice Tools'),set('c'.repeat(32),'FIN-88 Ledger export',finance,'Finance Core'),
    set('d'.repeat(32),'Default',ids.scope,'Invoice Tools',{is_default:'true'}));
  t.sys_scope=[{sys_id:ids.scope,name:'Invoice Tools',scope:'x_example_invoice'},{sys_id:finance,name:'Finance Core',scope:'x_example_finance'}];
  t.incident=[{sys_id:ids.record,number:'INC0012345',short_description:'Printer stops after the first page',description:'',caller_id:ids.user}];
  t.sys_script_include=[{sys_id:ids.record,name:'InvoiceMatcher',sys_class_name:'sys_script_include',sys_scope:ids.scope,'sys_scope.scope':'x_example_invoice'}];
  t.sys_script=[{sys_id:ids.other,name:'Check invoice before insert',sys_class_name:'sys_script',sys_scope:'global','sys_scope.scope':'global'}];
  remote?.(instance);
  return {instance,sets:recent && {pinned:[],recent:['b','c'].map(c=>({sys_id:c.repeat(32),name:'Recent',scope:'Any'}))}};
}
// Runs in the page, before the popup.
function chromeApi({state,look,probe,url,undo,sets,reply,origin}) {
  const local=sets ? {updateSets:{[origin]:sets}} : {}, session=undo ? {['undo:'+origin]:undo} : {};
  const area=data=>({get:async key=>key in data ? {[key]:data[key]} : {}});
  window.sent=[];
  window.chrome={
    runtime:{id:'fkkjlbnipecgbggiglbjmjhidjjemmgp',sendMessage:async m=>{ sent.push(m);return m.do==='state' ? state : m.do==='switch-set' ? reply : {}; }},
    commands:{getAll:async()=>[['open-in-editor','O'],['show-fields','F'],['command-palette','K']].map(([name,key])=>({name,shortcut:'Alt+Shift+'+key}))},
    storage:{local:area(local),session:area(session)},
    permissions:{request:async()=>true},
    tabs:{query:async()=>[{id:1,url}],create:async()=>{},reload:async()=>{}},
    scripting:{executeScript:async({func,args})=>[{documentId:'d1',result:func.name==='probe' ? probe ?? {kind:'form'} : func.name==='look' ? look
      : func.name==='get' ? await instanceReply(args[1]) : /href/.test(func) ? url : origin}]},
  };
}
export async function popupStates(context,shots,only=Object.keys(states)) {
  // Four pages at a time. Each one has its own focus.
  const queue=[...only];
  const draw=async()=>{ for (let name; name=queue.shift();) await popupState(context,shots,name); };
  await Promise.all([1,2,3,4].map(draw));
}
async function popupState(context,shots,name) {
  const s=states[name], page=await context.newPage();
  try {
    const errors=[];
    page.on('pageerror',e=>errors.push(e));
    page.on('console',m=>{ if (m.type()==='error') errors.push(m.text()); });
    await page.setViewportSize({width:360,height:600});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.route(base+'**',route=>route.fulfill({path:resolve('dist',new URL(route.request().url()).pathname.slice(1)),
      headers:{'content-security-policy':"script-src 'self'; object-src 'self'"}}));
    const {instance,sets}=fixture(s);
    await page.exposeFunction('instanceReply',path=>{ const {status,type,body}=instance.reply(path);return {kind:'reply',status,type,body}; });
    const state={origin,connected:true,host:'ready',editor:'neovim',doubleClick:true,instance:info(),...s.state,look:s.look.record?.table==='incident' ? {servicenow:true,unsaved:false} : s.look};
    await page.addInitScript(chromeApi,{state,look:s.look,probe:s.probe,url:s.url ?? origin+s.path,undo:s.undo,sets,reply:s.reply,origin});
    await page.goto(base+'popup.html');
    await page.waitForFunction(()=>document.querySelector('#status').textContent!=='Checking…' && !/^Loading/.test(document.querySelector('#set-note').textContent)
      && !/lead-wait/.test(document.querySelector('#main').className));
    // The worker, the picker and the form answer one after the other.
    await page.waitForFunction(()=>new Promise(done=>{ const at=document.body.innerText;setTimeout(()=>done(at===document.body.innerText),60); }));
    if (s.focus!==undefined || !s.open && !s.type) assert.equal(await page.evaluate(()=>document.activeElement.id),s.focus ?? '',name+': focus');
    for (const id of s.open ?? []) await page.click(id==='preview' || id==='settings' ? `#${id}>summary` : '#'+id);
    if (s.click) await page.getByRole('button',{name:'Switch: INV-211 Supplier import, Invoice Tools'}).click();
    if (s.type) { await page.fill('#text',s.type);await page.press('#text','Enter'); }
    for (const text of s.sees ?? []) await page.waitForFunction(text=>document.body.innerText.toLowerCase().includes(text.toLowerCase()),text,{timeout:3000}).catch(()=>assert.fail(`${name}: "${text}" is not visible`));
    const text=await page.evaluate(()=>document.body.innerText);
    for (const lack of s.lacks ?? []) assert.ok(!text.toLowerCase().includes(lack.toLowerCase()),`${name}: "${lack}" is visible in\n${text}`);
    const found=await page.evaluate(()=>{
      const visible=[...document.querySelectorAll('body *')].filter(e=>e.checkVisibility() && !e.closest('.sr,svg'));
      const accent=getComputedStyle(document.querySelector('#open')).backgroundColor, box=e=>e.getBoundingClientRect();
      const controls=visible.filter(e=>e.matches('button,summary,select,input'));
      return {
        filled:controls.filter(e=>e.matches('button') && getComputedStyle(e).backgroundColor===accent).map(e=>e.id),
        wide:document.documentElement.scrollWidth, height:document.body.scrollHeight,
        cut:visible.filter(e=>!e.closest('pre') && box(e).width && (box(e).left<-.5 || box(e).right>360.5)).map(e=>e.id || e.className || e.tagName),
        small:controls.filter(e=>!e.matches('[type=checkbox],:disabled') && (box(e).height<28 || box(e).width<28)).map(e=>e.id || e.textContent),
        nameless:controls.filter(e=>!(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.textContent.trim() || e.labels?.length)).map(e=>e.id),
        ids:[...document.querySelectorAll('[id]')].map(e=>e.id).filter((id,i,all)=>all.indexOf(id)!==i),
      };
    });
    assert.deepEqual(found.filled,s.lead ? [s.lead] : [],name+': the one filled button');
    assert.equal(found.wide,360,name+': no sideways scrolling');
    for (const what of ['cut','small','nameless','ids']) assert.deepEqual(found[what],[],`${name}: ${what}`);
    assert.deepEqual(errors,[],name);
    if (name==='script') {
      // The arrow is a real choice for mouse and keyboard, and chooses without opening the file.
      const drawn=await page.locator('#split').boundingBox(), arrow=await page.locator('#editor').boundingBox();
      assert.ok(arrow.width>=36 && arrow.height>=36 && Math.abs(arrow.x+arrow.width-drawn.x-drawn.width)<1,'the choice covers the arrow');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
      await page.keyboard.type('Em');
      await page.waitForFunction(()=>document.querySelector('#open').textContent==='Open in Emacs');
      assert.deepEqual(await page.evaluate(()=>sent.map(m=>m.do)),['state','editor']);
      assert.equal(await page.getByRole('combobox',{name:'Send scripts to'}).count(),1);
      await page.selectOption('#editor','neovim');
      // High contrast removes backgrounds. The groups, the arrow and the focus must still show.
      await page.emulateMedia({forcedColors:'active'});
      assert.ok(await page.evaluate(()=>['.group','#open','#target','#copy-id'].every(at=>parseFloat(getComputedStyle(document.querySelector(at)).borderTopWidth)>=1)));
      if (shots) await page.screenshot({path:resolve(shots,'forced-colors.png')});
      await page.emulateMedia({forcedColors:'none'});
      await page.focus('#open');
    }
    if (shots) {
      await page.evaluate(()=>scrollTo(0,0));
      await page.screenshot({path:resolve(shots,name+'.png'),clip:{x:0,y:0,width:360,height:Math.min(found.height,600)}});
      if (found.height>600) { await page.setViewportSize({width:360,height:found.height});await page.screenshot({path:resolve(shots,name+'-full.png')}); }
    }
  } finally { await page.close(); }
}
if (import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
  let failed=0;
  try {
    const context=await browser.newContext(), names=process.argv.slice(3), queue=names.length ? names : Object.keys(states);
    for (const name of queue) await popupStates(context,process.argv[2],[name]).catch(e=>{ failed++;console.log('FAIL',name,e.message.slice(0,900)); });
  } finally { await browser.close(); }
  console.log(failed ? failed+' failed' : 'PASS every state of the popup');
  process.exitCode=failed ? 1 : 0;
}
