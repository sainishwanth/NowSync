-- Stands in for the nowsync program. It has no behaviour of its own: the test
-- that started it sees every byte and decides about every answer.
local bus = vim.env.NOWSYNC_TEST_BUS
local pid = vim.uv.os_getpid()
local index, next_in, code = 1, 1, nil
local function tell(name, ...)
  while vim.uv.fs_stat(bus .. index) do index = index + 1 end
  local file = assert(io.open(bus .. '.new', 'wb'))
  file:write(vim.json.encode({ name = name, pid = pid, args = { ... } }))
  file:close()
  assert(vim.uv.fs_rename(bus .. '.new', bus .. index))
end

assert(_G.arg[1] == 'connect')
tell('joined', vim.uv.os_getpid(), { NVIM = vim.env.NVIM, ROOT = vim.env.NOWSYNC_ROOT })
local stdin = vim.uv.new_pipe()
stdin:open(0)
stdin:read_start(vim.schedule_wrap(function(_, data)
  if data then
    tell('received', data)
  else
    code = 0
  end
end))
vim.wait(600000, function()
  local file = io.open(bus .. pid .. '-' .. next_in, 'rb')
  if file then
    local event = vim.json.decode(file:read('*a'))
    file:close()
    next_in = next_in + 1
    if event.text then
      io.stdout:write(event.text)
      io.stdout:flush()
    else
      io.stderr:write(event.reason or '')
      code = event.code
    end
  end
  return code ~= nil
end, 5)
os.exit(code or 1)
