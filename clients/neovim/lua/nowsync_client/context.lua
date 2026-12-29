local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local M = {}
local snapshots, timer = {}, nil

-- Keep names out of statusline syntax, including in plugins that evaluate
-- the result again. strtrans makes control and direction marks visible.
local function label(text, limit)
  if not text or text == '' then return '?' end
  local visible = vim.fn.strtrans(text):gsub('%%', '％')
  local short = vim.fn.strcharpart(visible, 0, limit or 72)
  return short == visible and short or short .. '…'
end

-- Origins that a browser last called production. It survives lost connections:
-- only a connected browser can take it back.
local production = {}
local known = 'production (last known)'

function M.reported(origin, flag) production[origin] = flag or nil end

--- The warning for a line that has no context, or nothing.
function M.last(origin) return production[origin] and ' · ! ' .. known or '' end

local function describe(origin, entry, details)
  local instance = label(origin:match('^https://([^.]+)') or origin, 20)
  local c = entry and entry.value
  if not c then return instance .. ' · context unavailable' .. M.last(origin) end
  local set = c.updateSet
  local state = not c.connected and 'browser not connected' or c.ambiguous and 'browsers differ'
  local default = set and (set.isDefault or vim.trim(set.name):lower() == 'default')
  local unknown = not default and not (set and set.isDefault == false)
  local warnings = {}
  if c.production then
    table.insert(warnings, 'production')
  elseif not c.connected and production[origin] then
    table.insert(warnings, known)
  end
  if default then table.insert(warnings, 'Default') end
  if unknown and not state then table.insert(warnings, 'Default?') end
  if set and set.state:lower():gsub('_', ' ') ~= 'in progress' then table.insert(warnings, 'closed') end
  local seconds = (c.ageSeconds or 0) + math.max(0, os.time() - entry.since)
  local age = not c.ageSeconds and 'age unknown' or seconds < 60 and seconds .. 's ago' or math.floor(seconds / 60) .. 'm ago'
  local scope = c.scope and c.scope.name
  local name = set and set.name
  if not details then
    local parts = { instance, state or (label(scope, 14) .. ' · ' .. label(name, 18)) }
    if #warnings > 0 then table.insert(parts, '! ' .. table.concat(warnings, ', ')) end
    if c.connected then table.insert(parts, age) end
    return table.concat(parts, ' · ')
  end
  local lines = { label(origin, 96), c.connected and 'Last reported ' .. age or state }
  if c.ambiguous then table.insert(lines, 'Browsers or accounts differ. Check the browser before pushing.') end
  if not state then
    table.insert(lines, 'User: ' .. label(c.user and c.user.name))
    table.insert(lines, 'Scope: ' .. label(scope))
    table.insert(lines, 'Update set: ' .. label(name) .. ' (' .. label(set and set.state) .. ')')
    table.insert(lines, 'Default: ' .. (default and 'yes' or unknown and 'unknown' or 'no'))
  end
  if c.connected then
    table.insert(lines, 'Treated as production: ' .. (c.production and 'yes' or 'no'))
  elseif production[origin] then
    table.insert(lines, 'Treated as production: yes (last known)')
  end
  if c.notProductionSince then table.insert(lines, 'Marked not production since ' .. label(c.notProductionSince)) end
  table.insert(lines, 'Push setting: ' .. (c.pushEnabled and 'on' or 'off') .. '. Push checks again.')
  return table.concat(lines, '\n')
end

function M.reset()
  snapshots = {}
  if timer then
    timer:close()
    timer = nil
  end
  vim.cmd.redrawstatus()
end

function M.status(origin)
  return describe(origin, snapshots[origin], false)
end

function M.read(origin, details)
  local previous = snapshots[origin]
  local entry = { details = details or (previous and previous.details) }
  snapshots[origin] = entry
  connection.request('editor.context', { origin = origin }, function(err, value)
    if snapshots[origin] ~= entry then return end
    if not err and value.origin == origin then
      entry.value, entry.since = value, os.time()
      -- Without a browser the service answers false, which means unknown.
      if value.connected then M.reported(origin, value.production) end
      if value.connected and not timer then
        timer = assert(vim.uv.new_timer())
        timer:start(1000, 1000, vim.schedule_wrap(function() vim.cmd.redrawstatus() end))
      end
    end
    vim.cmd.redrawstatus()
    if entry.details then
      entry.details = nil
      if err then return messages.warn(messages.explain(err)) end
      messages.info(describe(origin, entry, true))
    end
  end)
end

function M.track(origin)
  if not snapshots[origin] and connection.status.state == 'connected' then M.read(origin) end
end

M.changed = {
  optional = true,
  params = { origin = 'string' },
  run = function(p, reply)
    reply(vim.empty_dict())
    if snapshots[p.origin] then M.read(p.origin) end
  end,
}

return M
