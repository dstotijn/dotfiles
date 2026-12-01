local args = rex.args
local session_id
local function require_result(value, err)
  if not value then error(err, 0) end
  return value
end

local sessions = require_result(rex.call("session.attach_all", { event_scope = "session" }))
for _, session in ipairs(sessions.sessions or {}) do
  if session.label == args.repository then
    if session_id then error("More than one Rex session matches " .. args.repository, 0) end
    session_id = session.session_id
  end
  local blocks = require_result(rex.session.list_blocks{ session_id = session.session_id })
  for _, block in ipairs(blocks.blocks or {}) do
    local work, matter = (block.label or ""):match("^delegate:(%x+):(%x+)$")
    if work == args.work or matter == args.matter then
      error("A Rex delegate tab already owns this worktree or HUD matter; close the old tab before restarting", 0)
    end
  end
end

if not args.command then return { session_id = session_id } end

local window = {
  window_label = args.label,
  layout = rex.layout.block{
    flavor = "com.superlogical.terminal.shell",
    label = "delegate:" .. args.work .. ":" .. args.matter,
    options = {
      shell = "none",
      cwd = args.cwd,
      command = args.command,
      exit = { on_completion = false },
    },
  },
}
local opened
if session_id then
  window.session_id = session_id
  window.focus = false
  opened = require_result(rex.session.new_window(window))
else
  local session = require_result(rex.call("session.create", { label = args.repository, initial_windows = { window } }))
  session_id = session.session_id
  opened = session.initial_windows[1]
end
return { session_id = session_id, window_id = opened.window_id, block_id = opened.block_ids[1] }
