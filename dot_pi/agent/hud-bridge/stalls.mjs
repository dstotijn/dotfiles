import { createConnection } from "node:net";
import { checkDirectory, encode, idleWaitingOn, readRecords, socketPath, validMatter } from "./protocol.mjs";

const minute = 60_000;

export function workerSnapshot(db, signal) {
  checkDirectory(socketPath);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath, signal });
    const fail = (error) => { reject(error); socket.destroy(); };
    socket.setTimeout(3000, () => fail(new Error("HUD adapter did not answer the stall watch")));
    socket.once("error", fail);
    socket.once("close", () => reject(new Error("HUD adapter closed the stall watch request")));
    socket.once("connect", () => socket.write(encode({ action: "stall-snapshot", db })));
    readRecords(socket, (reply) => {
      if (reply.ok !== true || !Array.isArray(reply.workers) || !reply.workers.every((w) => validMatter(w?.threadId))) {
        return fail(new Error(reply.error || "Invalid HUD adapter stall snapshot"));
      }
      resolve(reply.workers);
      socket.destroy();
    }, fail);
  });
}

// Track conditions, not HUD revisions: unrelated headline updates must not reset a stall or cause another alert.
export function stallTracker() {
  let previous = new Map();
  return (matters, workers, now = Date.now()) => {
    const current = new Map();
    const ready = [];
    const byId = new Map();
    const byTitle = new Map();
    const linked = new Map();
    for (const matter of matters) {
      if (!validMatter(matter?.id) || typeof matter.title !== "string") throw new Error("Invalid HUD matter list");
      if (matter.state === "done" || matter.state === "dismissed") continue;
      byId.set(matter.id, matter);
      byTitle.set(matter.title, byTitle.has(matter.title) ? null : matter);
    }
    for (const worker of workers) {
      const matches = linked.get(worker.threadId) ?? [];
      matches.push(worker);
      linked.set(worker.threadId, matches);
    }
    const idle = (run) => run?.state === "settled" || run?.state === "error";
    function candidate(alert, grace, epoch = "") {
      const key = JSON.stringify([alert.matter_id, alert.kind, alert.waiting_on_matter_id, epoch]);
      const observation = previous.get(key) ?? { since: now, reported: false };
      current.set(key, observation);
      if (!observation.reported && now - observation.since >= grace) {
        ready.push({ alert, markDelivered: () => { observation.reported = true; } });
      }
    }
    for (const matter of byId.values()) {
      if (matter.pending_question || matter.state === "needs_you") continue;
      const matter_id = matter.id;
      const matches = linked.get(matter_id) ?? [];
      const target = byId.get(matter.waiting_on) ?? byTitle.get(matter.waiting_on);
      if (matches.length === 0) {
        // Free-form waits may describe an external process or a peer whose label changed. Give them longer.
        const externalWait = matter.state === "waiting" && matter.waiting_on &&
          matter.waiting_on !== idleWaitingOn && !target;
        candidate({ matter_id, kind: "no_live_session" }, externalWait ? 15 * minute : minute);
        continue;
      }
      // A legacy or ambiguous registration proves presence, but does not prove that the linked agent is idle.
      if (matches.length !== 1) continue;
      const { run } = matches[0];
      if (!idle(run)) continue;
      if (run.state === "error") {
        candidate({ matter_id, kind: "provider_error", consecutive_failures: run.failures },
          run.failures >= 2 ? 0 : minute, run.epoch);
      }
      if (matter.state !== "waiting") continue;
      if (matter.waiting_on === idleWaitingOn) {
        if (run.state === "settled") candidate({ matter_id, kind: "settled_without_question" }, 5 * minute, run.epoch);
        continue;
      }
      if (!target || target.id === matter_id || target.pending_question || target.state === "needs_you") continue;
      const peers = linked.get(target.id);
      if (peers?.length === 1 && idle(peers[0].run)) {
        candidate({ matter_id, kind: "waiting_on_idle_agent", waiting_on_matter_id: target.id },
          5 * minute, `${run.epoch}:${peers[0].run.epoch}`);
      }
    }
    previous = current;
    return ready;
  };
}
