// Run with Node 24: HUD_BIN=/absolute/path/to/hud node --test tests/hud-reattach.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

// Exercise the real extension, adapter and HUD CLI; the fake Pi records extension API calls.
registerHooks({
  resolve(specifier, context, next) {
    const source = {
      "@earendil-works/pi-ai": "export const StringEnum = () => ({})",
      typebox: "export const Type = new Proxy({}, { get: () => () => ({}) })",
    }[specifier];
    return source ? { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true } : next(specifier, context);
  },
});

async function startPi(t, extension, id) {
  const handlers = new Map(), commands = new Map(), tools = new Map();
  const entries = [], messages = [], warnings = [], statuses = [];
  const ctx = {
    isIdle: () => true,
    ui: { setStatus: (_key, value) => statuses.push(value), notify: (message, level) => {
      if (level === "warning") warnings.push(message);
    } },
    sessionManager: { getEntries: () => [...entries], getSessionId: () => id },
  };
  extension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand: (name, { handler }) => commands.set(name, handler),
    registerTool: ({ name, execute }) => tools.set(name, execute),
    registerFlag() {}, getFlag() {},
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    sendMessage: (message) => messages.push(message),
  });
  const shutdown = () => handlers.get("session_shutdown")({}, ctx);
  t.after(shutdown);
  await handlers.get("session_start")({ reason: "startup" }, ctx);
  return { entries, messages, warnings, statuses, shutdown,
    link: (id) => commands.get("hud-link")(id, ctx),
    steer: (params) => tools.get("hud_steer")("test", params),
    show: () => tools.get("hud_show")("test", {}),
  };
}

