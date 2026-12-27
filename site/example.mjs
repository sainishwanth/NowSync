// The fictional record of all pictures, so that they show one story.
import {ids, token} from '../clients/browser/tests/instance.mjs';

export const name = 'ApproverFinder', updateSet = 'Approval fixes';
export const saved = `var ApproverFinder = Class.create();
ApproverFinder.prototype = {
  initialize: function () {
    this.limit = 5;
  },

  // Returns the sys_id of the first active manager above a user.
  find: function (userId) {
    var user = new GlideRecord('sys_user');
    if (!user.get(userId)) return '';

    for (var i = 0; i < this.limit; i++) {
      var manager = user.manager.getRefRecord();
      if (!manager.isValidRecord()) return '';
      if (manager.active) return manager.getUniqueValue();
      user = manager;
    }
    return '';
  },

  type: 'ApproverFinder'
};
`;
export const removed = `      if (manager.active) return manager.getUniqueValue();`;
export const added = `      var active = manager.getValue('active') == '1';
      if (active) return manager.getUniqueValue();`;
export const edited = saved.replace(removed, added);

// Fills the fake instance, and lets the update set capture a push.
export function prepare(remote) {
  Object.assign(ids, {record: '9b41c07e47d2311068e5a1f3f26d43aa', user: '3f7a20d5872211103c51ea070cbb35c1', set: 'c84d6b1a47123110a9f0b5e2f26d4307', scope: '51e0f9c287a631107b21cb7e0ebb35f6'});
  const made = remote();
  Object.assign(made.record, {name, script: saved});
  made.tables.sys_update_set[0].name = updateSet;
  made.tables.sys_update_xml = [];
  const reply = made.reply.bind(made);
  made.reply = (path, credential, method, body) => {
    const answer = reply(path, credential, method, body);
    if (method === 'PATCH' && answer.status === 200) made.tables.sys_update_xml = [{sys_id: '6'.repeat(32), update_set: ids.set,
      name: 'sys_script_include_' + ids.record, target_name: name, sys_mod_count: '1', sys_updated_on: '2026-01-02 03:05:06', sys_updated_by: 'dev.example'}];
    return answer;
  };
  return made;
}

// A plain form of our own. It does not imitate the pages of ServiceNow.
export const form = `<!doctype html><title>${name} | Script Include</title><style>
  *{box-sizing:border-box} body{margin:0;font:14px/1.5 "Adwaita Sans",system-ui;background:#eef2f1;color:#16232f}
  header{background:#fff;border-bottom:1px solid #d0dad7;padding:15px 28px} header small{display:block;color:#566874;font-size:12.5px} header b{font-size:19px}
  main{padding:20px 28px;display:grid;gap:15px;max-width:900px} .row{display:grid;grid-template-columns:1fr 1fr;gap:15px}
  label{display:grid;gap:5px;font-size:12.5px;color:#566874} input,pre{margin:0;padding:8px 11px;border:1px solid #bccac6;border-radius:5px;background:#fff;color:#16232f;font:14px "Adwaita Sans",system-ui;width:100%}
  pre{font:12.5px/1.55 "JetBrainsMono Nerd Font",monospace;font-variant-ligatures:none;overflow:hidden}</style>
  <header><small>Script Include</small><b>${name}</b></header><main><div class="row"><label>Name<input value="${name}"></label><label>Application<input value="Acme App"></label></div>
  <label>Script<pre>${saved.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre></label></main><script>window.g_ck="${token}"</script>`;
