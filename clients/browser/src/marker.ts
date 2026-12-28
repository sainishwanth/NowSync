// A write whose answer is late can still reach the instance. Session storage keeps one marker per origin
// for it, so that no other write starts meanwhile. A marker says "wait". It never continues a write.
import {Refusal} from './contract.js';
import type {PickerCurrent} from './updatesets.js';

const settling = 120000; // the same time as in internal/service/push.go
// previous is the pair before the switch, so that a late switch can still be undone.
type Write = {phase:'application'|'updateset'; target:string; scopeId:string; previous:PickerCurrent} | {phase:'push'};
type Marker = Write & {origin:string; time:number};
const key = (origin:string) => 'switch:'+origin;

// Await this right before the request. Without a marker nothing may be sent.
export async function mark(origin:string, write:Write) {
  try { await chrome.storage.session.set({[key(origin)]:{origin,...write,time:Date.now()}}); }
  catch { throw new Refusal('provider_unavailable'); }
}

// Call this after a definite answer. A marker that cannot be removed expires.
export async function unmark(origin:string) {
  await chrome.storage.session.remove(key(origin)).catch(()=>{});
}

export async function readMarker(origin:string) {
  return (await chrome.storage.session.get(key(origin)))[key(origin)] as Marker|undefined;
}

// pendingWrite returns the marker while it counts, and removes an old one.
// Hold the lock of this origin, or the removal could hit the marker of a new write.
export async function pendingWrite(origin:string) {
  const marker = await readMarker(origin);
  if (!marker) return;
  const until = marker.time + settling;
  if (Date.now() < until) return {marker,until};
  await unmark(origin);
}
