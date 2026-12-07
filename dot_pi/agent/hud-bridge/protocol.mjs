import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export const socketPath = process.env.HUD_AGENT_SOCKET || join(homedir(), ".local/state/hud-agent/adapter.sock");
export const idleWaitingOn = "Pi session idle, waiting for input";
export const validMatter = (id) => typeof id === "string" && /^[A-Za-z0-9._:/-]+$/.test(id);
export const encode = (record) => `${JSON.stringify(record)}\n`;

export function checkDirectory(path) {
  if (!isAbsolute(path)) throw new Error("HUD_AGENT_SOCKET must be an absolute path");
  const dir = lstatSync(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077) !== 0) {
    throw new Error("HUD_AGENT_SOCKET must be in a private directory you own (mode 0700)");
  }
}

export function readRecords(socket, receive, invalid) {
  let partial = Buffer.alloc(0);
  let failed = false;
  socket.on("data", (chunk) => {
    if (failed) return;
    try {
      let start = 0;
      while (start < chunk.length) {
        const lf = chunk.indexOf(10, start);
        const end = lf === -1 ? chunk.length : lf;
        if (partial.length + end - start > 64 * 1024) throw new Error("Message is too large");
        partial = Buffer.concat([partial, chunk.subarray(start, end)]);
        if (lf === -1) return;
        const record = JSON.parse(partial.toString("utf8"));
        partial = Buffer.alloc(0);
        if (!record || typeof record !== "object" || Array.isArray(record)) {
          throw new Error("Expected a JSON object");
        }
        receive(record);
        start = end + 1;
      }
    } catch (error) {
      failed = true;
      invalid(error);
    }
  });
}
