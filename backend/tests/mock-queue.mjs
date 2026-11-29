// A T3 0.1.13 stand-in for queued-run.cancel and queued-run.edit. It applies the server's
// checks: only a run that is still queued can be cancelled or edited, and edits keep the message.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (s) => "2026-11-28T15:00:" + String(s).padStart(2, "0") + "Z";
const run = (id, status, extra = {}) => ({
  id, threadId: "busy", ordinal: extra.ordinal ?? 1, status, userMessageId: "m-" + id,
  requestedAt: at(1), startedAt: status === "queued" || status === "cancelled" ? null : at(2),
  ...extra,
});
const message = (id, text, extra = {}) => ({
  id: "m-" + id, threadId: "busy", runId: id, role: "user", text, attachments: [],
  streaming: false, createdAt: at(3), updatedAt: at(3), createdBy: "user", creationSource: "web",
  ...extra,
});
// The panel's own message id for draft "withdrawn-draft", as send() derives it.
const withdrawnId = "edge-message-" +
  createHash("sha256").update(JSON.stringify(["test", "busy", "withdrawn-draft"])).digest("hex");
const threads = {
  busy: {
    runs: [
      run("current", "running", { ordinal: 1 }),
      run("from-web", "queued", { ordinal: 3, queuePosition: 1 }),
      run("from-panel", "queued", { ordinal: 2, queuePosition: 2, userMessageId: "edge-message-abc" }),
      run("guest", "queued", { ordinal: 4, queuePosition: 3 }),
      run("racing", "queued", { ordinal: 5, queuePosition: 4 }),
      run("wake", "queued", { ordinal: 6, queuePosition: 5 }),
      run("withdrawn", "cancelled", { ordinal: 7, userMessageId: withdrawnId }),
      run("promoted", "cancelled", { ordinal: 8 }),
    ],
    messages: [
      message("current", "Running task"),
      message("from-web", "Queued in the browser"),
      { ...message("from-panel", "Queued on the panel"), id: "edge-message-abc" },
      message("guest", "attributed", { context: { version: 1, guest: { text: "Guest words" }, records: [] } }),
      message("racing", "About to start"),
      message("wake", "Task finished", { notification: { kind: "task" } }),
      { ...message("withdrawn", "Removed earlier"), id: withdrawnId },
      message("promoted", "Steered in", { runId: "current" }),
    ],
  },
  sub: { runs: [run("current", "running"), run("child-q", "queued")], messages: [message("child-q", "Child")] },
  // Stopped with holdQueue: nothing active, both queued runs held.
  stopped: {
    runs: [
      run("stopped-run", "interrupted", { ordinal: 1 }),
      run("held-a", "queued", { ordinal: 2, queuePosition: 1, queueHeld: true }),
      run("held-b", "queued", { ordinal: 3, queuePosition: 2, queueHeld: true }),
    ],
    messages: [message("stopped-run", "Stopped work"), message("held-a", "First held"), message("held-b", "Second held")],
  },
  paused: {
    runs: [
      run("paused-run", "interrupted", { ordinal: 1 }),
      run("p-1", "queued", { ordinal: 2, queuePosition: 1, queueHeld: true }),
      run("p-2", "queued", { ordinal: 3, queuePosition: 2, queueHeld: true }),
    ],
    messages: [message("p-1", "One"), message("p-2", "Two")],
  },
  // Held behind a usage limit: T3 refuses queue.resume with its reason.
  limited: {
    runs: [run("limit-run", "failed", { ordinal: 1 }), run("limit-q", "queued", { ordinal: 2, queueHeld: true })],
    messages: [message("limit-q", "Waiting on limits")],
  },
  // An active run on a session that supports steering, with a running provider turn.
  steer: {
    thread: { activeProviderThreadId: "pt" },
    runs: [
      run("live", "running", { ordinal: 1, activeAttemptId: "att", providerThreadId: "pt" }),
      run("plain", "queued", { ordinal: 2, queuePosition: 1 }),
      run("fresh", "queued", { ordinal: 3, queuePosition: 2, freshContext: true }),
      run("cmd", "queued", { ordinal: 4, queuePosition: 3 }),
      run("dropped", "queued", { ordinal: 5, queuePosition: 4 }),
    ],
    messages: [
      message("live", "Working"),
      message("plain", "Also check the tests"),
      message("fresh", "Start over"),
      message("cmd", "/review now"),
      message("dropped", "Lost ack"),
    ],
    providerThreads: [{ id: "pt", appThreadId: "steer", providerSessionId: "ps" }],
    providerSessions: [{ id: "ps", status: "ready", capabilities: { turns: { supportsActiveSteering: true } } }],
    providerTurns: [{ id: "turn", runAttemptId: "att", status: "running" }],
  },
  // The same active run without steering support.
  nosteer: {
    runs: [run("busy-run", "running", { ordinal: 1, activeAttemptId: "att2", providerThreadId: "pt2" }),
      run("waits", "queued", { ordinal: 2 })],
    messages: [message("busy-run", "Working"), message("waits", "Later")],
    providerThreads: [{ id: "pt2", appThreadId: "nosteer", providerSessionId: "ps2" }],
    providerSessions: [{ id: "ps2", status: "ready", capabilities: { turns: { supportsActiveSteering: false } } }],
    providerTurns: [{ id: "turn2", runAttemptId: "att2", status: "running" }],
  },
};
for (const [id, t] of Object.entries(threads))
  for (const r of t.runs) r.threadId = id;
