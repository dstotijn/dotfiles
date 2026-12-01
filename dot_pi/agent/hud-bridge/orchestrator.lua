local args = rex.args
local function require_result(value, err)
  if not value then error(err, 0) end
  return value
end

local sessions = require_result(rex.call("session.attach_all", { event_scope = "session" }))
for _, session in ipairs(sessions.sessions or {}) do
  if session.label == args.label then
    error("Rex already has a session named " .. args.label .. "; check it before starting another orchestrator", 0)
  end
  local blocks = require_result(rex.session.list_blocks{ session_id = session.session_id })
  for _, block in ipairs(blocks.blocks or {}) do
    if block.label == args.agent_label then
      error("This orchestrator already has a Rex pane; check it before starting another", 0)
    end
  end
end

local function pane(label, command)
  return rex.layout.block{
    flavor = "com.superlogical.terminal.shell",
    label = label,
    options = {
      shell = "none",
      cwd = args.cwd,
      command = command,
      exit = { on_completion = false },
    },
  }
end

return require_result(rex.call("session.create", {
  label = args.label,
  initial_windows = {{
    window_label = "Orchestrator",
    layout = rex.layout.horizontal(0.63,
      pane(args.agent_label, args.pi),
      pane("Orchestrator HUD", args.hud)),
  }},
}))
