-- One child process with pipes. vim.uv is used directly because vim.system()
-- cannot replace the environment in every supported Neovim version.
local M = {}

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
