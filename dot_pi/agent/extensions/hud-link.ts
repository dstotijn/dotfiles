import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkDirectory, encode, readRecords, socketPath, validMatter } from "../hud-bridge/protocol.mjs";

const entryType = "hud-link";
// Marks matters that this extension parked, so it only resumes those and never overrides a state an agent chose.
const idleWaitingOn = "Pi session idle, waiting for input";
const hudBin = process.env.HUD_BIN || join(homedir(), "projects/hud/target/release/hud");
const hudDb = process.env.HUD_DB || join(homedir(), ".local/share/hud/orchestrator.sqlite3");

type Matter = { state: string; revision: number; waiting_on: string | null; pending_question: unknown };
type Answer = { id: number; text: string; answer: string | null; status: string };

const answerType = "hud-answer";
// How often a linked session checks for answers to its own questions.
const answerPollMs = 5_000;

function hud(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(hudBin, ["--db", hudDb, "--json", "--actor", "hud-link", ...args], { timeout: 5000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

// Keep the matter's state in step with whether Pi is running: working while it runs, waiting once it settles.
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

type Binding = {
  threadId: string;
  ctx: ExtensionContext;
  socket?: Socket;
  retry?: ReturnType<typeof setTimeout>;
};

export default function (pi: ExtensionAPI) {
  let binding: Binding | undefined;

  let answerTimer: ReturnType<typeof setTimeout> | undefined;

  function close() {
    const previous = binding;
    binding = undefined;
    clearTimeout(answerTimer);
    if (!previous) return;
    clearTimeout(previous.retry);
    previous.socket?.destroy();
  }

  // Question IDs whose answers this session already received, so each answer is delivered exactly once.
  function deliveredAnswers(link: Binding) {
    const seen = new Set<number>();
    for (const entry of link.ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom_message" || entry.customType !== answerType) continue;
      const d = entry.details as { threadId?: string; questionId?: number } | undefined;
      if (d?.threadId === link.threadId && typeof d.questionId === "number") seen.add(d.questionId);
    }
    return seen;
  }

  // Deliver answers to this matter's questions into the session, so an agent that asked through `hud ask` and went
  // idle resumes on the answer instead of waiting for someone to relay it.
  function watchAnswers(link: Binding) {
    const seen = deliveredAnswers(link);
    // A session that never received an answer yet starts after the answers that already exist, rather than
    // replaying old decisions it may have read itself.
    let primed = seen.size > 0;
    const poll = async () => {
      if (binding !== link) return;
      try {
        const answers = (JSON.parse(await hud(["answers", link.threadId])) as Answer[])
          .filter((a) => a.status === "answered").sort((x, y) => x.id - y.id);
        if (!primed) {
          for (const a of answers) seen.add(a.id);
          primed = true;
        } else {
          for (const a of answers.filter((a) => !seen.has(a.id))) {
            seen.add(a.id);
            pi.sendMessage({
              customType: answerType,
              content: `HUD answer for ${link.threadId}, question ${a.id} ("${a.text}"):\n${a.answer ?? "(no text)"}`,
              display: true,
              details: { threadId: link.threadId, questionId: a.id },
            }, { triggerTurn: true, deliverAs: "followUp" });
          }
        }
      } catch {
        // HUD unavailable; try again on the next tick.
      }
      if (binding === link) answerTimer = setTimeout(poll, answerPollMs).unref();
    };
    void poll();
  }

  function connect(link: Binding) {
    if (binding !== link) return;
    const setStatus = (state: string) => link.ctx.ui.setStatus(entryType, `HUD ${link.threadId} · ${state}`);
    const retry = () => {
      if (binding !== link) return;
      setStatus("offline");
      link.retry = setTimeout(() => connect(link), 1000).unref();
    };
    try {
      checkDirectory(socketPath);
    } catch {
      retry();
      return;
    }

    const socket = createConnection(socketPath).unref();
    link.socket = socket;
    let registered = false;
    socket.on("error", () => socket.destroy());
    socket.once("close", retry);
    socket.once("connect", () => socket.write(encode({
      action: "register",
      thread_id: link.threadId,
      block: process.env.REX_BLOCK,
    })));
    readRecords(socket, (record) => {
      if (binding !== link) return;
      if (!registered) {
        if (record.action !== "registered") return socket.destroy();
        registered = true;
        setStatus("linked");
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

  function link(threadId: string, ctx: ExtensionContext) {
    close();
    binding = { threadId, ctx };
    ctx.ui.setStatus(entryType, `HUD ${threadId} · connecting`);
    connect(binding);
    watchAnswers(binding);
  }

  function remember(threadId: string | null, ctx: ExtensionContext) {
    pi.appendEntry(entryType, { sessionId: ctx.sessionManager.getSessionId(), threadId });
    if (threadId) link(threadId, ctx);
    else {
      close();
      ctx.ui.setStatus(entryType, undefined);
    }
  }

  pi.registerFlag("hud-matter", {
    description: "Link a newly started Pi session to this HUD matter",
    type: "string",
  });

  pi.registerCommand("hud-link", {
    description: "Link this Pi session to a HUD matter: /hud-link <matter-id>",
    handler: async (args, ctx) => {
      const threadId = args.trim();
      if (!validMatter(threadId)) {
        ctx.ui.notify("Usage: /hud-link <matter-id>", "warning");
        return;
      }
      remember(threadId, ctx);
    },
  });

  pi.registerCommand("hud-unlink", {
    description: "Stop receiving HUD actions in this Pi session",
    handler: async (_args, ctx) => {
      remember(null, ctx);
    },
  });

  pi.on("session_start", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    for (const entry of ctx.sessionManager.getEntries().reverse()) {
      if (entry.type !== "custom" || entry.customType !== entryType) continue;
      const data = entry.data;
      if (!data || typeof data !== "object" || !("sessionId" in data) || data.sessionId !== sessionId) continue;
      if ("threadId" in data && typeof data.threadId === "string" && validMatter(data.threadId)) {
        link(data.threadId, ctx);
      }
      return;
    }
    const matter = pi.getFlag("hud-matter");
    if (event.reason === "startup" && typeof matter === "string" && validMatter(matter)) {
      remember(matter, ctx);
    }
  });
  pi.on("agent_start", () => {
    if (binding) void syncRunState(binding.threadId, true);
  });
  pi.on("agent_settled", () => {
    if (binding) void syncRunState(binding.threadId, false);
  });
  pi.on("session_shutdown", close);
}
