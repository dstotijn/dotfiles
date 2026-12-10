// Run with Node 24: HUD_BIN=/absolute/path/to/hud node --test tests/hud-stalls.mjs
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

// Only tool schema constructors are stubbed. Both extensions run unmodified against the real socket and HUD CLI.
const schemaStubs = {
  "@earendil-works/pi-ai": "export const StringEnum = () => ({})",
  typebox: "export const Type = new Proxy({}, { get: () => () => ({}) })",
};
registerHooks({
  resolve(specifier, context, next) {
    const source = schemaStubs[specifier];
    return source ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true } : next(specifier, context);
  },
});

const run = promisify(execFile);

function fakePi(id, flags) {
  const handlers = new Map(), entries = [], delivered = [], warnings = [];
  const pi = {
    registerTool() {}, registerCommand() {}, registerFlag() {},
    getFlag: (name) => flags[name],
    on: (event, handler) => handlers.set(event, handler),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    sendMessage(message, options) {
      delivered.push({ ...message, options });
      entries.push({ type: "custom_message", ...message });
    },
    async exec(bin, args, options) {
      try { return { code: 0, ...await run(bin, args, options) }; }
      catch (error) { return { code: 1, stderr: error.message }; }
    },
  };
  const ctx = {
    ui: { setStatus() {}, notify: (message, level) => { if (level === "warning") warnings.push(message); } },
    isIdle: () => !ctx.busy,
    hasPendingMessages: () => false,
    sessionManager: { getEntries: () => [...entries], getSessionId: () => id },
  };
  return { pi, ctx, delivered, warnings, emit: (name, event = {}) => handlers.get(name)?.(event, ctx) };
}

async function until(predicate, timeout = 8000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await sleep(20);
  }
  assert.fail("Timed out waiting for expected HUD state or delivery");
}

