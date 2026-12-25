-- The files of the workspace as a tree: instance, scope, table, file. A folder
-- is read when it is opened.
local api = vim.api
local buffers = require('nowsync_client.buffers')
local connection = require('nowsync_client.connection')
local messages = require('nowsync_client.messages')
local scratch = require('nowsync_client.scratch')
local M = {}

-- Files are below instance, scope and table.
local depth = 4

local tree -- {buf, top, rows, visit}

-- Entries can be replaced while the tree stays open.
local function present(node)
  while node.depth > 0 do
    local stat = vim.uv.fs_lstat(node.path)
    if not stat or stat.type ~= (node.folder and 'directory' or 'file') then return false end
    node = node.parent
  end
  return true
end

--- Reads one folder.
local function children(node)
  local list = {}
  if not present(node) then return list end
  for name, kind in vim.fs.dir(node.path) do
    local wanted = node.depth + 1 == depth and 'file' or 'directory'
    -- Names with a dot in front are temporary files of the service.
    if kind == wanted and name:sub(1, 1) ~= '.' then
      list[#list + 1] = { parent = node, name = name, path = node.path .. '/' .. name,
        depth = node.depth + 1, folder = kind == 'directory' }
    end
  end
  table.sort(list, function(a, b)
    local x, y = a.name:lower(), b.name:lower()
    if x ~= y then return x < y end
    return a.name < b.name
  end)
  return list
end

function M.instances()
  local root = connection.status.root
  local origins = {}
  if root then
    for _, node in ipairs(children({ path = root, depth = 0 })) do
      if node.name:match('^[a-z0-9][a-z0-9%-]*$') then
        table.insert(origins, 'https://' .. node.name .. '.service-now.com')
      end
    end
  end
  return origins
end

-- Match literal entries at each level, excluding links and traversal.
local function lookup(relative)
  local root = connection.status.root
  if not root then return end
  local node = { path = vim.fs.normalize(root), depth = 0, folder = true }
  for part in relative:gmatch('[^/]+') do
    if not node.folder then return end
    local found
    for _, child in ipairs(children(node)) do
      if child.name == part then found = child break end
    end
    if not found then return end
    node = found
  end
  return node
end

function M.files(prefix)
  prefix = prefix:gsub('\\([ \\])', '%1')
  local folder = prefix:match('^.*/') or ''
  local node = lookup(folder)
  local matches = {}
  if node and node.folder then
    for _, child in ipairs(children(node)) do
      local path = folder .. child.name .. (child.folder and '/' or '')
      if vim.startswith(path, prefix) and messages.printable(path) then
        table.insert(matches, vim.fn.escape(path, ' \\'))
      end
    end
  end
  return matches
end

function M.open(relative)
  if not relative then return M.show() end
  local node = lookup(relative)
  if not node or node.folder or not buffers.open(node.path) then
    messages.warn('Choose a workspace file with :NowSyncLocal open and Tab')
  end
end

local function line(node)
  local sign = node.folder and (node.children and '- ' or '+ ') or '  '
  return ('  '):rep(node.depth - 1) .. sign .. vim.fn.strtrans(node.name) .. (node.folder and '/' or '')
    .. (node.state and '  ' .. node.state or '')
end

local function mark(node, state)
  node.state = state
  -- The folder may have been closed meanwhile.
  if tree.rows[node.row] == node then scratch.change(tree.buf, node.row - 1, node.row, { line(node) }) end
end

local look

local function ask(node)
  local mine = tree
  node.visit = tree.visit
  if not present(node) then return mark(node, 'unavailable') end
  local path = vim.uv.fs_realpath(node.path) or node.path
  if not messages.printable(path) then return mark(node, 'no record') end
  mine.pending = mine.pending + 1
  local visit = mine.visit
  connection.request('workspace.resolve', { path = path }, function(err, record)
    if tree ~= mine then return end
    mine.pending = mine.pending - 1
    vim.schedule(function() if tree == mine then look() end end)
    if node.visit ~= visit then return end
    if not err then return mark(node, buffers.unsaved(node.path) and 'unsaved' or record.state) end
    mark(node, err.outcome == 'not_in_workspace' and 'no record' or 'state unknown')
  end)
end

