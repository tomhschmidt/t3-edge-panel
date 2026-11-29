import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { threadRow } from "../model.mjs";

// Shapes recorded from a T3 0.1.13 shell: provider-native subagents (Claude's Task tool) never
// have runs, stay "idle", and are settled once finished; the parent carries the live work.
const parent = (extra) => ({
  id: "parent", title: "Parent", projectId: "project", creationSource: "user",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "parent" },
  status: "completed", activityRunStatus: null, activeRunId: null, latestRunId: "run-1",
  updatedAt: "2026-11-28T12:00:00.000Z", settledOverride: null, settledAt: null,
  pendingBackgroundTasks: [], pendingRuntimeRequest: null, ...extra,
});
const agent = (id, extra) => ({
  id, title: "Agent " + id, projectId: "project", creationSource: "provider",
  lineage: { parentThreadId: "parent", relationshipToParent: "subagent", rootThreadId: "parent" },
  status: "idle", activityRunStatus: null, activeRunId: null, latestRunId: null,
  updatedAt: "2026-11-28T12:00:00.000Z", settledOverride: null, settledAt: null, unsettledAt: null,
  snoozedUntil: null, autoSettleDisabledAt: null, pendingBackgroundTasks: [], pendingRuntimeRequest: null,
  ...extra,
});
const settled = { settledOverride: "settled", settledAt: "2026-11-28T12:01:00.000Z" };
const task = (childThreadId) => ({
  taskId: "task-" + childThreadId, description: "Work", kind: "subagent",
  providerInstanceId: "claudeAgent", childThreadId,
});
const rowsOf = (...threads) => {
  const env = { id: "test", providers: new Map(), rows: new Map(), shell: new Map(threads.map((t) => [t.id, t])) };
  return new Map(threads.map((t) => [t.id, threadRow(t, env, new Map())]));
};

test("subagent state follows the parent's live work, not the child's idle status", () => {
  // Settled children of a finished parent are finished, never "Idle".
  let rows = rowsOf(parent(), agent("a", settled), agent("b", settled));
  assert.deepEqual([rows.get("a").state, rows.get("b").state], ["finished", "finished"]);
  assert.equal(rows.get("a").readOnly, true);

  // A background subagent is the parent's pendingBackgroundTasks entry for that child.
  rows = rowsOf(parent({ pendingBackgroundTasks: [task("b")] }), agent("a", settled), agent("b"));
  assert.deepEqual([rows.get("parent").state, rows.get("a").state, rows.get("b").state],
    ["waiting", "finished", "running"]);

  // While the parent's run is active T3 lists no background work; an unsettled native child is its
  // foreground task, and a settled one already finished.
  rows = rowsOf(parent({ status: "running", activeRunId: "run-2", activityRunStatus: "running" }),
    agent("a", settled), agent("b"));
  assert.deepEqual([rows.get("a").state, rows.get("b").state], ["finished", "running"]);

  // Once the parent stops holding it, an unsettled child is finished even before T3 settles it.
  rows = rowsOf(parent(), agent("b"));
  assert.equal(rows.get("b").state, "finished");
  // A child the user unsettled is not revived by it.
  rows = rowsOf(parent(), agent("b", { settledOverride: "active", unsettledAt: "2026-11-28T12:02:00.000Z" }));
  assert.equal(rows.get("b").state, "finished");
  // A missing parent leaves nothing holding the child.
  rows = rowsOf(agent("b"));
  assert.equal(rows.get("b").state, "finished");

  // T3 delegate_task children run their own runs: their own state wins, and finished ones keep
  // T3's unread rule.
  const delegated = { creationSource: "agent", latestRunId: "run-c", lastVisitedAt: "2026-11-28T11:00:00.000Z",
    latestRunCompletedAt: "2026-11-28T12:00:00.000Z" };
  rows = rowsOf(parent({ status: "running", activeRunId: "run-2" }),
    agent("c", { ...delegated, status: "running", activeRunId: "run-c" }));
  assert.equal(rows.get("c").state, "running");
  rows = rowsOf(parent(), agent("c", { ...delegated, status: "completed" }));
  assert.deepEqual([rows.get("c").state, rows.get("c").unread], ["finished", true]);
  rows = rowsOf(parent(), agent("c", { ...delegated, pendingRuntimeRequest: { id: "r", kind: "command" } }));
  assert.equal(rows.get("c").state, "needs_input");
});

test("shell updates for the parent re-derive its subagents as they start and finish", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-subagents-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  await writeFile(join(dir, "shell.json"), JSON.stringify([
    parent(), agent("old1", settled), agent("old2", settled),
  ]));
  const fixture = fileURLToPath(new URL("./mock-subagents.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir }, stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args) => new Promise((resolve, reject) => {
    const id = randomUUID();
    calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
    write({ id, op, args });
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const shellUpdate = (patch) => appendFile(join(dir, "control.jsonl"), JSON.stringify(patch) + "\n");
  const states = async () => Object.fromEntries((await invoke("snapshot", {})).threads.map((t) => [t.id, t.state]));
  const until = async (expected) => {
    let last;
    for (let i = 0; i < 100; i++) {
      last = await states();
      if (Object.entries(expected).every(([id, state]) => last[id] === state)) return;
      await delay(20);
    }
    assert.fail("states " + JSON.stringify(last) + " never matched " + JSON.stringify(expected));
  };
  try {
    await invoke("snapshot", { waitForConnections: true });
    await until({ parent: "idle", old1: "finished", old2: "finished" });

    // The parent's run starts a subagent: T3 creates the child thread, idle and runless.
    await shellUpdate({ id: "parent", status: "running", activeRunId: "run-2", activityRunStatus: "running", latestRunId: "run-2" });
    await shellUpdate(agent("new1"));
    await until({ parent: "running", new1: "running", old1: "finished" });

    // The run ends with the subagent still working in the background.
    await shellUpdate({ id: "parent", status: "completed", activeRunId: null, activityRunStatus: null,
      pendingBackgroundTasks: [task("new1")] });
    await until({ parent: "waiting", new1: "running" });

    // A second background subagent appears, then the first finishes: only the parent changes.
    await shellUpdate(agent("new2"));
    await shellUpdate({ id: "parent", pendingBackgroundTasks: [task("new1"), task("new2")] });
    await until({ new1: "running", new2: "running" });
    await shellUpdate({ id: "parent", pendingBackgroundTasks: [task("new2")] });
    await until({ parent: "waiting", new1: "finished", new2: "running" });

    // T3 settles finished subagents later; they stay finished.
    await shellUpdate({ id: "new1", ...settled });
    await shellUpdate({ id: "parent", pendingBackgroundTasks: [] });
    await shellUpdate({ id: "new2", ...settled });
    await until({ parent: "idle", new1: "finished", new2: "finished", old1: "finished" });
  } finally {
    child.stdin.end();
    await once(child, "exit");
    await rm(dir, { recursive: true, force: true });
  }
});
