// Rows and thread views for verification/working-status/check.py, built by the backend's own
// threadRow and detail from T3 0.1.13-shaped shells and projections. Times count back from T0.
import { detail, threadRow } from "../../backend/model.mjs";

const [phase = "live", t0 = "2026-11-29T12:00:00.000Z"] = process.argv.slice(2);
const at = (seconds) => new Date(Date.parse(t0) + seconds * 1000).toISOString();
const lineage = (parentThreadId) => parentThreadId
  ? { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId }
  : { parentThreadId: null, relationshipToParent: null, rootThreadId: null };
const idle = (id, title, extra = {}) => ({
  id, title, projectId: "relay", creationSource: "user", lineage: lineage(null), status: "completed",
  activityRunStatus: null, activeRunId: null, latestRunId: "run-" + id, latestRunRequestedAt: at(-900),
  latestRunStartedAt: at(-890), latestRunCompletedAt: at(-600), activityRunStartedAt: null,
  blockedOnThreadWait: false, pendingBackgroundTasks: [], pendingRuntimeRequest: null, updatedAt: at(-600),
  settledOverride: null, settledAt: null, modelSelection: { instanceId: "codex", model: "gpt-6.2" }, ...extra,
});
const busy = (id, title, startedAgo, extra = {}) => idle(id, title, {
  status: "running", activityRunStatus: "running", activeRunId: "run-" + id, latestRunRequestedAt: at(-startedAgo - 3),
  latestRunStartedAt: at(-startedAgo), latestRunCompletedAt: null, activityRunStartedAt: at(-startedAgo),
  updatedAt: at(-1), ...extra,
});
const agent = (id, title, parent) => idle(id, title, {
  creationSource: "provider", lineage: lineage(parent), status: "idle", latestRunId: null,
  latestRunCompletedAt: null, modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
});

const longTool = "Read and summarize every architecture decision record under docs/adr together with the " +
  "migration notes, the release checklist and the incident reports from the last three quarters";
const live = phase === "live";
const shells = live ? [
  busy("run", "Trace navigation latency", 72),
  busy("think", "Draft migration notes", 5),
  busy("parent", "Review client feature gaps", 600, { modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" } }),
  agent("kid", "Subagent: Live working status line", "parent"),
  idle("bg", "Serve docs preview", { status: "completed", latestRunCompletedAt: at(-250),
    pendingBackgroundTasks: [{ taskId: "task-docs", kind: "subagent", description: "Subagent: Check broken links",
      childThreadId: "docs-agent" }] }),
  busy("long", "Summarize architecture records", 3725),
  busy("gate", "Verify release candidate", 30, { pendingRuntimeRequest: { id: "q", kind: "command", createdAt: at(-20) } }),
  idle("idle", "Publish interface notes"),
] : [
  idle("run", "Trace navigation latency", { latestRunCompletedAt: at(1) }),
  idle("think", "Draft migration notes"),
  idle("parent", "Review client feature gaps"),
  { ...agent("kid", "Subagent: Live working status line", "parent"), settledOverride: "settled", settledAt: at(1) },
  idle("bg", "Serve docs preview"),
  idle("long", "Summarize architecture records"),
  idle("gate", "Verify release candidate"),
  idle("idle", "Publish interface notes"),
];

// Projections: one live run per busy thread, with the turn items T3 records for it.
const item = (id, ordinal, type, extra = {}) => ({
  id: id + "-" + ordinal, threadId: id, runId: "run-" + id, nodeId: "node", parentItemId: null,
  providerTurnId: "turn-" + id, ordinal, type, status: "completed", title: null,
  startedAt: at(-60 + ordinal), completedAt: null, updatedAt: at(-60 + ordinal), ...extra,
});
function projection(t, items = []) {
  const working = Boolean(t.activeRunId);
  return {
    thread: { id: t.id, creationSource: t.creationSource, lineage: t.lineage },
    runs: [{ id: "run-" + t.id, threadId: t.id, ordinal: 1, providerInstanceId: t.modelSelection.instanceId,
      activeAttemptId: "att-" + t.id, status: working ? "running" : "completed",
      requestedAt: t.latestRunRequestedAt, startedAt: t.latestRunStartedAt, completedAt: working ? null : t.latestRunCompletedAt }],
    providerTurns: [{ id: "turn-" + t.id, runAttemptId: "att-" + t.id, ordinal: 1, status: working ? "running" : "completed" }],
    providerSessions: [{ id: "s-" + t.id, providerInstanceId: t.modelSelection.instanceId, driver: "codex", status: "ready" }],
    runtimeRequests: t.pendingRuntimeRequest ? [{ id: "q", kind: "command", status: "pending" }] : [],
    nodes: [],
    messages: [{ id: "u-" + t.id, role: "user", text: "Look into " + t.title.toLowerCase() + ".", createdAt: at(-900) }],
    turnItems: [item(t.id, 0, "user_message"), ...(working ? items : [])],
  };
}
const itemsFor = {
  run: [item("run", 1, "reasoning"), item("run", 2, "command_execution", { status: "running", input: "/bin/zsh -lc 'cd web && npm test'" })],
  think: [item("think", 1, "reasoning", { status: "running" })],
  parent: [item("parent", 1, "subagent", { status: "running", childThreadId: "kid" }),
    item("parent", 2, "subagent", { status: "running", childThreadId: "other" }),
    item("parent", 3, "assistant_message", { streaming: false })],
  long: [item("long", 1, "dynamic_tool", { status: "running", toolName: "read", title: longTool })],
};
const byId = new Map(shells.map((t) => [t.id, t]));
const details = {};
for (const t of shells) {
  const p = t.id === "kid" ? {
    thread: { id: "kid", creationSource: "provider", lineage: t.lineage },
    runs: [], providerTurns: [], providerSessions: [], runtimeRequests: [], messages: [],
    nodes: [{ kind: "root_turn", runId: null, status: live ? "running" : "completed", startedAt: at(-95) }],
    turnItems: live ? [{ ...item("kid", 1, "command_execution", { status: "running", input: "node probe.mjs" }), runId: null }] : [],
  } : projection(t, itemsFor[t.id]);
  const d = detail({ projection: p }, { shell: t });
  // The page reads approvals as the backend presents them.
  if (t.id === "gate") d.approvals = [{ id: "q", title: "Run release checks", detail: "npm run check", options: [], kind: "command" }];
  details[t.id] = d;
}
const env = { id: "mac", providers: new Map(), rows: new Map(), shell: byId };
const projects = new Map([["relay", { id: "relay", title: "Relay", projectIcon: { kind: "monogram", text: "RE", color: "green" } }]]);
process.stdout.write(JSON.stringify({ rows: shells.map((t) => threadRow(t, env, projects)), details }));