async function until(predicate, description) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    if (await predicate()) return;
    await sleep(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

test("reattach a replacement and replay only one saved answer on the verified route", { timeout: 25_000 }, async (t) => {
  const bin = process.env.HUD_BIN;
  assert.ok(bin && isAbsolute(bin), "Set HUD_BIN to an absolute path to the HUD CLI");
  const dir = mkdtempSync(join(tmpdir(), "hud-reattach-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "dashboard.sqlite3");
  const otherDb = join(dir, "other.sqlite3");
  const socketPath = join(dir, "adapter.sock");
  for (const [key, value] of Object.entries({ HUD_DB: db, HUD_AGENT_SOCKET: socketPath, REX_BLOCK: undefined })) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const cli = (db, ...args) => JSON.parse(execFileSync(bin,
    ["--db", db, "--json", "--actor", "test-operator", ...args], { encoding: "utf8" }));
  const hud = (...args) => cli(db, ...args);
  const matter = "fictional-release";
  const sibling = "fictional-parent";
  for (const id of [matter, sibling]) {
    hud("create", id, "--title", id, "--owner", "test-worker", "--headline", "Starting");
  }
  const ask = (id, question, ...args) => hud("ask", id, "--question", question, ...args).pending_question.id;
  const answer = (id, questionId, text) => hud("answer", id, "--question-id", String(questionId), "--text", text);
  const { default: extension } = await import("../dot_pi/agent/extensions/hud-link.ts");
  const orch = await startPi(t, extension, "test-coordinator");
  const offline = await startPi(t, extension, "test-offline");
  await offline.link(matter);
  await until(() => offline.warnings.length === 1, "adapter failure");
  assert.equal(offline.statuses.at(-1), `HUD ${matter} · not linked`);
  assert.ok(!offline.statuses.includes(`HUD ${matter} · linked`));
  assert.ok(!offline.entries.some((e) => e.customType === "hud-link"));

  const adapter = spawn(process.execPath, [new URL("../dot_pi/agent/hud-bridge/adapter.mjs", import.meta.url).pathname], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const adapterExit = once(adapter, "exit");
  t.after(async () => { adapter.kill(); await adapterExit; });
  await until(() => existsSync(socketPath), "adapter startup");
  const wire = async (record, keep = false) => {
    const socket = createConnection(socketPath);
    const { encode, readRecords } = await import("../dot_pi/agent/hud-bridge/protocol.mjs");
    try {
      const reply = await new Promise((resolve, reject) => {
        socket.once("error", reject);
        socket.once("end", () => reject(new Error("No adapter reply")));
        readRecords(socket, resolve, reject);
        socket.write(encode(record));
      });
      return { socket, reply };
    } finally {
      if (keep) t.after(() => socket.destroy()); else socket.destroy();
    }
  };
  const lookup = async () => (await wire({ action: "lookup", thread_id: matter })).reply.blocks;

  const old = await startPi(t, extension, "test-original-worker");
  await old.link(matter);
  await until(() => old.statuses.at(-1) === `HUD ${matter} · linked`, "original worker registration");
  const steerResult = await orch.steer({ matter, message: "Check the local stack" });
  assert.match(steerResult.content[0].text, /Pi accepted.*follow-through is not confirmed/);
  assert.match(old.messages[0].content, /Check the local stack/);
  old.shutdown();
  await until(async () => (await lookup()).length === 0, "original worker disconnect");

  const earlier = ask(matter, "Is an earlier revision approved?");
  answer(matter, earlier, "Earlier answer must not replay");
  const selected = ask(matter, "Is the tested revision approved?");
  answer(matter, selected, "Go ahead with the tested revision only");
  const cancelled = ask(matter, "An obsolete question?");
  const pending = ask(matter, "A different decision?", "--replace");
  const wrongMatter = ask(sibling, "Is the parent revision approved?");
  answer(sibling, wrongMatter, "Parent answer must not replay");
  await assert.rejects(orch.steer({ matter, question_id: selected }), /No live Pi session/);

  // Simulate legacy duplicates during a mixed-version rollout. Neither a reattach nor a replay can choose one.
  const legacy1 = await wire({ action: "register", thread_id: matter }, true);
  const legacy2 = await wire({ action: "register", thread_id: matter, db: otherDb }, true);
  assert.equal(legacy1.reply.action, "registered");
  assert.equal(legacy2.reply.action, "registered");
  const worker = await startPi(t, extension, "test-replacement-worker");
  await worker.link(matter);
  await until(() => worker.warnings.length === 1, "ambiguous link rejection");
  assert.match(worker.warnings[0], /already linked/);
  assert.ok(!worker.statuses.includes(`HUD ${matter} · linked`));
  assert.ok(!worker.entries.some((e) => e.customType === "hud-link"));
  await assert.rejects(orch.steer({ matter, question_id: selected }), /Multiple live Pi sessions/);
  legacy2.socket.destroy();
  await until(async () => (await lookup()).length === 1, "one legacy worker disconnecting");
  await assert.rejects(orch.steer({ matter, question_id: selected }), /No verified Pi link/);
  legacy1.socket.destroy();
  await until(async () => (await lookup()).length === 0, "remaining legacy worker disconnecting");

  await worker.link(matter);
  await until(() => worker.statuses.at(-1) === `HUD ${matter} · linked`, "replacement registration");
  assert.deepEqual(worker.messages, []);
  assert.equal((await lookup()).length, 1);
  for (const id of ["bad id", "nonexistent-matter"]) await worker.link(id);
  assert.match(worker.warnings.at(-2), /Usage/);
  assert.match(worker.warnings.at(-1), /nonexistent-matter/);
  assert.equal(worker.statuses.at(-1), `HUD ${matter} · linked`);
  assert.equal(worker.entries.filter((e) => e.customType === "hud-link").length, 1);
  assert.equal(JSON.parse((await worker.show()).content[0].text).id, matter);
  const duplicate = await wire({ action: "register", thread_id: matter, db: otherDb });
  assert.match(duplicate.reply.error, /already linked/);
  assert.equal((await lookup()).length, 1);
  for (const id of [pending, cancelled, wrongMatter]) {
    await assert.rejects(orch.steer({ matter, question_id: id }), /not an answered question/);
  }

  // Same matter ID and same answered question ID, but from a different database.
  cli(otherDb, "create", matter, "--title", "Other dashboard", "--owner", "other", "--headline", "Starting");
  cli(otherDb, "ask", matter, "--question", "Other first question?");
  const otherQuestion = cli(otherDb, "ask", matter, "--replace", "--question", "Other decision?").pending_question.id;
  assert.equal(otherQuestion, selected);
  cli(otherDb, "answer", matter, "--question-id", String(otherQuestion), "--text", "Other database's answer");
  process.env.HUD_DB = otherDb;
  const { default: otherExtension } = await import("../dot_pi/agent/extensions/hud-link.ts?other-db");
  process.env.HUD_DB = db;
  const otherOrch = await startPi(t, otherExtension, "test-other-coordinator");
  await assert.rejects(otherOrch.steer({ matter, question_id: otherQuestion }), /requested HUD database/);

  const result = await orch.steer({ matter, question_id: selected });
  assert.match(result.content[0].text, new RegExp(`Pi accepted the replay of Q${selected}.*follow-through is not confirmed`));
  assert.deepEqual(worker.messages.map((m) => m.content), [
    `Steering from HUD for ${matter}:\nSaved HUD answer replay for Q${selected} ("Is the tested revision approved?"):\nGo ahead with the tested revision only`,
  ]);
  // Wait for a genuinely new answer to show the regular poll ran without recovering other historical answers.
  answer(matter, pending, "Answer given after reattachment");
  await until(() => worker.messages.some((m) => m.details?.questionId === pending), "normal delivery after reattachment");
  assert.equal(worker.messages.length, 2);
  assert.equal(old.messages.length, 1);
});
