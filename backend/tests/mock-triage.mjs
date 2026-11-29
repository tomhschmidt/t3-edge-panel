// T3 fixture for thread.settle / unsettle / snooze / unsnooze. Each thread models one outcome.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const base = {
  projectId: "project",
  status: "idle",
  latestRunId: "r1",
  settledOverride: null,
  settledAt: null,
  unsettledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  updatedAt: at(-30),
};
const threads = {
  // Settles cleanly.
  idle: {},
  // Already settled: settle is a no-op, un-settle dispatches.
  done: { settledOverride: "settled", settledAt: at(-10) },
  // T3 refuses to settle a running thread and names it by id.
  running: { status: "running", activeRunId: "r1" },
  // The socket drops after T3 applied the command.
  dropped: {},
  // A run arrived after the panel showed the thread.
  rerun: { latestRunId: "r2" },
  // Snoozed an hour ago until an hour from now, then asked for approval: the hand is raised.
  raised: {
    snoozedUntil: at(60),
    snoozedAt: at(-60),
    pendingRuntimeRequest: { id: "q", kind: "command", createdAt: at(-5) },
  },
  // Snoozed with a question asked before the snooze: it stays snoozed ("ask me later").
  later: {
    snoozedUntil: at(60),
    snoozedAt: at(-30),
    pendingRuntimeRequest: { id: "q", kind: "user_input", createdAt: at(-40) },
  },
  // A failed run after the snooze wakes it.
  failed: { status: "failed", latestRunCompletedAt: at(-1), snoozedUntil: at(60), snoozedAt: at(-30) },
  subagent: { lineage: { relationshipToParent: "subagent", parentThreadId: "idle" } },
};
for (const [id, t] of Object.entries(threads)) threads[id] = { ...base, ...t, id, title: id };
const runsOf = (t) =>
  t.latestRunId === "r2"
    ? [{ id: "r1", ordinal: 1, status: "completed" }, { id: "r2", ordinal: 2, status: "completed" }]
    : [{ id: "r1", ordinal: 1, status: t.status === "idle" ? "completed" : t.status }];
const shell = () => ({
  threads: Object.values(threads).map((t) => structuredClone(t)),
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
});
function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  if (!threads[id]) throw Error("Unhandled test URL");
  const { pendingRuntimeRequest, ...thread } = threads[id];
  return Response.json({
    snapshotSequence: 1,
    projection: { thread, messages: [], turnItems: [], runs: runsOf(threads[id]) },
  });
};
const seen = new Set();
function apply(command) {
  const t = threads[command.threadId];
  const now = new Date().toISOString();
  // Like T3, a repeated commandId is acknowledged without a second change.
  if (seen.has(command.commandId)) return;
  seen.add(command.commandId);
  if (command.type === "thread.settle")
    Object.assign(t, {
      settledOverride: "settled", settledAt: now, unsettledAt: null, snoozedUntil: null, snoozedAt: null,
    });
  if (command.type === "thread.unsettle")
    Object.assign(t, { settledOverride: "active", settledAt: null, unsettledAt: now });
  if (command.type === "thread.snooze") Object.assign(t, { snoozedUntil: command.snoozedUntil, snoozedAt: now });
  if (command.type === "thread.unsnooze") Object.assign(t, { snoozedUntil: null, snoozedAt: null });
  t.updatedAt = now;
}
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(packet, exit) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit }) }),
      ),
    );
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const command = packet.payload;
    if (command.threadId === "running" && command.type === "thread.settle")
      return this.reply(packet, {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: {
          _tag: "OrchestratorDispatchError",
          cause: "Thread running is still running. Stop it before settling.",
        } }],
      });
    apply(command);
    if (command.threadId === "dropped") return queueMicrotask(() => this.close());
    this.reply(packet, { _tag: "Success", value: { sequence: 2 } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
