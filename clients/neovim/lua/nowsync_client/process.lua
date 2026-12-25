-- One child process with pipes. vim.uv is used directly because vim.system()
-- cannot replace the environment in every supported Neovim version.
local M = {}

--- The file to run for a configured program, or '' when there is none. A path
--- is taken as configured. A bare name is looked up in the absolute folders of
--- PATH only: on Windows, exepath() of Neovim 0.11 also finds a program in the
--- current folder, which may hold files of somebody else.
---@param name string
---@param system {windows: boolean, path: string?, pathext: string?, executable: fun(path: string): boolean}? for tests
function M.program(name, system)
  name = vim.fs.normalize(name)
  system = system or {
    windows = vim.fn.has('win32') == 1,
    path = vim.env.PATH,
    pathext = vim.env.PATHEXT,
    executable = function(path) return vim.fn.executable(path) == 1 end,
  }
  if name:find(system.windows and '[/\\]' or '/') then
    return vim.fn.exepath(name)
  end
  local names = { name }
  if system.windows then
    local pathext = system.pathext and system.pathext ~= '' and system.pathext or '.com;.exe;.bat;.cmd'
    local extensions = vim.split(pathext:lower(), ';', { trimempty = true })
    local own = name:lower():match('%.[^.]*$')
    if not vim.tbl_contains(extensions, own) then
      names = vim.tbl_map(function(extension) return name .. extension end, extensions)
    end
  end
  for _, folder in ipairs(vim.split(system.path or '', system.windows and ';' or ':', { plain = true })) do
    local absolute = folder:sub(1, 1) == '/'
    if system.windows then
      folder = folder:gsub('"', ''):gsub('\\', '/')
      -- A drive or a share. "\bin" and "C:bin" depend on the current folder.
      absolute = folder:find('^%a:/') ~= nil or folder:find('^//[^/]') ~= nil
    end
    if absolute then
      folder = folder:gsub('/+$', '')
      for _, file in ipairs(names) do
        local path = folder .. '/' .. file
        if system.executable(path) then return path end
      end
    end
  end
  return ''
end

---@param argv string[]
---@param env table<string, string>
---@param on {stdout: fun(chunk: string), stderr: fun(chunk: string), exit: fun(code: integer)}
---  exit comes last, after all output.
---@return {write: fun(text: string), kill: fun()}? process, string? error
function M.spawn(argv, env, on)
  local list = {}
  for name, value in pairs(env) do
    list[#list + 1] = name .. '=' .. value
  end
  local stdin, stdout, stderr = assert(vim.uv.new_pipe()), assert(vim.uv.new_pipe()), assert(vim.uv.new_pipe())
  local open, code = 3, nil
  local function ended()
    open = open - 1
    if open == 0 then
      vim.schedule(function() on.exit(code) end)
    end
  end
  local handle, problem
  handle, problem = vim.uv.spawn(argv[1], {
    args = vim.list_slice(argv, 2),
    env = list,
    stdio = { stdin, stdout, stderr },
    hide = true,
  }, function(status)
    code = status
    handle:close()
    if not stdin:is_closing() then
      stdin:close()
    end
    ended()
  end)
  if not handle then
    for _, pipe in ipairs({ stdin, stdout, stderr }) do
      pipe:close()
    end
    return nil, problem
  end
  for pipe, take in pairs({ [stdout] = on.stdout, [stderr] = on.stderr }) do
    take = vim.schedule_wrap(take)
    pipe:read_start(function(_, chunk)
      if chunk then
        return take(chunk)
      end
      pipe:close()
      ended()
    end)
  end
  return {
    write = function(text)
      if not stdin:is_closing() then
        stdin:write(text)
      end
    end,
    kill = function()
      if not handle:is_closing() then
        handle:kill('sigterm')
      end
    end,
  }
end

return M
