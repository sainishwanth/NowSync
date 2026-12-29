import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createPublicKey} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
const manifest=JSON.parse(readFileSync('dist/manifest.json'));
test('installing grants no site; each instance is asked for later',()=>{
 assert.equal(manifest.manifest_version,3);
 assert.deepEqual(manifest.permissions.toSorted(),['activeTab','alarms','nativeMessaging','scripting','storage']);
 assert.deepEqual(manifest.optional_host_permissions,['https://*/*']);
 for(const key of ['host_permissions','content_scripts','optional_permissions','externally_connectable','web_accessible_resources']) assert.ok(!(key in manifest),key);
 // A private window has another session, so its account could be mixed up with this one.
 assert.equal(manifest.incognito,'not_allowed');
 assert.equal(manifest.action.default_popup,'popup.html');
 assert.deepEqual(manifest.background,{service_worker:'worker.js',type:'module'});
 assert.equal(manifest.commands['open-in-editor'].suggested_key.default,'Alt+Shift+O');
});
test('the extension ID is the same everywhere and documented',()=>{
 const der=Buffer.from(manifest.key,'base64');
 const key=createPublicKey({key:der,format:'der',type:'spki'});
 assert.equal(key.asymmetricKeyDetails.modulusLength,2048);
 const id=createHash('sha256').update(der).digest('hex').slice(0,32).replace(/./g,c=>'abcdefghijklmnop'[parseInt(c,16)]);
 assert.ok(readFileSync('README.md','utf8').includes(id),id);
});
test('the popup page has every element that its script uses, and native buttons for the commands',()=>{
 const html=readFileSync('dist/popup.html','utf8'), script=['popup','first-page','set-list'].map(name=>readFileSync(`dist/${name}.js`,'utf8')).join('\n');
 const buttons=[...script.matchAll(/\bcommand\('([\w-]+)'/g)].map(m=>m[1]);
 assert.equal(buttons.length,4);
 for(const id of buttons) {
   const button=html.match(new RegExp(`<button id="${id}"([^>]*)>((?:(?!<button)[^\\n])+?)</button>`));
   assert.ok(button,id);
   assert.doesNotMatch(button[1],/\b(?:disabled|hidden)\b/);
   assert.ok(button[2].replace(/<[^>]*>/g,'').trim(),id);
 }
 const primary=script.match(/const primary = \{[^}]+\}/)[0];
 const places=[...script.matchAll(/\bplace\('([\w-]+)',.*?\? ('[\w-]+') : ('[\w-]+')\);/g)].map(([,id,a,b])=>`'${id}' ${a} ${b}`);
 const ids=[...script.matchAll(/\bel\('([\w-]+)'\)/g),...[primary,...places].join(' ').matchAll(/'([\w-]+)'/g)];
 for(const [,id] of ids) assert.ok(html.includes(`id="${id}"`),id);
 assert.match(html,/<div id="done"[^>]* role="status">/);
});
test('the search and the values have names, native controls and the plain limits of what they show',()=>{
 const html=readFileSync('dist/popup.html','utf8');
 for(const id of ['find','text','filter','rows','matches']) assert.ok(html.includes(`id="${id}"`),id);
 assert.match(html,/<label[^>]* for="text"/);assert.match(html,/<label[^>]* for="filter"/);
 assert.match(html,/<button id="search">[^<]+<\/button>/);
 assert.match(html,/<button id="show-values"[^>]*><span[^>]*>Field names and values<\/span>/);
 for(const id of ['found','read','count']) assert.match(html,new RegExp(`<div id="${id}"[^>]* role="status">`));
 assert.match(html,/Saved values only\. Unsaved form edits are not included\. Fields that your account may not read can be missing\./);
});
test('no page content is ever treated as code or markup',()=>{
 for(const file of readdirSync('dist').filter(name=>name.endsWith('.js')))
  assert.doesNotMatch(readFileSync('dist/'+file,'utf8'),/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/,file);
});