test("HUD stall alerts reach only the orchestrator and only once per episode", { timeout: 45_000 }, async (t) => {
  const bin = process.env.HUD_BIN;
  assert.ok(bin && isAbsolute(bin), "Set HUD_BIN to an absolute path to the HUD CLI");
  const dir = mkdtempSync(join(tmpdir(), "hudstalls-"));
  const db = join(dir, "temp.sqlite3");
  const socketPath = join(dir, "adapter.sock");
  const env = { HUD_DB: db, HUD_AGENT_SOCKET: socketPath, REX_BLOCK: undefined };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const sessions = [];
  const adapter = spawn(process.execPath, [new URL("../dot_pi/agent/hud-bridge/adapter.mjs", import.meta.url).pathname], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const adapterExit = once(adapter, "exit");
  t.after(async () => {
    for (const session of sessions) session.emit("session_shutdown");
    adapter.kill();
    await adapterExit;
    rmSync(dir, { recursive: true, force: true });
  });
  await until(() => existsSync(socketPath));

  const { default: link } = await import("../dot_pi/agent/extensions/hud-link.ts");
  const { default: watch } = await import("../dot_pi/agent/extensions/hud-watch.ts");
  const { workerSnapshot } = await import("../dot_pi/agent/hud-bridge/stalls.mjs");
  const hud = (...args) => JSON.parse(execFileSync(bin, ["--db", db, "--json", "--actor", "test-agent", ...args], { encoding: "utf8" }));
  const create = (id, title = id) => hud("create", id, "--title", title, "--owner", "worker", "--headline", "Starting");
  const start = (id, extension, flags) => {
    const session = fakePi(id, flags);
    sessions.push(session);
    extension(session.pi);
    session.emit("session_start", { reason: "startup" });
    return session;
  };
  const worker = (id) => start(`worker-${id}`, link, { "hud-matter": id });

  for (const id of ["orphan", "idle", "blocked", "peer", "broken", "human-question", "unlinked-question",
    "process", "unlinked-process", "busy", "closed", "legacy"]) {
    create(id, id === "peer" ? "Peer handoff" : id);
  }
  hud("update", "blocked", "--state", "waiting", "--waiting-on", "Peer handoff");
  hud("update", "process", "--state", "waiting", "--waiting-on", "build process");
  hud("update", "unlinked-process", "--state", "waiting", "--waiting-on", "external review");
  hud("update", "closed", "--state", "done", "--on-behalf-of", "Test operator");
  hud("ask", "human-question", "--question", "Is this approved?");
  hud("ask", "unlinked-question", "--question", "Should work start?");
  const legacy = createConnection(socketPath);
  t.after(() => legacy.destroy());
  legacy.on("error", () => legacy.destroy());
  await once(legacy, "connect");
  legacy.write('{"action":"register","thread_id":"legacy"}\n');
  await once(legacy, "data");
  const idle = worker("idle");
  const blocked = worker("blocked");
  worker("peer");
  const broken = worker("broken");
  worker("human-question");
  worker("process");
  const busy = worker("busy");
  const settle = (session, outcome) => {
    session.emit("agent_before_settle", { outcome });
    session.emit("agent_settled", { aborted: false });
  };
  await until(async () => {
    const workers = await workerSnapshot(db);
    return workers.length === 8 && workers.filter((w) => w.run).length === 7;
  });
  settle(idle, "completed");
  settle(blocked, "completed");
  busy.emit("agent_start");
  await until(() => hud("show", "idle").state === "waiting");

  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const orch = start("orch", watch, { "orchestrator-cursor": "0" });
  orch.ctx.busy = true;
  const alerts = () => orch.delivered.filter((m) => m.customType === "hud-stalls");
  await sleep(3500); // First observation, even though the orchestrator is busy.
  assert.equal(alerts().length, 0);
  now += 60_001;
  orch.ctx.busy = false;
  await until(() => alerts().length === 1);
  const payload = (message) => JSON.parse(message.content.split("\n").slice(1).join("\n"));
  assert.deepEqual(payload(alerts()[0]), [{ matter_id: "orphan", kind: "no_live_session" }]);

  broken.emit("agent_start");
  broken.emit("agent_end", { messages: [{ role: "assistant", stopReason: "error" }] });
  await until(async () => (await workerSnapshot(db)).find((w) => w.threadId === "broken")?.run.state === "running");
  settle(broken, "error");
  await until(async () => (await workerSnapshot(db)).find((w) => w.threadId === "broken")?.run.failures === 1);
  broken.emit("agent_start");
  settle(broken, "error");
  now += 4 * 60_000;
  await until(() => alerts().length === 2);
  assert.deepEqual(payload(alerts()[1]).sort((a, b) => a.matter_id.localeCompare(b.matter_id)), [
    { matter_id: "blocked", kind: "waiting_on_idle_agent", waiting_on_matter_id: "peer" },
    { matter_id: "broken", kind: "provider_error", consecutive_failures: 2 },
    { matter_id: "idle", kind: "settled_without_question" },
  ]);
  assert.deepEqual(alerts()[1].options, { triggerTurn: true, deliverAs: "followUp" });
  hud("update", "orphan", "--headline", "Still open");
  await sleep(3500);
  assert.equal(alerts().length, 2);
  assert.ok(sessions.filter((session) => session !== orch).every((session) => !session.delivered.length));

  now += 10 * 60_000;
  await until(() => alerts().length === 3);
  assert.deepEqual(payload(alerts()[2]), [{ matter_id: "unlinked-process", kind: "no_live_session" }]);

  // Adapter loss must not produce a fleet-wide no-session alert or prevent delivery of David's updates.
  const before = orch.delivered.length;
  adapter.kill();
  await adapterExit;
  execFileSync(bin, ["--db", db, "--actor", "human", "update", "orphan", "--headline", "Human update"]);
  await until(() => orch.warnings.some((m) => m.includes("stalls unavailable")) && orch.delivered.length > before);
  assert.equal(orch.delivered.at(-1).customType, "hud-events");
  assert.equal(alerts().length, 3);
});
