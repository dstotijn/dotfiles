rex.bind("ctrl+space>shift+s", "client.settings")
rex.bind("ctrl+space>r", "client.config.reload")
rex.bind("ctrl+space>shift+r", "client.mode.enter", { name = "resize" })

rex.mode("resize", { exclusive = true })
rex.bind("resize/enter", "client.mode.exit")
rex.bind("resize/escape", "client.mode.exit")
rex.bind("resize/left", "pane.resize", { direction = "left" })
rex.bind("resize/down", "pane.resize", { direction = "down" })
rex.bind("resize/up", "pane.resize", { direction = "up" })
rex.bind("resize/right", "pane.resize", { direction = "right" })

local function cycle_tab(session_id, step)
  if not session_id then return end
  local view, err = rex.session.view{ session_id = session_id }
  if not view then error(err, 0) end
  local windows = view.windows or {}

  local function select_tab(id, window)
    rex.client.queue("session.select", { session_id = id, window_id = window.window_id })
  end

  for i, window in ipairs(windows) do
    if window.window_id == view.active_window_id then
      local adjacent = windows[i + step]
      if adjacent then
        select_tab(session_id, adjacent)
        return
      end
      break
    end
  end

  local listed, list_err = rex.call("session.list")
  if not listed then error(list_err, 0) end
  local sessions = listed.sessions or {}
  for i, session in ipairs(sessions) do
    if session.session_id == session_id then
      for offset = 1, #sessions - 1 do
        local next_session = sessions[(i - 1 + offset * step) % #sessions + 1]
        local next_view = rex.session.view{ session_id = next_session.session_id }
        local tabs = next_view and next_view.windows or {}
        local first = tabs[step == 1 and 1 or #tabs]
        if first then
          select_tab(next_session.session_id, first)
          return
        end
      end
      break
    end
  end

  local first = windows[step == 1 and 1 or #windows]
  if first and first.window_id ~= view.active_window_id then
    select_tab(session_id, first)
  end
end

rex.action{
  name = "next_tab_across_sessions",
  title = "Next Tab Across Sessions",
  run = function(ctx) cycle_tab(ctx.session_id, 1) end,
}
rex.action{
  name = "previous_tab_across_sessions",
  title = "Previous Tab Across Sessions",
  run = function(ctx) cycle_tab(ctx.session_id, -1) end,
}

rex.bind("shift+f2", "session.previous")
rex.bind("shift+f1", "session.next")
rex.bind("ctrl+alt+shift+cmd+j", "next_tab_across_sessions")
rex.bind("ctrl+alt+shift+cmd+k", "previous_tab_across_sessions")
rex.bind("ctrl+alt+shift+cmd+n", "pane.focus_next")
rex.bind("ctrl+alt+shift+cmd+p", "pane.focus_previous")
rex.bind("ctrl+alt+shift+cmd+h", "pane.focus", { direction = "left" })
rex.bind("ctrl+alt+shift+cmd+l", "pane.focus", { direction = "right" })
rex.bind("ctrl+alt+shift+cmd+m", "pane.zoom")
rex.bind("ctrl+alt+shift+cmd+o", "client.tab.new")
rex.bind("ctrl+alt+shift+cmd+i", "pane.split", { direction = "right" })
rex.bind("ctrl+alt+shift+cmd+u", "pane.split", { direction = "down" })
rex.bind("ctrl+alt+shift+cmd+tab", "client.tab.next")
rex.bind("ctrl+space>n", "session.new")
rex.bind("ctrl+space>shift+n", "session.new")
rex.bind("ctrl+space>shift+h", "client.tab.previous")
rex.bind("shift+f5", "client.tab.previous")
rex.bind("ctrl+space>shift+l", "client.tab.next")
rex.bind("shift+f6", "client.tab.next")
rex.bind("shift+f11", "client.tab.next")
rex.bind("ctrl+space>t", "client.tab.new")
rex.bind("ctrl+space>c", "client.tab.new")
rex.bind("shift+f8", "client.tab.new")
rex.bind("ctrl+space>tab", "pane.focus_next")
rex.bind("shift+f3", "pane.focus_next")
rex.bind("ctrl+space>shift+tab", "pane.focus_previous")
rex.bind("shift+f4", "pane.focus_previous")
rex.bind("ctrl+space>h", "pane.focus", { direction = "left" })
rex.bind("ctrl+space>l", "pane.focus", { direction = "right" })
rex.bind("ctrl+space>v", "pane.split", { direction = "right" })
rex.bind("shift+f9", "pane.split", { direction = "right" })
rex.bind("ctrl+space>s", "pane.split", { direction = "down" })
rex.bind("shift+f10", "pane.split", { direction = "down" })
rex.bind("ctrl+space>z", "pane.zoom")
rex.bind("shift+f7", "pane.zoom")
rex.bind("ctrl+space>x", "client.tab.close")
rex.bind("ctrl+space>shift+x", "pane.close")
rex.bind("ctrl+space>alt+h", "pane.move", { direction = "left" })
rex.bind("ctrl+space>alt+j", "pane.move", { direction = "down" })
rex.bind("ctrl+space>alt+k", "pane.move", { direction = "up" })
rex.bind("ctrl+space>alt+l", "pane.move", { direction = "right" })

rex.bind("ctrl+space>ctrl+space", "pane.send_key", { key = "ctrl+space" })

rex.set("resume.trust.pi_plain", {
  command = { "pi", "--session", rex.match.uuid },
})

local home = os.getenv("HOME")
local hud_command = {
  "/usr/bin/env",
  "HUD_AGENT_SOCKET=" .. home .. "/.local/state/hud-agent/adapter.sock",
  home .. "/projects/hud/target/release/hud",
  "--db", home .. "/.local/share/hud/orchestrator.sqlite3", "--actor", "david", "tui",
}

rex.action{
  name = "orchestrator_hud",
  title = "Open HUD to the Right of the Orchestrator",
  run = function(ctx)
    local block, err = rex.session.describe_block{ block_id = ctx.block_id }
    if not block then error(err, 0) end
    local blocks, list_err = rex.session.list_blocks{}
    if not blocks then error(list_err, 0) end
    for _, pane in ipairs(blocks.blocks or {}) do
      if pane.window_id == block.block.window_id and pane.label == "Orchestrator HUD" then
        return { block_id = pane.block_id, already_open = true }
      end
    end
    local split, split_err = rex.session.new_split{
      anchor_id = ctx.block_id,
      direction = "horizontal",
      side = "after",
      ratio = 0.63,
      focus = false,
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell",
        label = "Orchestrator HUD",
        options = { shell = "none", command = hud_command },
      },
    }
    if not split then error(split_err, 0) end
    return split
  end,
}