const shell = {
  threads: [
    { id: "busy", title: "Busy", projectId: "project", status: "running", activeRunId: "current" },
    { id: "sub", title: "Sub", projectId: "project", status: "running", activeRunId: "current",
      lineage: { relationshipToParent: "subagent", parentThreadId: "busy" } },
    { id: "stopped", title: "Stopped", projectId: "project", status: "interrupted" },
    { id: "paused", title: "Paused", projectId: "project", status: "interrupted" },
    { id: "limited", title: "Limited", projectId: "project", status: "failed" },
    { id: "steer", title: "Steer", projectId: "project", status: "running", activeRunId: "live" },
    { id: "nosteer", title: "No steer", projectId: "project", status: "running", activeRunId: "busy-run" },
  ],
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
};
function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = pathname.slice("/api/orchestration/threads/".length);
  const t = threads[id];
  if (!t) throw Error("Unhandled test URL");
  const { thread, ...rest } = structuredClone(t);
  return Response.json({ snapshotSequence: 1, projection: { thread: { id, ...thread }, ...rest } });
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(id, exit) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ _tag: "Exit", requestId: id, exit }),
    })));
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const cmd = packet.payload;
    const t = threads[cmd.threadId];
    const fail = (cause) => this.reply(packet.id, { _tag: "Failure", cause: [{ _tag: "Fail",
      error: { _tag: "OrchestratorDispatchError", ...(cause ? { cause } : {}) } }] });
    const ok = () => this.reply(packet.id, { _tag: "Success", value: { sequence: 2 } });
    const live = (r) => ["preparing", "starting", "running", "waiting"].includes(r.status);
    const start = (r) => Object.assign(r, { status: "running", startedAt: at(11), queuePosition: null, queueHeld: false });
    // queue.resume and queued-run.start release every held run, then start one when nothing runs.
    if (cmd.type === "queue.resume" || cmd.type === "queued-run.start") {
      if (cmd.threadId === "limited") return fail("Continue the limited thread before resuming its queue.");
      const selected = cmd.type === "queued-run.start" ? t.runs.find((r) => r.id === cmd.runId) : undefined;
      if (cmd.type === "queued-run.start" && (selected?.status !== "queued" || t.runs.some(live)))
        return fail("A queued user message can only be sent now while the thread is stopped.");
      const queued = t.runs.filter((r) => r.status === "queued");
      for (const r of queued) r.queueHeld = false;
      const next = selected ?? queued.sort((x, y) => (x.queuePosition ?? 0) - (y.queuePosition ?? 0))[0];
      if (next && !t.runs.some(live)) start(next);
      return ok();
    }
    if (cmd.type === "queued-message.promote-to-steer") {
      const queued = t.runs.find((r) => r.id === cmd.queuedRunId);
      const into = t.runs.find((r) => r.id === cmd.targetRunId);
      if (queued?.status !== "queued") return fail(`Queued run ${cmd.queuedRunId} is not queued.`);
      if (queued.freshContext) return fail("A message that starts a fresh session can't steer the current turn.");
      if (!into || !live(into)) return fail();
      const m = t.messages.find((v) => v.id === queued.userMessageId);
      if (m.text.startsWith("/")) Object.assign(queued, { queuePosition: 1 });
      else {
        Object.assign(queued, { status: "cancelled", queuePosition: null });
        m.runId = into.id;
      }
      // The acknowledgement is lost after T3 applied the command.
      if (queued.id === "dropped") return queueMicrotask(() => this.close());
      return ok();
    }
    const target = t.runs.find((r) => r.id === cmd.runId);
    // The racing run starts between the panel's read and its command.
    if (target?.id === "racing") Object.assign(target, { status: "running", startedAt: at(9) });
    if (target?.status !== "queued")
      return this.reply(packet.id, { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "OrchestratorDispatchError" } }] });
    if (cmd.type === "queued-run.cancel") Object.assign(target, { status: "cancelled", queuePosition: null });
    if (cmd.type === "queued-run.edit")
      Object.assign(t.messages.find((m) => m.id === target.userMessageId), { text: cmd.text, updatedAt: at(10) });
    this.reply(packet.id, { _tag: "Success", value: { sequence: 2 } });
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
