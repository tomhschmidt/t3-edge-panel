// Panel rows for verification/subagent-controls/check.py, built by the backend's own threadRow
// from T3 0.1.13-shaped shells: a T3 delegate_task child runs its own run and asks for approval,
// a provider-native subagent runs in the parent's background work, another has finished.
import { threadRow } from "../../backend/model.mjs";

const at = (minute) => new Date(Date.UTC(2026, 10, 29, 12, minute)).toISOString();
const lineage = (parentThreadId) => parentThreadId
  ? { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId }
  : { parentThreadId: null, relationshipToParent: null, rootThreadId: null };
const thread = (id, title, extra = {}) => ({
  id, title, projectId: "relay", creationSource: "user", lineage: lineage(null), status: "completed",
  activityRunStatus: null, activeRunId: null, latestRunId: "run-" + id, updatedAt: at(30),
  settledOverride: null, settledAt: null, pendingBackgroundTasks: [], pendingRuntimeRequest: null,
  modelSelection: { instanceId: "claudeAgent", model: "claude-opus" }, ...extra,
});
const native = (id, title, parent, extra = {}) => thread(id, title, {
  creationSource: "provider", lineage: lineage(parent), status: "idle", latestRunId: null, ...extra,
});
const task = (childThreadId) => ({ taskId: "task-" + childThreadId, description: "Scan", kind: "subagent",
  providerInstanceId: "claudeAgent", childThreadId });

function shell(phase) {
  // asking: the delegated child waits on an approval while the scout runs; answered: the approval
  // was decided; stopped: the scout was stopped and T3 settled it.
  const asking = phase === "asking";
  const scoutLive = phase !== "stopped";
  return [
    thread("lead", "Ship release notes", { pendingBackgroundTasks: scoutLive ? [task("scout")] : [] }),
    thread("delegate", "Run regression suite", {
      creationSource: "agent", lineage: lineage("lead"), status: "running", activityRunStatus: "running",
      activeRunId: "run-delegate", updatedAt: at(31),
      pendingRuntimeRequest: asking ? { id: "req-1", kind: "command", createdAt: at(31) } : null,
    }),
    native("scout", "Code scout", "lead", scoutLive ? { updatedAt: at(32) }
      : { settledOverride: "settled", settledAt: at(33) }),
    native("done", "Summarize changelog", "lead", { settledOverride: "settled", settledAt: at(20) }),
    thread("solo", "Publish interface notes"),
  ];
}

const threads = shell(process.argv[2] || "asking");
const env = { id: "mac", providers: new Map(), rows: new Map(), shell: new Map(threads.map((t) => [t.id, t])) };
const projects = new Map([["relay", { id: "relay", title: "Relay", projectIcon: { kind: "monogram", text: "RE", color: "green" } }]]);
process.stdout.write(JSON.stringify(threads.map((t) => threadRow(t, env, projects))));
