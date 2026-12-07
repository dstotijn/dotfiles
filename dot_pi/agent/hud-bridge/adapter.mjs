import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkDirectory, encode, readRecords, socketPath, validMatter } from "./protocol.mjs";

const run = promisify(execFile);
const deadline = 350; // HUD waits 500 ms for an acknowledgement.
const focusScript = fileURLToPath(new URL("./focus.lua", import.meta.url));
const connections = new Set();
const workers = new Map();
let watchDeadline;

function watchPulse() {
  clearTimeout(watchDeadline);
  watchDeadline = setTimeout(() => {
    console.error("HUD stall watch: no orchestrator check-in for 30 seconds; stall alerts are not being delivered");
  }, 30_000).unref();
}

async function focus(worker) {
  if (!worker.block) throw new Error("This Pi session is not in Rex");
  try {
    await run("rex", ["--autostart=false", "--timeout", `${deadline}ms`, "do", "-s", worker.block, "-b", worker.block, focusScript], {
      timeout: deadline,
    });
  } catch (error) {
    throw new Error(error.stderr?.trim() || (error.killed ? "Rex focus timed out" : error.message));
  }
}

function steer(worker, message) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const finish = (error) => {
      clearTimeout(timer);
      worker.pending.delete(id);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error("Pi did not confirm the steering request")), deadline);
    worker.pending.set(id, finish);
    worker.socket.write(encode({ action: "steer", id, message }));
  });
}

async function request({ action, thread_id, message, db }) {
  if (action === "stall-snapshot") {
    if (typeof db !== "string" || !isAbsolute(db)) throw new Error("Expected an absolute HUD database path");
    watchPulse();
    return { workers: [...workers.values()]
      .filter((worker) => !worker.socket.destroyed && (worker.db == null || worker.db === db))
      .map(({ threadId, run }) => ({ threadId, run })) };
  }
  if (!validMatter(thread_id)) throw new Error("Expected a HUD matter ID");
  if (action !== "focus" && action !== "steer" && action !== "lookup") throw new Error("Unknown agent action");
  if (action === "steer" && (typeof message !== "string" || !message.trim())) {
    throw new Error("Expected a nonempty steering message");
  }
  const matches = [...workers.values()].filter((worker) => worker.threadId === thread_id && !worker.socket.destroyed);
  if (action === "lookup") return { blocks: matches.map((worker) => worker.block ?? null) };
  if (matches.length === 0) throw new Error("No live Pi session is linked to this matter");
  if (matches.length !== 1) throw new Error("Multiple live Pi sessions are linked to this matter");
  if (action === "focus") await focus(matches[0]);
  else await steer(matches[0], message);
}

// A crash leaves the socket file behind, and listen then fails with EADDRINUSE. Remove it only when no adapter
// answers on it, so a second adapter still refuses to start next to a live one.
async function clearStaleSocket() {
  try {
    if (!lstatSync(socketPath).isSocket()) return;
  } catch {
    return;
  }
  const live = await new Promise((resolve) => {
    const probe = connect(socketPath);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => resolve(false));
  });
  if (!live) unlinkSync(socketPath);
}

const server = createServer((socket) => {
  connections.add(socket);
  let first = true;
  const handshake = setTimeout(() => socket.destroy(), 1000);
  const reply = (record) => socket.end(encode(record));
  const fail = (error) => reply({ ok: false, error: error.message.slice(0, 1000) });
  socket.on("error", () => socket.destroy());
  socket.once("close", () => {
    clearTimeout(handshake);
    connections.delete(socket);
    const worker = workers.get(socket);
    workers.delete(socket);
    if (worker) {
      for (const finish of worker.pending.values()) finish(new Error("Pi disconnected before acknowledging steering"));
    }
  });
  readRecords(socket, (record) => {
    if (!first) {
      const worker = workers.get(socket);
      if (worker && record.action === "run-state") {
        if (!["running", "settled", "error", "aborted"].includes(record.state) ||
            !Number.isSafeInteger(record.failures) || record.failures < 0) {
          return fail(new Error("Invalid Pi run state"));
        }
        worker.run = { state: record.state, failures: record.failures, epoch: randomUUID() };
        return;
      }
      const finish = worker?.pending.get(record.id);
      if (record.action !== "ack" || !finish) return;
      finish(record.ok === true ? undefined : new Error("Pi rejected the steering request"));
      return;
    }
    first = false;
    clearTimeout(handshake);
    if (record.action !== "register") {
      request(record).then((result) => reply({ ok: true, ...result }), fail);
      return;
    }
    if (!validMatter(record.thread_id) || (record.block != null &&
      !(typeof record.block === "string" && /^block:[0-9a-f-]{36}$/.test(record.block))) ||
      (record.db != null && !(typeof record.db === "string" && isAbsolute(record.db)))) {
      fail(new Error("Invalid Pi registration"));
      return;
    }
    workers.set(socket, { socket, threadId: record.thread_id, block: record.block, db: record.db, pending: new Map() });
    socket.write(encode({ action: "registered" }));
  }, fail);
});

try {
  if (!isAbsolute(socketPath)) throw new Error("HUD_AGENT_SOCKET must be an absolute path");
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  checkDirectory(socketPath);
  server.on("error", (error) => {
    console.error(`HUD agent adapter: ${error.message}`);
    process.exitCode = 1;
  });
  await clearStaleSocket();
  server.listen(socketPath, () => console.log(`HUD agent adapter listening on ${socketPath}`));
} catch (error) {
  console.error(`HUD agent adapter: ${error.message}`);
  process.exitCode = 1;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close();
    for (const socket of connections) socket.destroy();
  });
}
