import {EventEmitter} from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import {enterList,popupSender} from './popup-cdp.mjs';

test('Enter releases the key while the popup is attached',async()=>{
  const keys=[];
  await enterList(async(_,event)=>keys.push(event.type),Promise.resolve('list'),()=>false);
  assert.deepEqual(keys,['keyDown','keyUp']);
});
test('only a successful activation that closed the popup excuses a lost reply',async()=>{
  const fail=async()=>{throw Error('dispatch')};
  await assert.rejects(enterList(fail,Promise.resolve('list'),()=>false),/dispatch/);
  assert.equal(await enterList(fail,Promise.resolve('list'),()=>true),'list');
  await assert.rejects(enterList(fail,Promise.reject(Error('no tab')),()=>true),/dispatch/);
});

for (const failure of ['timeout','send error']) test('the popup drops its listener on '+failure,async()=>{
  const cdp=new EventEmitter();
  cdp.send=async()=>{if (failure==='send error') throw Error(failure);};
  const send=popupSender(cdp,()=>'popup',10);
  await assert.rejects(send('Input.dispatchKeyEvent',{}),failure==='timeout' ? /Input.dispatchKeyEvent/ : /send error/);
  assert.equal(cdp.listenerCount('Target.receivedMessageFromTarget'),0);
});

test('a lost keyDown reply still releases Enter when the popup remains attached',async()=>{
  const keys=[];
  await assert.rejects(enterList(async(_,event)=>{
    keys.push(event.type);
    if (event.type==='keyDown') throw Error('lost reply');
  },Promise.resolve('list'),()=>false),/lost reply/);
  assert.deepEqual(keys,['keyDown','keyUp']);
});
