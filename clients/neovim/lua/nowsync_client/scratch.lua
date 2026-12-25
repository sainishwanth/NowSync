-- Read-only windows for text that has no file.
local api = vim.api
local M = {}

--- Replaces the lines from first up to last, counted from 0.
function M.change(buf, first, last, lines)
  -- Changing a read-only buffer would give a warning.
  vim.bo[buf].readonly, vim.bo[buf].modifiable = false, true
  api.nvim_buf_set_lines(buf, first, last, false, lines)
  vim.bo[buf].readonly, vim.bo[buf].modifiable = true, false
end

function M.fill(buf, text)
  M.change(buf, 0, -1, vim.split(text:gsub('\n$', ''), '\n', { plain = true }))
end

--- Puts a new buffer into the current window. It ends with the window.
local function create(name, text, bar, format)
  local buf = api.nvim_create_buf(false, true)
  api.nvim_set_current_buf(buf)
  vim.bo.bufhidden = 'wipe'
  for option, value in pairs(format) do vim.bo[option] = value end
  api.nvim_buf_set_name(buf, 'nowsync-local://' .. buf .. '/' .. name)
  M.fill(buf, text)
  -- A winbar can run expressions, and some names come from the instance.
  vim.wo.winbar = bar:gsub('%%', '%%%%')
  return buf
end

--- Shows lines written by this plugin and returns their buffer.
function M.page(name, lines, label)
  return create(name, table.concat(lines, '\n'), label or 'NowSync ' .. name, {})
end

--- Shows script text with its line endings and returns its buffer.
function M.show(name, text, label)
  local _, all = text:gsub('\n', '')
  local _, long = text:gsub('\r\n', '')
  local dos = long > 0 and long == all
  -- Hiding a carriage return would hide a change of the text.
  local ending = dos and ' CRLF' or long > 0 and ' mixed CRLF and LF' or ' LF'
  local complete = text:sub(-1) == '\n'
  return create(name, dos and text:gsub('\r\n', '\n') or text,
    (label or name) .. ending .. (complete and '' or ' [noeol]'),
    { fileformat = dos and 'dos' or 'unix', endofline = complete, fixeol = false })
end

--- Compares the sides, which are {name, text}, next to each other.
function M.compare(sides)
  local bufs = {}
  for index, side in ipairs(sides) do
    if index > 1 then vim.cmd('rightbelow vsplit') end
    bufs[index] = M.show(side[1], side[2])
    vim.cmd.diffthis()
  end
  return bufs
end

--- Opens a tab with a page above the compared sides. The page has the cursor.
--- Returns all buffers, the page first.
function M.review(name, lines, sides)
  vim.cmd('tab split')
  local win = api.nvim_get_current_win()
  local bufs = { M.page(name, lines) }
  vim.cmd('belowright split')
  vim.list_extend(bufs, M.compare(sides))
  api.nvim_set_current_win(win)
  api.nvim_win_set_height(win, #lines + 1)
  return bufs
end

function M.close(bufs)
  for _, buf in ipairs(bufs) do
    if api.nvim_buf_is_valid(buf) then api.nvim_buf_delete(buf, { force = true }) end
  end
end

return M
