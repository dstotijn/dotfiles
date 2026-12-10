import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import { checkDirectory, encode, idleWaitingOn, readRecords, socketPath, validMatter } from "../hud-bridge/protocol.mjs";

const entryType = "hud-link";
// Records each matter this session created, updated or asked on, and which questions it asked, so answers follow them.
const touchedType = "hud-touched";
const hudBin = process.env.HUD_BIN || join(homedir(), "projects/hud/target/release/hud");
const hudDb = process.env.HUD_DB || join(homedir(), ".local/share/hud/orchestrator.sqlite3");

type Matter = { state: string; revision: number; waiting_on: string | null; pending_question: unknown };
type Answer = { id: number; thread_id: string; text: string; answer: string | null; status: string; resolved_at: string | null };

async function checkDatabase() {
  if (!isAbsolute(hudDb)) throw new Error("HUD_DB must be an absolute database path");
  await access(hudDb);
}

const answerType = "hud-answer";
// Records when this session began receiving answers on its linked matter.
const sinceType = "hud-answers-since";
// How often a session checks for answers to questions on the matters it tracks.
const answerPollMs = 5_000;

function hud(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(hudBin, ["--db", hudDb, "--json", "--actor", "hud-link", ...args], { timeout: 5000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      // HUD reports errors as JSON on stdout or stderr; surface its message rather than the exit code.
      for (const text of [stdout, stderr]) {
        try {
          const message = JSON.parse(text)?.error?.message;
          if (message) return reject(new Error(message));
        } catch {
          // not JSON
        }
      }
      reject(new Error((stderr || error.message).trim()));
    });
  });
}

// Keep a matter's state in step with whether Pi is running: working while it runs, waiting once it settles.
// Only working <-> waiting(idle marker) transitions are made; needs_you, done, failed and agent-set waits stay put.
async function syncRunState(threadId: string, running: boolean) {
  try {
    const matter = JSON.parse(await hud(["show", threadId])) as Matter;
    if (matter.pending_question) return;
    const revision = String(matter.revision);
    if (!running && matter.state === "working") {
      await hud(["update", threadId, "--state", "waiting", "--waiting-on", idleWaitingOn, "--expected-revision", revision]);
    } else if (running && matter.state === "waiting" && matter.waiting_on === idleWaitingOn) {
      await hud(["update", threadId, "--state", "working", "--expected-revision", revision]);
    }
  } catch {
    // HUD state is advisory; a failed or raced sync must never disturb the Pi session.
  }
}

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }], details: {} };
}

type Binding = {
  threadId: string;
  ctx: ExtensionContext;
  socket?: Socket;
  retry?: ReturnType<typeof setTimeout>;
  reportRun?: () => void;
};

