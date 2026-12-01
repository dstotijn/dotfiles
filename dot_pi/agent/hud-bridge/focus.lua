local block, err = rex.session.describe_block{ block_id = rex.block_id }
if not block then error(err, 0) end
local window_id = block.block.window_id
if not window_id then error("The agent block is not in a Rex window", 0) end

local focused, focus_err = rex.session.focus_block{ block_id = rex.block_id }
if not focused then error(focus_err, 0) end
rex.client.queue("session.select", { session_id = rex.session_id, window_id = window_id })