--- Asks for the states of the files on the screen that were not asked for since
--- the last visit. A workspace can have thousands of others.
function look()
  local win = vim.fn.win_findbuf(tree.buf)[1]
  if not win then return end
  for row = vim.fn.line('w0', win), vim.fn.line('w$', win) do
    if tree.pending >= 4 then break end
    local node = tree.rows[row]
    if node and not node.folder and node.visit ~= tree.visit then ask(node) end
  end
end

local function draw()
  local rows, lines = {}, {}
  local function add(node)
    for _, child in ipairs(node.children or {}) do
      rows[#rows + 1] = child
      child.row = #rows
      lines[#lines + 1] = line(child)
      add(child)
    end
  end
  add(tree.top)
  tree.rows = rows
  if #lines == 0 then lines[1] = 'The workspace is empty' end
  scratch.change(tree.buf, 0, -1, lines)
  look()
end

local function read_again(node)
  local open = {}
  for _, child in ipairs(node.children) do open[child.name] = child.children end
  node.children = children(node)
  for _, child in ipairs(node.children) do
    if open[child.name] then
      child.children = open[child.name]
      read_again(child)
    end
  end
end

--- Reads the open folders again.
function M.reload()
  if not tree then return end
  read_again(tree.top)
  draw()
end

local function enter(node)
  if node.folder then
    node.children = not node.children and children(node) or nil
    draw()
  elseif not present(node) or not buffers.open(node.path) then
    messages.warn('this file cannot be read. Press R to read the folders again')
  end
end

--- Sends a request about the file and calls done(result, name).
local function request(method, node, done)
  if not present(node) then return messages.warn('this file cannot be read. Press R to read the folders again') end
  local name = vim.fn.strtrans(node.name)
  local path = vim.uv.fs_realpath(node.path) or node.path
  if not messages.printable(path) then return messages.warn(name .. ': ' .. messages.explain({ outcome = 'not_in_workspace' })) end
  connection.request(method, { path = path }, function(err, result)
    if err then return messages.warn(name .. ': ' .. messages.explain(err)) end
    done(result, name)
  end)
end

local function compare(node)
  request('field.diff', node, function(result) buffers.diff(nil, result) end)
end

local function refresh(node)
  local mine = tree
  request('field.refresh', node, function(result, name)
    if result.state == 'local_changes' then
      messages.warn(name .. ': your changes were kept. Press d to compare')
    else
      if result.state ~= 'unchanged' then buffers.written({ node.path }) end
      messages.info(name .. ': ' .. result.state)
    end
    if tree == mine then
      node.visit = nil
      look()
    end
  end)
end

--- Maps a key to what it does with the line under the cursor.
local function map(key, run, folders)
  vim.keymap.set('n', key, function()
    local node = tree.rows[api.nvim_win_get_cursor(0)[1]]
    if node and (folders or not node.folder) then run(node) end
  end, { buffer = tree.buf })
end

local function create(root)
  vim.cmd('topleft vsplit')
  api.nvim_win_set_width(0, math.min(50, math.floor(vim.o.columns / 2)))
  local top = { path = vim.fs.normalize(root), depth = 0 }
  top.children = children(top)
  local keys = 'Enter open, d compare, r refresh, R reload'
  tree = { buf = scratch.page('explorer', {}, keys), top = top, visit = 1, pending = 0 }
  map('<CR>', enter, true)
  map('d', compare)
  map('r', refresh)
  vim.keymap.set('n', 'R', M.reload, { buffer = tree.buf })
  api.nvim_create_autocmd('WinScrolled', { buffer = tree.buf, callback = look })
  api.nvim_create_autocmd('BufEnter', { buffer = tree.buf, callback = function()
    tree.visit = tree.visit + 1
    look()
  end })
  api.nvim_create_autocmd('BufWipeout', { buffer = tree.buf, callback = function() tree = nil end })
  draw()
end

local function focus()
  local win = tree and vim.fn.win_findbuf(tree.buf)[1]
  if win then api.nvim_set_current_win(win) end
  return win
end

function M.show()
  if focus() then return end
  connection.ready(function(err)
    if err then return messages.warn(messages.explain(err)) end
    -- The command may have been given twice while connecting.
    if not focus() then create(connection.status.root) end
  end)
end

return M
