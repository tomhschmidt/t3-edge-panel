// Panel rows for verification/subagents/check.py, built by the backend's own threadRow from
// shells shaped like a T3 0.1.13 host's: provider-native subagents are idle and runless, settled
// once finished, and the parent lists the running ones in pendingBackgroundTasks.
import { threadRow } from "../../backend/model.mjs";

const at = (minute) => new Date(Date.UTC(2026, 10, 28, 12, minute)).toISOString();
const lineage = (parentThreadId) => parentThreadId
  ? { parentThreadId, relationshipToParent: "subagent", rootThreadId: parentThreadId }
  : { parentThreadId: null, relationshipToParent: null, rootThreadId: null };
const thread = (id, title, extra = {}) => ({
  id, title, projectId: "relay", creationSource: "user", lineage: lineage(null), status: "completed",
  activityRunStatus: null, activeRunId: null, latestRunId: "run-" + id, updatedAt: at(30),
  settledOverride: null, settledAt: null, pendingBackgroundTasks: [], pendingRuntimeRequest: null,
  modelSelection: { instanceId: "claudeAgent", model: "claude-opus" }, ...extra,
});
const agent = (id, title, parent, extra = {}) => thread(id, title, {
  creationSource: "provider", lineage: lineage(parent), status: "idle", latestRunId: null, ...extra,
});
const settled = (minute) => ({ settledOverride: "settled", settledAt: at(minute) });
const task = (childThreadId, description) => ({ taskId: "task-" + childThreadId, description, kind: "subagent",
  providerInstanceId: "claudeAgent", childThreadId });
const live = [["a1", "Fix subagent counts"], ["a2", "Live command output"], ["a3", "Settle and snooze threads"]];

function shell(phase) {
  // background: three subagents run after the parent's turn; one-finished: the first one ends;
  // all-finished: every subagent ended and T3 settled them.
  const running = { background: live, "one-finished": live.slice(1), "all-finished": [] }[phase];
  return [
    thread("review", "Review client feature gaps", {
      pendingBackgroundTasks: running.map(([id, title]) => task(id, title)),
    }),
    ...live.map(([id, title], i) => agent(id, title, "review",
      phase === "all-finished" ? settled(40) : { updatedAt: at(31 + i) })),
    ...Array.from({ length: 10 }, (_, i) =>
      agent("old" + i, "Implement feature " + (i + 1), "review", settled(10 + i))),
    thread("workout", "Portable workout logging", { ...settled(5), updatedAt: at(5) }),
    agent("hevy", "Read help articles", "workout", settled(5)),
    // Its parent was archived, so the shell no longer lists it.
    agent("stray", "Summarize archived notes", "archived-parent", settled(2)),
    thread("solo", "Publish interface notes", { status: "running", activeRunId: "run-solo", activityRunStatus: "running" }),
  ];
}

const phase = process.argv[2] || "background";
const threads = shell(phase);
const env = { id: "mac", providers: new Map(), rows: new Map(), shell: new Map(threads.map((t) => [t.id, t])) };
const projects = new Map([["relay", { id: "relay", title: "Relay", projectIcon: { kind: "monogram", text: "RE", color: "green" } }]]);
process.stdout.write(JSON.stringify(threads.map((t) => threadRow(t, env, projects))));
