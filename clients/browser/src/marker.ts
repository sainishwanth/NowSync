// A write whose answer is late can still reach the instance. Session storage keeps one marker per origin
// for it, so that no other write starts meanwhile. A marker says "wait". It never continues a write.
import {Refusal} from './contract.js';
import type {PickerCurrent} from './updatesets.js';

const settling = 120000; // the same time as in internal/service/push.go
const telling = 600000; // later, nobody can say whether the switch or the user chose the current set
// previous is the pair before the switch, so that a late switch can still be undone.
type Write = {phase:'application'|'updateset'; target:string; scopeId:string; previous:PickerCurrent} | {phase:'push'};
// earlier is the marker of a switch before this push. The push must not remove it.
type Marker = Write & {origin:string; time:number; earlier?:Marker};
const key = (origin:string) => 'switch:'+origin;

// Await this right before the request. Without a marker nothing may be sent.
export async function mark(origin:string, write:Write) {
  try {
    const last = write.phase === 'push' ? await readMarker(origin) : undefined;
    const earlier = last && last.phase !== 'push' && {earlier:last};
    await chrome.storage.session.set({[key(origin)]:{origin,...write,time:Date.now(),...earlier}});
  } catch { throw new Refusal('provider_unavailable'); }
}

// Call this after a definite answer. A marker that cannot be removed expires.
export async function unmark(origin:string) {
  try {
    const earlier = (await readMarker(origin))?.earlier;
    if (earlier) await chrome.storage.session.set({[key(origin)]:earlier});
    else await chrome.storage.session.remove(key(origin));
  } catch { /* it expires */ }
}

export async function readMarker(origin:string) {
  return (await chrome.storage.session.get(key(origin)))[key(origin)] as Marker|undefined;
}

// lastWrite returns the marker while it can tell something, and removes an old one. until is set while other writes must wait.
// Hold the lock of this origin, or the removal could hit the marker of a new write.
export async function lastWrite(origin:string, marker?:Marker):Promise<{marker:Marker; until?:number}|undefined> {
  marker ??= await readMarker(origin);
  if (!marker) return;
  const age = Date.now() - marker.time;
  // A time in the future proves nothing: the clock was changed.
  if (age >= 0 && age < settling) return {marker,until:marker.time + settling};
  if (age >= 0 && age < telling && marker.phase !== 'push') return {marker};
  await unmark(origin);
  return marker.earlier && lastWrite(origin,marker.earlier);
}

// pendingWrite returns the time until which no other write may start. Hold the lock here too.
export async function pendingWrite(origin:string) {
  return (await lastWrite(origin))?.until;
}
