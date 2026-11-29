// A T3 0.1.13 host whose threads carry todo_list plan artifacts, for backend/tests/plan.mjs.
const step = (id, text, status, extra = {}) => ({ id, text, status, ...extra });
const runs = [
  { id: "run-1", ordinal: 1, status: "completed" },
  { id: "run-2", ordinal: 2, status: "running" },
];
const todo = (id, runId, steps, extra = {}) => ({
  id, threadId: "busy", runId, nodeId: "node-" + id, status: "active", kind: "todo_list", steps, ...extra,
});
const threads = {
  // The newer run's list wins although the snapshot lists it first.
  busy: {
    runs,
    plans: [
      todo("plan-new", "run-2", [
        step("a", "Read the code", "completed", { durationMs: 1500 }),
        step("b", "Write the fix", "running"),
        step("c", "Run tests", "pending"),
      ], { explanation: "Small fix first." }),
      todo("plan-old", "run-1", [step("x", "Old step", "completed")]),
      { id: "proposal", threadId: "busy", runId: "run-2", nodeId: "n", status: "active", kind: "proposed_plan", markdown: "# Plan" },
    ],
    turnItems: [
      { id: "item-new", threadId: "busy", type: "todo_list", planId: "plan-new", steps: [], status: "running",
        startedAt: "2026-11-28T10:00:00.000Z", updatedAt: "2026-11-28T10:05:00.000Z" },
    ],
  },
  // Only a superseded list and a proposed plan: nothing to show.
  none: {
    runs,
    plans: [todo("gone", "run-2", [step("a", "Replaced", "pending")], { status: "superseded" })],
    turnItems: [],
  },
};
const shell = {
  threads: Object.keys(threads).map((id) => ({ id, title: id, projectId: "project", status: "running", activeRunId: "run-2" })),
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
    projection: { thread: { id }, messages: [], runtimeRequests: [], ...t },
  });
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send() {}
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
