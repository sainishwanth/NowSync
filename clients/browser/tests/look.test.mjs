import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const read=name=>readFileSync('dist/'+name,'utf8');
const tokens=read('tokens.css');
const styled=['popup.css','form-fields.js','command-palette.js'];
const values=css=>Object.fromEntries([...css.matchAll(/--([\w-]+):([^;]+);/g)].map(m=>[m[1],m[2]]));
const [normal,more]=tokens.split('@media (prefers-contrast:more)').map(values);
const light=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
 .reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{const [x,y]=[light(a),light(b)].toSorted((p,q)=>q-p);return (x+.05)/(y+.05)};
test('every text and control colour can be read on the surfaces that it is used on',()=>{
 for(const [name,set] of [['normal',normal],['more contrast',{...normal,...more}]]) {
  const check=(least,front,...backs)=>{for(const back of backs) {
   const ratio=contrast(set[front],set[back]);
   assert.ok(ratio>=least,`${name}: ${front} on ${back} is ${ratio.toFixed(2)}`);
  }};
  check(4.5,'text','bg','surface','fill','fill-hover');
  check(4.5,'text-2','bg','surface','fill','fill-hover');
  check(4.5,'accent','bg','surface','fill','accent-soft');
  check(4.5,'warn','bg','surface','warn-soft','fill');
  check(4.5,'danger','bg','surface');
  check(4.5,'on-accent','accent','accent-hover','select');
  check(3,'edge','bg','surface');
 }
});
test('popup, panel, labels and palette take every colour from the tokens',()=>{
 for(const file of styled) {
  const text=read(file).replace(JSON.stringify(tokens),'');
  assert.doesNotMatch(text,/#[0-9a-f]{3,8}\b(?=[;} ,)!])|rgba?\(|hsla?\(/i,file);
  const used=[...text.matchAll(/var\(--([\w-]+)/g)].map(m=>m[1]);
  assert.ok(used.length>5,file);
  for(const name of used) assert.ok(name in normal,`${file}: --${name}`);
 }
});
test('the light look is used always, and the scripts in the page carry the same tokens as the popup',()=>{
 for(const file of readdirSync('dist').filter(name=>/\.(css|js)$/.test(name))) assert.doesNotMatch(read(file),/prefers-color-scheme/,file);
 assert.match(tokens,/color-scheme:light/);
 for(const file of ['form-fields.js','command-palette.js']) assert.ok(read(file).includes(JSON.stringify(tokens)),file);
 const page=read('popup.html');
 assert.ok(page.indexOf('href="tokens.css"')>0 && page.indexOf('href="tokens.css"')<page.indexOf('href="popup.css"'));
});
