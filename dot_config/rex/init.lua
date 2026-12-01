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

rex.bind("shift+f2", "session.previous")
rex.bind("shift+f1", "session.next")
rex.bind("ctrl+alt+shift+cmd+j", "session.next")
rex.bind("ctrl+alt+shift+cmd+k", "session.previous")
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
  "--db", home .. "/.local/share/hud/orchestrator.sqlite3", "tui",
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
