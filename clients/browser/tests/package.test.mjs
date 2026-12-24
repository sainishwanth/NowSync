import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('toolbar only, no persistent site access or background tasks',()=>{
 const manifest=JSON.parse(readFileSync('dist/manifest.json'));
 assert.equal(manifest.manifest_version,3);
 assert.deepEqual(manifest.permissions.sort(),['activeTab','scripting']);
 for(const key of ['background','host_permissions','content_scripts','optional_permissions','optional_host_permissions','externally_connectable']) assert.ok(!(key in manifest));
 assert.equal(manifest.action.default_popup,'popup.html');
 assert.doesNotMatch(readFileSync('dist/popup.js','utf8'),/innerHTML|eval\(/);
});