export default function (pi: ExtensionAPI) {
  let binding: Binding | undefined;
  let candidate: Binding | undefined;
  let session: ExtensionContext | undefined;
  let runState: "running" | "settled" | "error" | "aborted" = "settled";
  let terminalError = false;
  let failures = 0;
  // Matters whose answers this session follows: the linked one plus every matter it touched.
  const tracked = new Set<string>();
  // Answers already delivered, keyed by question ID (question IDs are global in HUD).
  const seen = new Set<number>();
  // Questions this session asked. On matters other than the linked one, only their answers are delivered here.
  const asked = new Set<number>();
  // When this session started receiving answers on its linked matter; earlier answers belong to an earlier session.
  let answersSince = Date.now();
  let answerTimer: ReturnType<typeof setTimeout> | undefined;

  function disconnect(link: Binding | undefined) {
    clearTimeout(link?.retry);
    link?.socket?.destroy();
  }

  function cancelAttach() {
    const previous = candidate;
    candidate = undefined;
    disconnect(previous);
  }

  function close() {
    cancelAttach();
    const previous = binding;
    binding = undefined;
    disconnect(previous);
  }

  function restore(ctx: ExtensionContext) {
    tracked.clear();
    seen.clear();
    asked.clear();
    let since: number | undefined;
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type === "custom" && entry.customType === sinceType) {
        const at = (entry.data as { at?: unknown } | undefined)?.at;
        if (typeof at === "number" && since === undefined) since = at;
      }
      if (entry.type === "custom" && entry.customType === touchedType) {
        const data = entry.data as { threadId?: unknown; questionId?: unknown } | undefined;
        if (typeof data?.threadId === "string" && validMatter(data.threadId)) tracked.add(data.threadId);
        if (typeof data?.questionId === "number") asked.add(data.questionId);
      }
      if (entry.type === "custom_message" && entry.customType === answerType) {
        const d = entry.details as { questionId?: number } | undefined;
        if (typeof d?.questionId === "number") seen.add(d.questionId);
      }
    }
    // A new session starts now. A session from before this record existed also starts now, so a reload never
    // replays answers that were relayed by hand before answers were delivered automatically.
    if (since === undefined) {
      since = Date.now();
      pi.appendEntry(sinceType, { at: since });
    }
    answersSince = since;
  }

  // Track a matter for answers and run-state sync. The persisted entry makes tracking survive a reload or resume.
  function track(threadId: string, questionId?: number) {
    if (questionId !== undefined && !asked.has(questionId)) {
      asked.add(questionId);
      tracked.add(threadId);
      pi.appendEntry(touchedType, { threadId, questionId });
      return;
    }
    if (tracked.has(threadId)) return;
    tracked.add(threadId);
    pi.appendEntry(touchedType, { threadId });
  }

  function target(matter: string | undefined) {
    const id = matter?.trim() || binding?.threadId;
    if (!id) throw new Error("This session is not linked to a HUD matter; pass matter explicitly.");
    if (!validMatter(id)) throw new Error(`Invalid HUD matter ID: ${id}`);
    return id;
  }

  // Deliver answers to questions on tracked matters into the session, so an agent that asked and went idle
  // resumes on the answer instead of waiting for someone to relay it.
  function scheduleAnswers() {
    clearTimeout(answerTimer);
    answerTimer = setTimeout(pollAnswers, answerPollMs).unref();
  }

  async function pollAnswers() {
    for (const threadId of [...tracked]) {
      try {
        const answers = (JSON.parse(await hud(["answers", "--", threadId])) as Answer[])
          .filter((a) => a.status === "answered").sort((x, y) => x.id - y.id);
        if (!session) return;
        const linked = binding?.threadId === threadId && binding.reportRun !== undefined;
        for (const a of answers.filter((a) => !seen.has(a.id))) {
          // The linked matter's agent gets every answer on it; on other matters, only answers to its own questions.
          // A replacement session that links later still receives answers given since it started.
          const mine = asked.has(a.id) || (linked && Date.parse(a.resolved_at ?? "") >= answersSince);
          if (!mine) continue;
          seen.add(a.id);
          pi.sendMessage({
            customType: answerType,
            content: `HUD answer for ${threadId}, question ${a.id} ("${a.text}"):\n${a.answer ?? "(no text)"}`,
            display: true,
            details: { threadId, questionId: a.id },
          }, { triggerTurn: true, deliverAs: "followUp" });
        }
      } catch {
        // HUD unavailable; try again on the next tick.
      }
    }
    if (session) scheduleAnswers();
  }

  function setStatus(link: Binding, state: string) {
    link.ctx.ui.setStatus(entryType, `HUD ${link.threadId} · ${state}`);
  }

  function connect(link: Binding) {
    if (binding !== link && candidate !== link) return;
    if (!binding || binding === link) setStatus(link, "connecting");
    const disconnected = (reason: string) => {
      link.reportRun = undefined;
      if (candidate === link) {
        candidate = undefined;
        if (!binding) setStatus(link, "not linked");
        link.ctx.ui.notify(`Could not link HUD matter ${link.threadId}: ${reason}`, "warning");
      } else if (binding === link) {
        setStatus(link, `not linked: ${reason}`);
        link.retry = setTimeout(() => connect(link), 1000).unref();
      }
    };
    try {
      checkDirectory(socketPath);
    } catch (error) {
      disconnected((error as Error).message);
      return;
    }

    const socket = createConnection(socketPath).unref();
    link.socket = socket;
    let problem = "adapter did not confirm registration";
    const handshake = setTimeout(() => socket.destroy(), 1000).unref();
    socket.on("error", (error) => { problem = error.message; socket.destroy(); });
    socket.once("close", () => { clearTimeout(handshake); disconnected(problem); });
    socket.once("connect", () => socket.write(encode({
      action: "register-verified",
      thread_id: link.threadId,
      block: process.env.REX_BLOCK,
      db: hudDb,
    })));
    readRecords(socket, (record) => {
      if (socket.destroyed || (binding !== link && candidate !== link)) return;
      if (!link.reportRun) {
        if (record.action !== "registered") {
          if (typeof record.error === "string") problem = record.error;
          return socket.destroy();
        }
        clearTimeout(handshake);
        problem = "adapter disconnected";
        if (candidate === link) {
          saveLink(link.threadId, link.ctx);
          candidate = undefined;
          const previous = binding;
          binding = link;
          disconnect(previous);
        }
        track(link.threadId);
        link.reportRun = () => {
          if (!socket.destroyed) socket.write(encode({ action: "run-state", state: runState, failures }));
        };
        link.reportRun();
        setStatus(link, "linked");
        return;
      }
      if (record.action !== "steer" || typeof record.id !== "string" ||
          typeof record.message !== "string" || !record.message.trim()) return;
      try {
        pi.sendMessage({
          customType: "hud-steer",
          content: `Steering from HUD for ${link.threadId}:\n${record.message}`,
          display: true,
        }, { triggerTurn: true, deliverAs: "steer" });
        socket.write(encode({ action: "ack", id: record.id, ok: true }));
      } catch {
        socket.write(encode({ action: "ack", id: record.id, ok: false }));
      }
    }, () => socket.destroy());
  }

  function saveLink(threadId: string | null, ctx: ExtensionContext) {
    pi.appendEntry(entryType, { sessionId: ctx.sessionManager.getSessionId(), threadId });
  }

  async function attach(threadId: string, ctx: ExtensionContext, mode: "manual" | "launch" | "restore") {
    cancelAttach();
    const link = candidate = { threadId, ctx };
    try {
      await checkDatabase();
      await hud(["show", "--", threadId]);
    } catch (error) {
      if (candidate === link) {
        candidate = undefined;
        ctx.ui.notify(`Could not link HUD matter ${threadId}: ${(error as Error).message}`, "warning");
      }
      return;
    }
    if (candidate !== link) return;
    if (mode === "manual" && binding?.threadId === threadId && binding.reportRun) {
      candidate = undefined;
      ctx.ui.notify(`HUD matter ${threadId} is already linked`, "info");
      return;
    }
    if (mode !== "manual" || binding?.threadId === threadId) {
      // A saved or launch link retains its intent through adapter outages and reconnects in place.
      close();
      binding = link;
      if (mode === "launch") saveLink(threadId, ctx);
    }
    connect(link);
  }

  // Steer another agent's linked Pi session through the adapter, the same path the dashboard uses.
  function steer(threadId: string, message: string, replay: boolean) {
    return new Promise<void>((resolve, reject) => {
      checkDirectory(socketPath);
      const socket = createConnection(socketPath);
      const timer = setTimeout(() => { socket.destroy(); reject(new Error("HUD adapter did not answer")); }, 3000);
      socket.once("close", () => { clearTimeout(timer); reject(new Error("HUD adapter closed without confirming steering")); });
      socket.once("error", (error) => { clearTimeout(timer); reject(error); });
      socket.once("connect", () => socket.write(encode({
        action: replay ? "steer-answer" : "steer", thread_id: threadId, message, db: replay ? hudDb : undefined,
      })));
      readRecords(socket, (reply) => {
        clearTimeout(timer);
        socket.destroy();
        if (reply.ok === true) resolve();
        else reject(new Error(typeof reply.error === "string" ? reply.error : "Steering failed"));
      }, (error) => { clearTimeout(timer); reject(error); });
    });
  }

  const matterParam = Type.Optional(Type.String({
    description: "HUD matter ID. Defaults to the matter this session is linked to.",
  }));

  pi.registerTool({
    name: "hud_status",
    label: "HUD status",
    description: "Report progress on a HUD matter: a short headline and optionally its state. Use failed when blocked " +
      "by an error, and waiting only while you wait on another agent or a running process (name it in waiting_on). " +
      "Never use waiting for something David must do; use hud_ask for that. Agents never close matters: HUD refuses " +
      "done, dismissed, and reopening a closed matter. Only to record an explicit instruction David gave you in chat, " +
      "pass on_behalf_of: \"david\"; HUD records it as his instruction.",
    promptSnippet: "Report progress and state on a HUD matter (defaults to the linked matter)",
    promptGuidelines: [
      "Use hud_status to report progress on HUD instead of running the hud binary through bash.",
      "Use hud_ask, not hud_status with waiting, whenever David has to decide, approve or confirm something.",
    ],
    parameters: Type.Object({
      headline: Type.String({ minLength: 1, maxLength: 400 }),
      state: Type.Optional(StringEnum(["working", "waiting", "failed", "done", "dismissed"] as const)),
      waiting_on: Type.Optional(Type.String({ description: "Required with state waiting. Use the other agent's HUD matter ID, or name the process you wait on." })),
      links: Type.Optional(Type.Array(Type.String(), { description: "Replaces the matter's links." })),
      on_behalf_of: Type.Optional(Type.String({
        description: "Only when recording an explicit instruction David gave in chat, such as closing a matter: \"david\".",
      })),
      matter: matterParam,
    }),
    async execute(_id, params) {
      const threadId = target(params.matter);
      if (params.state === "waiting" && !params.waiting_on?.trim()) {
        throw new Error("state waiting needs waiting_on naming the agent or process; use hud_ask for anything David must do.");
      }
      const onBehalfOf = params.on_behalf_of?.trim();
      const args = ["update", threadId, "--headline", params.headline];
      if (params.state) args.push("--state", params.state);
      if (params.state === "waiting") args.push("--waiting-on", params.waiting_on!.trim());
      if (onBehalfOf) args.push("--on-behalf-of", onBehalfOf);
      for (const url of params.links ?? []) args.push("--link", url);
      let matter: Matter;
      try {
        matter = JSON.parse(await hud(args)) as Matter;
      } catch (error) {
        // HUD enforces who may close or reopen a matter; point the agent at the path that reaches David.
        const message = (error as Error).message;
        if (/only a human may/.test(message)) {
          throw new Error(`${message}. Do not close or reopen it yourself: use hud_ask to tell David what is finished ` +
            "and ask for the next step.");
        }
        throw error;
      }
      track(threadId);
      return text(`${threadId} is ${matter.state}: ${params.headline}`);
    },
  });

  pi.registerTool({
    name: "hud_ask",
    label: "HUD ask",
    description: "Ask David a question in HUD. The matter shows Needs you until he answers; the answer arrives in this " +
      "session automatically as a follow-up message, so end your turn after asking instead of polling. Use it for any " +
      "decision, approval, or confirmation that something outside your checkout is done.",
    promptSnippet: "Ask David a decision or confirmation in HUD; the answer arrives in this session",
    promptGuidelines: [
      "Use hud_ask with context, proposed options and a recommended option whenever you need anything from David.",
    ],
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 500 }),
      context: Type.String({ description: "Plain-language background David needs to decide, without internal jargon." }),
      options: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 6 })),
      recommended: Type.Optional(Type.Integer({ minimum: 1, description: "One-based index into options." })),
      replace: Type.Optional(Type.Boolean({ description: "Cancel this matter's pending question and ask this one instead." })),
      matter: matterParam,
    }),
    async execute(_id, params) {
      const threadId = target(params.matter);
      const args = ["ask", threadId, "--question", params.question, "--context", params.context];
      for (const option of params.options ?? []) args.push("--option", option);
      if (params.recommended !== undefined) args.push("--recommended", String(params.recommended));
      if (params.replace) args.push("--replace");
      const matter = JSON.parse(await hud(args)) as Matter & { pending_question?: { id: number } };
      track(threadId, matter.pending_question?.id);
      return text(`Asked on ${threadId} (question ${matter.pending_question?.id}). The answer will arrive in this session.`);
    },
  });

  pi.registerTool({
    name: "hud_create",
    label: "HUD create",
    description: "Create a new HUD matter for a separate topic you will report on, and track it in this session. " +
      "Report on your linked matter instead unless the topic needs its own decision or record.",
    parameters: Type.Object({
      id: Type.String({ pattern: "^[A-Za-z0-9._:/-]+$", description: "Stable, descriptive matter ID." }),
      title: Type.String({ minLength: 1, maxLength: 120 }),
      headline: Type.String({ minLength: 1, maxLength: 400 }),
      links: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_id, params) {
      const owner = session?.sessionManager.getSessionName() || binding?.threadId || "pi";
      const args = ["create", params.id, "--title", params.title, "--owner", owner, "--headline", params.headline];
      for (const url of params.links ?? []) args.push("--link", url);
      await hud(args);
      track(params.id);
      return text(`Created and tracking ${params.id}.`);
    },
  });

  pi.registerTool({
    name: "hud_show",
    label: "HUD show",
    description: "Read a HUD matter: state, headline, waiting_on, links and any pending question.",
    parameters: Type.Object({ matter: matterParam }),
    async execute(_id, params) {
      return text(await hud(["show", target(params.matter)]));
    },
  });

  pi.registerTool({
    name: "hud_steer",
    label: "HUD steer",
    description: "Queue a message or replay one saved HUD answer to the Pi agent linked to another matter. " +
      "For replay, first confirm the decision still applies; this tool only checks the saved record and the worker's link.",
    parameters: Type.Object({
      matter: Type.String({ description: "The other agent's HUD matter ID." }),
      message: Type.Optional(Type.String({ minLength: 1, maxLength: 16000, description: "Steering text; omit when replaying an answer." })),
      question_id: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
        description: "Replay only this answered question from this matter and database; omit message." })),
    }),
    async execute(_id, params) {
      const threadId = target(params.matter);
      const questionId = params.question_id;
      if (questionId === undefined) {
        if (!params.message?.trim()) throw new Error("Pass either message or question_id");
        await steer(threadId, params.message, false);
        return text(`Pi accepted the steering message on ${threadId}; follow-through is not confirmed.`);
      }
      if (params.message !== undefined || !Number.isSafeInteger(questionId) || questionId < 1) {
        throw new Error("Pass a positive question_id without message to replay a saved answer");
      }
      await checkDatabase();
      const questions = JSON.parse(await hud(["questions", "--", threadId])) as Answer[];
      const answer = questions.find((q) => q.id === questionId && q.thread_id === threadId);
      if (!answer || answer.status !== "answered") throw new Error(`Q${questionId} is not an answered question on ${threadId}`);
      await steer(threadId, `Saved HUD answer replay for Q${questionId} ("${answer.text}"):\n${answer.answer ?? "(no text)"}`, true);
      return text(`Pi accepted the replay of Q${questionId} on ${threadId}; follow-through is not confirmed.`);
    },
  });

  pi.registerFlag("hud-matter", {
    description: "Link a newly started Pi session to this HUD matter",
    type: "string",
  });

  pi.registerCommand("hud-link", {
    description: "Verify and link this Pi session to an existing HUD matter: /hud-link <matter-id>",
    handler: async (args, ctx) => {
      const threadId = args.trim();
      if (!validMatter(threadId)) {
        ctx.ui.notify("Usage: /hud-link <matter-id>", "warning");
        return;
      }
      await attach(threadId, ctx, "manual");
    },
  });

  pi.registerCommand("hud-unlink", {
    description: "Stop receiving HUD actions in this Pi session",
    handler: async (_args, ctx) => {
      close();
      saveLink(null, ctx);
      ctx.ui.setStatus(entryType, undefined);
    },
  });

  pi.on("session_start", async (event, ctx) => {
    session = ctx;
    runState = ctx.isIdle() ? "settled" : "running";
    terminalError = false;
    failures = 0;
    restore(ctx);
    scheduleAnswers();
    const sessionId = ctx.sessionManager.getSessionId();
    for (const entry of ctx.sessionManager.getEntries().reverse()) {
      if (entry.type !== "custom" || entry.customType !== entryType) continue;
      const data = entry.data;
      if (!data || typeof data !== "object" || !("sessionId" in data) || data.sessionId !== sessionId) continue;
      if ("threadId" in data && typeof data.threadId === "string" && validMatter(data.threadId)) {
        await attach(data.threadId, ctx, "restore");
      }
      return;
    }
    const matter = pi.getFlag("hud-matter");
    if (event.reason === "startup" && typeof matter === "string" && validMatter(matter)) {
      await attach(matter, ctx, "launch");
    }
  });
  // Pi may retry or continue after agent_end. Count only the final outcome, and do not send provider error text.
  pi.on("agent_start", () => {
    terminalError = false;
    runState = "running";
    binding?.reportRun?.();
    if (binding?.reportRun) void syncRunState(binding.threadId, true);
  });
  pi.on("agent_before_settle", (event) => {
    terminalError = event.outcome === "error";
  });
  pi.on("agent_settled", (event) => {
    runState = event.aborted ? "aborted" : terminalError ? "error" : "settled";
    failures = runState === "error" ? failures + 1 : 0;
    binding?.reportRun?.();
    if (binding?.reportRun) void syncRunState(binding.threadId, false);
  });
  pi.on("session_shutdown", () => {
    session = undefined;
    clearTimeout(answerTimer);
    close();
  });
}
