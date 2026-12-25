import {isRecordId,supported,within} from './contract.js';
import {look,type Look} from './page.js';

// inspect makes no request. The page can change what look returns, so every part of it is checked here.
export async function inspect(tabId:number, origin:string):Promise<Look> {
  try {
    const [item] = await within(1500,chrome.scripting.executeScript({target:{tabId},world:'MAIN',func:look,
      args:[origin,supported.map(s=>s.table)]}),()=>[]);
    const page = item?.result, r = page?.record;
    return {servicenow:page?.servicenow === true,unsaved:page?.unsaved === true,
      ...(r && typeof r.table === 'string' && /^[a-z0-9_]{1,80}$/.test(r.table) && isRecordId(r.id) && {record:{table:r.table,id:r.id}})};
  } catch { return {servicenow:false,unsaved:false}; }
}
