-- The review of the current update set of the instance that the file is from. It
-- only reads. Enter opens an entry that NowSync supports.
local api = vim.api
local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local scratch = require('nowsync_client.scratch')
local M = {}

-- Where the general messages speak of a field.
local problems = {
  account_ambiguous = 'two browsers are signed in with different accounts. Disconnect the instance in one of them',
  field_unavailable = 'your account may not read update sets on this instance. This usually needs an administrator role',
  set_unknown = 'no current update set can be seen. Choose one in ServiceNow and check your roles. Reading update sets usually needs an administrator role',
  too_large = 'the update set is too large for a review: it has more than 10,000 entries or more than 8 MiB of text. Open it in ServiceNow',
}

--- Text of the instance, or a note that it is not shown.
local function either(text, what)
  if not text then return '[' .. what .. ' not shown]' end
  return text == '' and '[' .. what .. ' empty]' or messages.line(text)
end

local function count(n, one, many) return n .. ' ' .. (n == 1 and one or many) end

local function application(scope)
  if not scope then return 'application [not shown]' end
  return 'application ' .. messages.line(scope.name and scope.name ~= '' and scope.name or scope.id)
end

local function changed(entry)
  local by = entry.updatedBy and entry.updatedBy ~= '' and ' by ' .. messages.line(entry.updatedBy) or ''
  local on = entry.updatedOn and ' on ' .. entry.updatedOn .. ' UTC' or ''
  return by .. on ~= '' and ', changed' .. by .. on or ''
end

--- Returns the lines, the entry on each line and the first line with an entry.
local function render(result)
  local set, entries, overlaps = result.updateSet, result.entries, result.overlaps
  local lines, at, first = {
    'Update set  ' .. either(set.name, 'name') .. ' (' .. either(set.state, 'state') .. '), ' .. application(set.scope),
    'Instance    ' .. result.origin .. ', read as ' .. result.user.name,
    'Entries     ' .. #entries .. '; hidden from you: ' .. result.hidden,
  }, {}, nil
  local function add(line) lines[#lines + 1] = line end
  local function item(text) add('  - ' .. text) end
  if #entries > 0 or #result.attention > 0 then
    add('')
    add('Things to look at')
  end
  for _, point in ipairs(result.attention) do item(messages.line(point.text)) end
  if #entries == 0 then
    add('')
    add(result.hidden > 0
      and 'The instance counts ' .. count(result.hidden, 'entry', 'entries') .. ', but it shows none of them to you. Check your roles. Reading update sets usually needs an administrator role.'
      or 'The instance reports no entries in this update set.')
    return lines, at
  end
  if #result.attention == 0 then
    item('None of the checks found something. They read this list, not the records, so this does not show that the set is safe.')
  end

  add('')
  add('Possible overlaps: the same name in another update set in progress')
  local targets = {}
  for _, entry in ipairs(entries) do
    if entry.name and entry.targetName ~= '' then targets[entry.name] = targets[entry.name] or entry.targetName end
  end
  for _, found in ipairs(overlaps.found) do
    item(('%s (%s): in %s, %s%s'):format(either(targets[found.name], 'target'), messages.line(found.name),
      either(found.updateSet.name, 'name'), application(found.updateSet.scope), changed(found)))
  end
  if #overlaps.found == 0 and overlaps.checked > 0 then
    item('None found for the ' .. count(overlaps.checked, 'name', 'names') .. ' checked, as far as the instance shows you.')
  end
  for _, note in ipairs(overlaps.notes) do item(messages.line(note)) end

  local kinds, groups = {}, {}
  for _, entry in ipairs(entries) do
    local kind = either(entry.type, 'type')
    if not groups[kind] then
      groups[kind] = {}
      kinds[#kinds + 1] = kind
    end
    table.insert(groups[kind], entry)
  end
  for _, kind in ipairs(kinds) do
    add('')
    add(kind .. ' (' .. #groups[kind] .. ')')
    for _, entry in ipairs(groups[kind]) do
      add(('  %s %s (%s)%s%s%s'):format(either(entry.action, 'action'), either(entry.targetName, 'target'), either(entry.name, 'name'), changed(entry),
        entry.scope and entry.scope.id ~= (set.scope or {}).id and ', ' .. application(entry.scope) or '',
        entry.replaceOnUpgrade and ', replace on upgrade' or ''))
      at[#lines] = entry
      first = first or #lines
    end
  end
  return lines, at, first
end

local function open(origin, entry, field)
  connection.request('field.open', { origin = origin, table = entry.table, recordId = entry.recordId, field = field, preferredEditor = 'none' },
    function(err, result)
      if err then return messages.warn(messages.explain(err)) end
      -- The service only wrote the file. Asking it for Neovim could open the file in another one.
      if result.state == 'created' or result.state == 'updated' then buffers.written({ result.path }) end
      if not buffers.open(result.path) then messages.warn('this file cannot be read') end
    end)
end

local function show(result)
  local lines, at, first = render(result)
  vim.cmd('tab split')
  local buf = scratch.page('review', lines, 'NowSync review    Enter opens a supported entry')
  if first then api.nvim_win_set_cursor(0, { first, 0 }) end
  vim.keymap.set('n', '<CR>', function()
    local entry = at[api.nvim_win_get_cursor(0)[1]]
    if not entry then return messages.info('there is no entry on this line') end
    if #entry.fields == 0 then return messages.info('NowSync cannot open this entry') end
    if #entry.fields == 1 then return open(result.origin, entry, entry.fields[1]) end
    vim.ui.select(entry.fields, { prompt = 'Open which field?' }, function(field)
      if field then open(result.origin, entry, field) end
    end)
  end, { buffer = buf })
end

function M.show()
  buffers.request('workspace.resolve', function(_, record)
    messages.info('reading the update set. A large one takes a while')
    connection.request('review.list', { origin = record.origin }, function(err, result)
      if err then return messages.warn(problems[err.outcome] or messages.explain(err)) end
      show(result)
    end)
  end)
end

return M
