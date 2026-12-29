-- Everything the user is told. Script text never gets here.
local M = {}

local script_hint = '. One possible cause: the instance refused the script with HTTP 403, because even an admin may need the snc_required_script_writer_permission role'

local outcomes = {
  account_ambiguous = 'two browsers are signed in with different accounts. Open the field from the one you want to use',
  approval_expired = 'the review is too old. Push again to get a new one',
  busy = 'too many operations are running. Wait a moment and try again',
  capture_unknown = 'the entry in the update set could not be confirmed. Check the update set on the instance',
  default_set = 'the current update set is Default. Choose another one in ServiceNow',
  default_set_unknown = 'the browser did not say whether the current update set is the Default one. Update the extension, and check that you may read the update set',
  delivery_unknown = 'the instance did not confirm the update' .. script_hint,
  field_read_only = 'NowSync cannot push this field',
  history_not_found = 'this saved version no longer exists. List them again',
  list_changed = 'entries were added or removed while the update set was read, so nothing is shown. Wait until nobody changes it and try again',
  job_not_found = 'this job no longer exists. Run :NowSyncLocal queue again',
  no_change = 'the instance already has this text',
  no_conflict = 'the instance still has the text that your file is based on. There is no conflict. If a push you gave up still blocks this file, run nowsync conflict <file> --keep local in a terminal',
  not_sent = 'it never left the browser, so the instance still has the old text',
  operation_reused = 'this push was already submitted. Run :NowSyncLocal queue',
  overlap_possible = 'someone else may have edited the record at the same time. Run :NowSyncLocal diff',
  production = 'the production check blocked this push. Only for a known development or test instance: nowsync push not-production <origin>. If it is already marked, update the clients and review again',
  provider_outdated = 'the browser extension does not know this operation. Update it',
  provider_read_only = 'the connected browser extension cannot push. Update it',
  push_disabled = 'push is off for this instance. To allow it run nowsync push enable',
  scope_not_found = 'no scope with this name is visible. Check the technical name and your roles',
  scope_unknown = 'the scope of the session or the record is unknown. Check it in ServiceNow',
  set_changed = 'the current update set is another one than before. Push again to review it',
  set_closed = 'the current update set is not in progress. Choose another one in ServiceNow',
  set_scope_unknown = 'NowSync cannot read which application the current update set belongs to. Check the application of the set and your access to it in ServiceNow, then push again. If the read only failed just now, pushing again is enough',
  set_unknown = 'no current update set can be seen, or it could not be read just now. Choose one in ServiceNow if there is none, and try again',
  stale_base = 'the record on the instance has changed, maybe also this text, or an earlier push can still arrive. Run :NowSyncLocal conflict',
  unresolved_push = 'an earlier push of this record has no known result. Run :NowSyncLocal queue to check it',
  unsaved_edits = 'an editor has unsaved edits of this file, or did not answer. Save them first',
  unsupported_field = "NowSync does not handle this table and field, or the record's class is hidden or does not match the table",
  update_rejected = "NowSync's last check stopped this push and nothing was sent. The record, user, scope or update set may no longer match the review. Push again to get a new one",
  wrong_scope = 'the current scope is not the scope of this record. Change it in ServiceNow',
  wrong_state = 'this job has changed. Run :NowSyncLocal queue to see its state',
  disconnected = 'the connection to the service ended. Try again',
  file_unavailable = 'the file cannot be read or written, or is not UTF-8. Check that it exists and is not locked',
  identity_changed = 'the browser is signed in with another account than the one this file was opened with. Open the field from the browser again',
  instance_unavailable = 'the instance did not answer the browser. Check it there',
  internal_error = 'the service failed. Run nowsync doctor',
  invalid_config = 'the settings of nowsync are not valid. Run nowsync config list',
  invalid_reply = 'an unexpected answer. Update nowsync, the browser extension and this plugin',
  not_in_workspace = 'this file does not belong to a ServiceNow record. Open the field from the browser first',
  not_signed_in = 'the browser is not signed in to this instance. Sign in and try again',
  provider_disconnected = 'the browser disconnected during the request. Try again',
  provider_unavailable = 'no browser is connected to this instance (open it in your browser and connect it with the NowSync extension), or an update set switch or an earlier push is not finished; wait two minutes or open the NowSync popup to check',
  queue_full = 'the local queue is full. List its jobs with :NowSyncLocal queue, save a text with nowsync job export and make room with nowsync job discard',
  tab_unavailable = 'the browser has no usable tab for this instance. Open the instance in a tab',
  timeout = 'no answer in time. Try again',
  too_large = 'the text is too large to transfer',
  unsupported = 'the running service does not support this. Update nowsync and run nowsync stop',
}

local fields = {
  denied = 'access to this field was denied. Check your roles on the instance',
  hidden = 'the instance does not show this field. Check your roles on the instance',
  missing = 'the record or field does not exist on the instance',
}

--- For a report or a review, where the refusal is not about a field.
M.no_sets = 'your account may not read update sets on this instance. This usually needs an administrator role'

function M.explain(err)
  if err.outcome == 'incompatible_major' then
    if err.upgrade == 'client' then
      return 'this plugin is too old for the nowsync service. Update this plugin'
    end
    return 'the nowsync service is too old for this plugin. Update nowsync, then run nowsync stop'
  elseif err.outcome == 'not_connected' then
    local status = require('nowsync_client.connection').status
    return 'not connected' .. (status.reason and ': ' .. status.reason or '. Run :NowSyncLocal start')
  end
  return fields[err.access] or outcomes[err.outcome] or 'the service refused the request'
end

function M.info(text) vim.notify('NowSync: ' .. text, vim.log.levels.INFO) end
function M.warn(text) vim.notify('NowSync: ' .. text, vim.log.levels.WARN) end

--- The contract allows neither control characters nor invalid UTF-8 in a path.
function M.printable(path) return not path:find('%c') and vim.fn.list2str(vim.fn.str2list(path)) == path end

-- Unicode 17: control and format characters, and the two line separators.
local hidden = { { 0, 0x1f }, { 0x7f, 0x9f }, { 0xad, 0xad }, { 0x600, 0x605 }, { 0x61c, 0x61c }, { 0x6dd, 0x6dd }, { 0x70f, 0x70f },
  { 0x890, 0x891 }, { 0x8e2, 0x8e2 }, { 0x180e, 0x180e }, { 0x200b, 0x200f }, { 0x2028, 0x202e }, { 0x2060, 0x2064 }, { 0x2066, 0x206f },
  { 0xfeff, 0xfeff }, { 0xfff9, 0xfffb }, { 0x110bd, 0x110bd }, { 0x110cd, 0x110cd }, { 0x13430, 0x1343f }, { 0x1bca0, 0x1bca3 },
  { 0x1d173, 0x1d17a }, { 0xe0001, 0xe0001 }, { 0xe0020, 0xe007f } }

--- Shows hidden characters by their code, also line breaks. So a name from the
--- instance stays in its line, and no part of it looks like a line of its own.
--- strtrans() leaves some of them as they are, such as U+2028.
function M.line(text)
  if not text:find('[%c\128-\255]') then return text end
  local parts = {}
  -- Vim takes text with a NUL for a Blob.
  for _, code in ipairs(vim.fn.str2list((text:gsub('%z', '<U+0000>')))) do
    local part = vim.fn.nr2char(code)
    for _, range in ipairs(hidden) do
      if code >= range[1] and code <= range[2] then part = ('<U+%04X>'):format(code) end
    end
    parts[#parts + 1] = part
  end
  return table.concat(parts)
end

return M
