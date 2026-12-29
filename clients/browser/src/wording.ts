// What the popup and the command palette both say about an outcome.
import type {FieldOpenResult} from '../../../contracts/v1/types.js';
import {kinds,type find} from './lookup.js';

export const advice:Record<string,string> = {
  missing:'Native host unavailable. Install NowSync for this browser.',
  failed:'The native host failed. Run nowsync doctor and refresh.',
  connecting:'Reconnecting to NowSync. Try again.',
  extension_old:'Update the NowSync extension and reload it.',
  service_old:'Update the NowSync service and restart it.',
  invalid_params:'The service refused this request. Check the supported instance domain and update NowSync.',
  not_signed_in:'Sign in to the instance and refresh.',
  tab_unavailable:'Open a tab on the instance and refresh.',
  instance_unavailable:'Check the instance and Table API access.',
  not_connected:'Connect this instance first.',
  no_record:'Open the form of a saved script or widget and refresh.',
  identity_changed:'Your account changed. Refresh and open again.',
  timeout:'The request timed out. Try again.',
  too_large:'The record exceeds the size limit.',
  invalid_reply:'Unexpected response. Nothing from it is shown.'
};
export const moved = 'The page changed. Refresh NowSync.';
export type Outcome = {result?:FieldOpenResult,problem?:string,host?:'ready'|'missing'|'failed'|'connecting'|'extension_old'|'service_old',access?:string};
export const editorName = (name?:string)=>name === 'neovim' ? 'Neovim' : name === 'vscode' ? 'VS Code' : name === 'emacs' ? 'Emacs' : 'the editor';
export function explain({result:r,problem,host,access}:Outcome) {
  if (host && host !== 'ready') return advice[host];
  if (problem === 'field_unavailable') return access === 'hidden' ? 'The API hid this field. Check field permissions.'
    : access === 'denied' ? 'Access denied. Check Table API permissions.' : 'Record or field missing. Refresh the form.';
  if (problem) return advice[problem] ?? 'NowSync refused the request. Run nowsync doctor and try again.';
  if (!r) return '';
  const name = editorName(r.editor);
  const route = {
    delivered:'Opened in '+name+'.', launched:'Started '+name+'. Waiting for it to open the file.',
    choose:'Choose an editor and open again.', none:'File only.',
    not_found:'Editor not found. Choose another editor.', not_configured:'Editor not configured. Choose another editor.',
    no_answer:'The editor did not confirm. Check the editor or choose another.'
  };
  return [r.state === 'local_changes' && 'Local changes kept.',route[r.route],
    r.choices.length && 'Available editors include '+r.choices.map(editorName).join(', ')+'.',r.path].filter(Boolean).join(' ');
}

export function searchNotice({matches,denied,missing,more,hidden=[],unsearched=[]}:Awaited<ReturnType<typeof find>>) {
  const names = (tables:string[])=>tables.map(t=>kinds[t]).join(', ')+'.';
  return denied.length === Object.keys(kinds).length ? 'Access denied. No script table could be read.' : [
    matches.length ? matches.length+(matches.length === 1 ? ' script.' : ' scripts.')
      : denied.length || missing.length || more.length || hidden.length || unsearched.length ? 'Search incomplete.' : 'None that your account can see.',
    hidden.length && 'Some matching scripts are hidden from your account: '+names(hidden),
    unsearched.length && 'Not searched: '+names(unsearched),
    more.length && 'Results cut short, more exist: '+names(more),
    missing.length && 'Not on this instance: '+names(missing),
    denied.length && 'Could not be read: '+names(denied)].filter(Boolean).join(' ');
}
export function searchProblem(outcome:string) {
  if (outcome === 'identity_changed') return 'Your account changed. Search again.';
  if (outcome === 'account_ambiguous') return 'Two browsers are signed in with different accounts. Disconnect the instance in one of them.';
  const message = outcome === 'invalid_params' ? 'Type 2 to 80 letters, digits, spaces or _ . -'
    : outcome === 'tab_unavailable' ? moved : advice[outcome] ?? 'The search failed. Try again.';
  // Reads from workspace pages are not proven to work.
  return outcome === 'not_signed_in' || outcome === 'instance_unavailable' ? message+' If you are signed in, try again from a classic form.' : message;
}
export const paletteProblem = (problem?:string)=>problem === 'not_connected' ? advice.not_connected
  : problem === 'page_busy' ? 'The page is busy. Try again.'
  : problem === 'focus_taken' ? 'This page keeps the keyboard, for example in an open dialog. Close it and try again.'
  : 'The command palette could not open in this page. Reload the page and try again.';
