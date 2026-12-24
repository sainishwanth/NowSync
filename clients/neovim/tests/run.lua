-- Runs the tests: nvim -l tests/run.lua [part of a test name]
-- Every test gets a Neovim and a private folder of its own.
local here = vim.fs.dirname(vim.fs.normalize(vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p')))
local plugin = vim.fs.dirname(here)
local windows = vim.fn.has('win32') == 1

vim.opt.runtimepath:prepend(plugin)
package.path = here .. '/?.lua;' .. package.path

local function say(text)
  io.stdout:write(text, '\n')
  io.stdout:flush()
end

local function load_tests(file)
  local tests = {}
  _G.test = function(name, run) tests[#tests + 1] = { name = name, run = run } end
  dofile(here .. '/' .. file)
  return tests
end

if vim.env.NOWSYNC_TEST_CASE then
  local file, index = vim.env.NOWSYNC_TEST_CASE:match('^(.*):(%d+)$')
  vim.env.NOWSYNC_TEST_CASE = nil
  local t = require('support')
  local ok, err = xpcall(load_tests(file)[tonumber(index)].run, debug.traceback, t)
  local clean, late = pcall(t.finish)
  if not ok or not clean then
    say(tostring(ok and late or err))
  end
  os.exit(ok and clean and 0 or 1)
end

local filter = _G.arg[1] or ''
local queue, running, failed, passed, skipped = {}, 0, 0, 0, 0
for name in vim.fs.dir(here) do
  if name:match('^test_.*%.lua$') then
    for index, case in ipairs(load_tests(name)) do
      local title = name:sub(6, -5) .. ': ' .. case.name
      if title:find(filter, 1, true) then
        queue[#queue + 1] = { title = title, id = name .. ':' .. index }
      end
    end
  end
end
if #queue == 0 then
  say('no test matches')
  os.exit(1)
end

-- Socket paths are limited to about 104 bytes, and macOS has a long TMPDIR.
local base = windows and vim.uv.os_tmpdir() or '/tmp'

local function start(case)
  local root = assert(vim.uv.fs_mkdtemp(vim.fs.joinpath(vim.fs.normalize(base), 'ns-XXXXXX')))
  running = running + 1
  local env = { NOWSYNC_TEST_CASE = case.id, NOWSYNC_TEST_DIR = root, NOWSYNC_ROOT = root .. '/r' }
  for _, name in ipairs({ 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME' }) do
    env[name] = root .. '/xdg'
  end
  vim.system({ vim.v.progpath, '--clean', '-l', here .. '/run.lua' }, { env = env, timeout = 180000 }, function(result)
    vim.schedule(function()
      running = running - 1
      vim.fn.delete(root, 'rf')
      if result.code == 0 and result.stdout:find('^SKIP ') then
        skipped = skipped + 1
        say('skip  ' .. case.title .. ' (' .. vim.trim(result.stdout:sub(6)) .. ')')
      elseif result.code == 0 then
        passed = passed + 1
        say('ok    ' .. case.title)
      else
        failed = failed + 1
        say('FAIL  ' .. case.title .. ' (exit ' .. result.code .. ')\n' .. result.stdout .. result.stderr)
      end
    end)
  end)
end

local limit = math.min(vim.uv.available_parallelism(), 8)
vim.wait(1800000, function()
  while running < limit and #queue > 0 do
    start(table.remove(queue, 1))
  end
  return running == 0 and #queue == 0
end, 20)
say(('%d passed, %d failed, %d skipped'):format(passed, failed, skipped))
os.exit(failed == 0 and running == 0 and 0 or 1)
