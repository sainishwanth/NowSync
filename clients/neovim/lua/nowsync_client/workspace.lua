-- Where the workspace is, without the service. Same rules as internal/paths and
-- internal/config of the program.
local M = {}

local function variable(name)
  local value = vim.env[name]
  return value ~= '' and value or nil
end

--- The folder of the settings file and the workspace without a setting.
local function places()
  local root = variable('NOWSYNC_ROOT')
  if root then return root, root .. '/workspace' end
  if vim.fn.has('win32') == 1 then
    local settings, home = variable('AppData'), variable('USERPROFILE')
    return settings and settings .. '/NowSync', home and home .. '/NowSync'
  end
  local home = variable('HOME')
  if vim.fn.has('mac') == 1 then
    return home and home .. '/Library/Application Support/NowSync', home and home .. '/NowSync'
  end
  local settings = variable('XDG_CONFIG_HOME') or home and home .. '/.config'
  return settings and settings .. '/nowsync', home and home .. '/NowSync'
end

--- The configured folder, or the default when no usable setting names one. It
--- may not exist. Nil when this user has no home folder.
function M.folder()
  local settings, default = places()
  local file = settings and io.open(settings .. '/config.json', 'rb')
  if not file then return default end
  local text = file:read('*a')
  file:close()
  local ok, config = pcall(vim.json.decode, text or '')
  local folder = ok and type(config) == 'table' and config.workspace
  return type(folder) == 'string' and folder ~= '' and folder or default
end

return M
