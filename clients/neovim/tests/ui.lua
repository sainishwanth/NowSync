-- What a user does and sees, for the tests of the commands.
local M = {}

--- Answers every question with the item that contains the text, or with none.
--- Returns the list of what was asked.
function M.choose(text)
  local asked = {}
  vim.ui.select = function(items, options, done)
    local labels = vim.tbl_map(options.format_item or tostring, items)
    asked[#asked + 1] = { items = labels, prompt = options.prompt }
    for index, label in ipairs(labels) do
      if text and label:find(text, 1, true) then return done(items[index], index) end
    end
    done(nil, nil)
  end
  return asked
end

function M.enter() vim.cmd.normal(vim.keycode('<CR>')) end

--- The text in each window of this tab.
function M.shown()
  local texts = {}
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    texts[#texts + 1] = table.concat(vim.api.nvim_buf_get_lines(vim.api.nvim_win_get_buf(win), 0, -1, false), '\n')
  end
  return texts
end

function M.tabs(t, count)
  t.wait(count .. ' tabs', function() return #vim.api.nvim_list_tabpages() == count end)
end

--- How often this was asked and not yet taken with next(). A question to the
--- editor and its answer make sure that everything sent before has arrived.
function M.sent(t, s, method)
  s:call('editor.state', { path = t.dir })
  return #vim.tbl_filter(function(request) return request.method == method end, s.requests)
end

return M
