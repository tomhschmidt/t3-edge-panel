// A T3 0.1.13 host with proposed plans, for backend/tests/proposed-plan.mjs.
import { appendFileSync } from "node:fs";
import path from "node:path";

const markdown = "# Rewrite the cache\n\n## Summary\n\nUse an LRU.\n\n- Step one\n";
const threads = {
  plan: { mode: "plan" },
  flaky: { mode: "plan" },
  lost: { mode: "plan" },
  child: { mode: "plan", subagent: true },
  left: { mode: "default" },
  busy: { mode: "plan", running: true },
};
for (const [id, t] of Object.entries(threads)) {
  t.messages = [];
  t.plans = [
    { id: "old-" + id, threadId: id, kind: "proposed_plan", status: "completed", markdown: "", detailInTurnItem: true },
    { id: "plan-" + id, threadId: id, kind: "proposed_plan", status: "active", markdown },
  ];
}
function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
const shell = {
  threads: Object.entries(threads).map(([id, t]) => ({
    id,
    title: id,
    projectId: "project",
    status: t.running ? "running" : "idle",
    interactionMode: t.mode,
    hasActionableProposedPlan: true,
    ...(t.subagent ? { lineage: { relationshipToParent: "subagent", parentThreadId: "plan" } } : {}),
  })),
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
};
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  const t = threads[id];
  if (!t) throw Error("Unhandled test URL");
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: { id, interactionMode: t.mode },
      messages: t.messages,
      runs: [{ id: "run", status: t.running ? "running" : "completed" }],
      plans: t.plans,
      turnItems: [],
      runtimeRequests: [],
    },
  });
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const cmd = packet.payload;
    const t = threads[cmd.threadId];
    // On their first plan message the flaky host applies it, then drops the socket;
    // the lost host drops it unapplied.
    const drop = (cmd.threadId === "flaky" || cmd.threadId === "lost") && cmd.type === "message.dispatch" && !t.dropped;
    if (!(drop && cmd.threadId === "lost")) {
      if (cmd.type === "thread.interaction-mode.set") t.mode = cmd.interactionMode;
      if (cmd.type === "message.dispatch" && !t.messages.some((m) => m.id === cmd.messageId)) {
        t.messages.push({ id: cmd.messageId, role: "user", text: cmd.text });
        const plan = t.plans.find((p) => p.id === cmd.sourcePlanRef?.planId);
        if (plan) plan.status = "completed";
      }
    }
    if (drop) {
      t.dropped = true;
      return queueMicrotask(() => this.close());
    }
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: { sequence: 2 } } }),
        }),
      ),
    );
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
