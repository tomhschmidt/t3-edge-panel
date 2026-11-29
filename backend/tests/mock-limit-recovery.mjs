// T3 fixture for usage-limit recovery (thread.metadata.update with limitRecovery) and run failures.
// Each thread models one outcome; the command handling follows Orchestrator.ts:5294-5330.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const reset = at(120);
const limitText = "You've hit your 5-hour limit · resets 7pm";
const base = {
  projectId: "project",
  status: "idle",
  latestRunId: "r1",
  latestRunCompletedAt: at(-10),
  lastError: null,
  lastErrorClass: null,
  lastErrorCode: null,
  usageLimitResetAt: null,
  limitRecovery: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastVisitedAt: at(-20),
  updatedAt: at(-10),
};
const limit = {
  status: "failed",
  lastError: limitText,
  lastErrorClass: "usage_limit",
  usageLimitResetAt: reset,
};
const threads = {
  // Stopped on a usage limit; the panel schedules, cancels, snoozes and wakes recovery.
  limited: { ...limit },
  // Recovery already scheduled and snoozed until the reset.
  scheduled: {
    ...limit,
    limitRecovery: { requestId: "c0", runId: "r1", resetAt: reset, autoResume: true, snooze: true },
    snoozedUntil: reset,
    snoozedAt: at(-5),
  },
  // T3 refuses recovery for a settled thread.
  settled: { ...limit, settledOverride: "settled", settledAt: at(-1) },
  // The provider reported a new reset since the panel drew the card.
  moved: { ...limit },
  // A new run started since: the thread is no longer limited.
  resumed: { ...limit },
  // An approval is pending.
  pending: { ...limit, pendingRuntimeRequest: { id: "q", kind: "command", createdAt: at(-2) } },
  // The reset already passed: snoozing until it is refused.
  passed: { ...limit, usageLimitResetAt: at(-1) },
  // The server declines with its own reason.
  declined: { ...limit },
  // The socket drops after T3 applied the command.
  dropped: { ...limit },
  // A provider error the user has not seen; its text is a JSON payload.
  failed: {
    status: "failed",
    lastError: '{"error":{"message":"Upstream provider returned 502"}}',
    lastErrorClass: "provider_error",
  },
  // A failure the user already opened.
  seen: { status: "failed", lastError: "Process exited", lastErrorClass: "unknown", lastVisitedAt: at(-1) },
  // Older servers report ChatGPT sharing limits as provider errors.
  chatgpt: {
    status: "failed",
    lastError: "Usage limit",
    lastErrorClass: "provider_error",
    lastErrorCode: "subscription_sharing_usage_limit_exceeded",
  },
  // A thread that never failed.
  idle: {},
  subagent: { ...limit, lineage: { relationshipToParent: "subagent", parentThreadId: "limited" } },
};
for (const [id, t] of Object.entries(threads)) threads[id] = { ...base, ...t, id, title: id };

function projectionOf(t) {
  const failedRun = { id: "r1", ordinal: 1, status: t.status === "failed" ? "failed" : "completed",
    rootNodeId: "n1", requestedAt: at(-15), startedAt: at(-14), completedAt: t.latestRunCompletedAt };
  const runs = [failedRun];
  if (t.id === "resumed") runs.push({ id: "r2", ordinal: 2, status: "running", rootNodeId: "n2", requestedAt: at(-1), startedAt: at(-1), completedAt: null });
  const failure = t.lastErrorClass
    ? { class: t.lastErrorClass, message: t.lastError, code: t.lastErrorCode, retryable: null,
        resetAt: t.id === "moved" ? at(240) : t.usageLimitResetAt }
    : null;
  const turnItems = failure
    ? [{ id: "e1", type: "error", status: "failed", threadId: t.id, runId: "r1", nodeId: "n1", ordinal: 3,
         title: null, startedAt: at(-10), completedAt: at(-10), updatedAt: at(-10), failure }]
    : [];
  const { pendingRuntimeRequest, lastError, lastErrorClass, lastErrorCode, usageLimitResetAt, ...thread } = t;
  return {
    thread,
    messages: [{ id: "m1", role: "user", text: "Keep going.", createdAt: at(-15) }],
    turnItems,
    visibleTurnItems: turnItems.map((item) => ({ item })),
    runs,
    runtimeRequests: pendingRuntimeRequest ? [{ id: "q", kind: "command", status: "pending" }] : [],
  };
}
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
  return Response.json({ snapshotSequence: 1, projection: projectionOf(threads[id]) });
};
const seen = new Set();
function apply(command) {
  const t = threads[command.threadId];
  const now = new Date().toISOString();
  // Like T3, a repeated commandId is acknowledged without a second change.
  if (seen.has(command.commandId)) return;
  seen.add(command.commandId);
  if (command.type !== "thread.metadata.update" || !command.limitRecovery) return;
  const update = command.limitRecovery;
  const previous = t.limitRecovery?.runId === update.runId && t.limitRecovery?.resetAt === update.resetAt
    ? t.limitRecovery : null;
  const next = {
    ...update,
    autoResume: update.autoResume ?? previous?.autoResume ?? false,
    snooze: update.snooze ?? previous?.snooze ?? false,
    requestId: command.commandId,
  };
  if (next.snooze && Date.parse(next.resetAt) > Date.now()) Object.assign(t, { snoozedUntil: next.resetAt, snoozedAt: now });
  else if (t.limitRecovery?.snooze && t.snoozedUntil && Date.parse(t.snoozedUntil) === Date.parse(t.limitRecovery.resetAt))
    Object.assign(t, { snoozedUntil: null, snoozedAt: null });
  t.limitRecovery = next;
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
    if (command.threadId === "declined")
      return this.reply(packet, {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: {
          _tag: "OrchestratorDispatchError",
          cause: "The provider limit changed before recovery could be configured.",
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
