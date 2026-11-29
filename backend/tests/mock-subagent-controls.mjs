// T3 fixture for subagent approvals and Stop. Shapes follow a T3 0.1.13 host: provider-native
// subagents are idle and runless with their task on the parent's `subagents` records; T3
// delegate_task children (creationSource "agent") have runs and runtime requests of their own.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = "2026-11-29T12:00:00.000Z";
const lineage = (parentThreadId) => parentThreadId
  ? { parentThreadId, relationshipToParent: "subagent", rootThreadId: "lead" }
  : { parentThreadId: null, relationshipToParent: null, rootThreadId: null };
const top = (id, extra = {}) => ({
  id, title: id, projectId: "project", creationSource: "user", lineage: lineage(null),
  status: "completed", activityRunStatus: null, activeRunId: null, latestRunId: "run-" + id,
  updatedAt: at, settledOverride: null, settledAt: null, pendingBackgroundTasks: [],
  pendingRuntimeRequest: null, ...extra,
});
// A T3 delegate_task child: its own run, its own requests.
const delegated = (id, parent, extra = {}) => top(id, {
  creationSource: "agent", lineage: lineage(parent), status: "running", activityRunStatus: "running",
  activeRunId: "run-" + id, ...extra,
});
const native = (id, parent, extra = {}) => top(id, {
  creationSource: "provider", lineage: lineage(parent), status: "idle", latestRunId: null, ...extra,
});
const asking = (id, kind = "command") => ({ pendingRuntimeRequest: { id, kind, createdAt: at } });
const task = (childThreadId) => ({ taskId: "task-" + childThreadId, kind: "subagent", childThreadId });
const nativeAgents = ["scout", "weak", "racer", "refused", "flow"];

const shellThreads = [
  top("lead", { title: "Lead", status: "running", activityRunStatus: "running", activeRunId: "run-lead",
    pendingBackgroundTasks: nativeAgents.map(task) }),
  delegated("delegate", "lead", { title: "Delegate tests", ...asking("req-1") }),
  delegated("deep", "delegate", { title: "Deep edit", ...asking("req-2", "file-change") }),
  // Its run ended: the request is dead, so the parent is not asked.
  delegated("idle-ask", "lead", { status: "completed", activityRunStatus: null, activeRunId: null, ...asking("req-3") }),
  // Questions go to the coordinating agent, not the user.
  delegated("asker", "lead", asking("req-4", "user_input")),
  // The shell still lists it under lead; T3 has since moved it.
  delegated("moved", "lead"),
  ...nativeAgents.map((id) => native(id, "lead", { title: "Agent " + id })),
  native("done", "lead", { settledOverride: "settled", settledAt: at }),
  top("other", { title: "Other" }),
  delegated("stranger", "other", { title: "Stranger", ...asking("req-9") }),
  top("host", { title: "Host" }),
  delegated("late", "host", { title: "Late" }),
];
const approval = (id, kind, prompt) => ({
  item: { type: "approval_request", id: "item-" + id, requestId: id, requestKind: kind, prompt, title: "Allow " + kind },
  request: { id, kind, status: "pending", responseCapability: { type: "live" }, createdAt: at },
});
const requests = {
  delegate: [approval("req-1", "command", "npm test"), approval("req-gone", "command", "rm -rf build")],
  deep: [approval("req-2", "file-change", "Edit README.md")],
  "idle-ask": [approval("req-3", "command", "ls")],
  moved: [approval("req-5", "command", "git push")],
  stranger: [approval("req-9", "command", "make")],
};
requests.delegate[1].request.status = "resolved";
const record = (id, extra = {}) => ({
  id: "node-" + id, threadId: "lead", runId: "run-lead", parentNodeId: "node-root",
  origin: "provider_native", createdBy: "agent", driver: "claudeAgent", providerInstanceId: "claudeAgent",
  providerThreadId: null, childThreadId: id,
  nativeTaskRef: { driver: "claudeAgent", nativeId: "task-" + id, strength: "strong" },
  prompt: "Prompt for " + id, title: "Agent " + id, model: "claude-haiku", status: "running", result: null,
  startedAt: at, completedAt: null, updatedAt: at, ...extra,
});
const longPrompt = "Run the full regression suite on the release branch and report every failure with its log excerpt";
const subagents = [
  record("scout", { title: "Subagent: /root/code_scout" }),
  record("weak", { nativeTaskRef: { driver: "claudeAgent", nativeId: "task-weak", strength: "weak" } }),
  record("racer"),
  record("refused"),
  record("flow", { workflow: { id: "wf", name: "Release checklist", phases: [], agents: [] } }),
  record("done", { status: "completed", completedAt: at }),
  record("delegate", { origin: "app_owned", nativeTaskRef: null, title: null, prompt: longPrompt }),
];
const lineageOf = { moved: lineage("other") };

function record_(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
const byId = new Map(shellThreads.map((t) => [t.id, t]));
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell")
    return Response.json({ threads: shellThreads, projects: [{ id: "project", title: "Project" }], snapshotSequence: 1 });
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  const t = byId.get(id);
  if (!t) throw Error("Unhandled test URL " + pathname);
  record_({ method: "projection", payload: id });
  const own = requests[id] ?? [];
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: { id, lineage: lineageOf[id] ?? t.lineage },
      messages: [],
      turnItems: own.map((r) => r.item),
      runtimeRequests: own.map((r) => r.request),
      runs: t.activeRunId ? [{ id: t.activeRunId, status: "running" }] : [],
      subagents: id === "lead" ? subagents : [],
    },
  });
};
const setStatus = (id, status) => {
  subagents.find((s) => s.id === id).status = status;
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  packet(data) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })));
  }
  reply(packet, exit) {
    this.packet({ _tag: "Exit", requestId: packet.id, exit });
  }
  fail(packet) {
    this.reply(packet, { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "OrchestrationDispatchCommandError" } }] });
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record_({ method: packet.tag, payload: packet.payload });
    if (packet.tag === "orchestration.subscribeShell") {
      // Later, the delegated child of "host" asks for approval.
      const late = { ...byId.get("late"), ...asking("req-late"), updatedAt: "2026-11-29T12:05:00.000Z" };
      return this.packet({ _tag: "Chunk", requestId: packet.id,
        values: [{ kind: "thread.updated", location: "active", thread: late, sequence: 2 }] });
    }
    if (packet.tag === "server.getConfig")
      return this.reply(packet, { _tag: "Success", value: { environment: { capabilities: { threadStop: true } } } });
    if (packet.tag === "orchestration.stopWorkflow") {
      setStatus(packet.payload.subagentId, "cancelled");
      return this.reply(packet, { _tag: "Success", value: null });
    }
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const command = packet.payload;
    if (command.type === "subagent.stop") {
      if (command.subagentId === "node-racer") {
        setStatus("node-racer", "completed");
        return this.fail(packet);
      }
      if (command.subagentId === "node-refused") return this.fail(packet);
      // A bound app-owned task keeps running until its child stops (Orchestrator.ts:14080-14097).
      if (command.subagentId !== "node-delegate") setStatus(command.subagentId, "interrupted");
    }
    if (command.type === "thread.stop" && command.threadId === "delegate") setStatus("node-delegate", "cancelled");
    if (command.type === "runtime-request.respond")
      for (const list of Object.values(requests))
        for (const r of list) if (r.request.id === command.requestId) r.request.status = "resolved";
    this.reply(packet, { _tag: "Success", value: { sequence: 2 } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
