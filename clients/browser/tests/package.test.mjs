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
test('no page content is ever treated as code or markup',()=>{
 for(const file of readdirSync('dist').filter(name=>name.endsWith('.js')))
  assert.doesNotMatch(readFileSync('dist/'+file,'utf8'),/innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/,file);
});
