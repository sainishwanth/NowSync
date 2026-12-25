-- What every test gets as its argument.
local M = { dir = vim.env.NOWSYNC_TEST_DIR, notes = {} }
local cleanup = {}

function M.eq(want, got, what)
  if not vim.deep_equal(want, got) then
    error((type(what) == 'string' and what .. ': ' or '') .. 'want ' .. type(want) .. ', got ' .. type(got), 2)
  end
end

function M.match(pattern, text)
  if type(text) ~= 'string' or not text:find(pattern) then
    error('want ' .. vim.inspect(pattern) .. ' in ' .. vim.inspect(text), 2)
  end
end

-- The limit only matters when a test fails. Slow machines need the long default.
local limit = tonumber(vim.env.NOWSYNC_TEST_WAIT) or 20000

--- Waits for a condition.
function M.wait(what, condition)
  if not vim.wait(limit, condition, 5) then
    error('timed out waiting for ' .. what, 2)
  end
end

function M.defer(run) table.insert(cleanup, 1, run) end

function M.finish()
  local problem
  while #cleanup > 0 do
    local ok, err = pcall(table.remove(cleanup, 1))
    if not ok then problem = problem or err end
  end
  if problem then error(problem) end
end

function M.write(path, text)
  vim.fn.mkdir(vim.fs.dirname(path), 'p')
  local f = assert(io.open(path, 'wb'))
  f:write(text)
  f:close()
end

--- Replaces a file the way the service does it.
function M.replace(path, text)
  M.write(path .. '.new', text)
  assert(vim.uv.fs_rename(path .. '.new', path))
end

function M.read(path)
  local f = assert(io.open(path, 'rb'))
  local text = f:read('*a')
  f:close()
  return text
end

--- Puts a program into the current folder and leaves only PATH entries that
--- are not absolute folders. Returns the file the program writes when it runs.
function M.planted(name)
  local windows = vim.fn.has('win32') == 1
  local folder, ran = M.dir .. '/here', M.dir .. '/ran'
  local program = folder .. '/' .. name .. (windows and '.cmd' or '')
  M.write(program, windows and ('@echo off\r\ntype nul > "%s"\r\n'):format(ran) or ("#!/bin/sh\n: > '%s'\n"):format(ran))
  assert(vim.uv.fs_chmod(program, tonumber('755', 8)))
  vim.cmd.cd(folder)
  vim.env.PATH = table.concat({ '', '.', '../here' }, windows and ';' or ':')
  return ran
end

vim.notify = function(text) table.insert(M.notes, text) end

-- nvim -l does not load plugins.
vim.cmd.runtime('plugin/nowsync_client.lua')

--- Waits until the user has been told something and returns it.
function M.note(pattern)
  local found
  M.wait('a message like ' .. pattern .. ', have ' .. vim.inspect(M.notes), function()
    for _, text in ipairs(M.notes) do
      if text:find(pattern) then
        found = text
        return true
      end
    end
  end)
  return found
end

return M
