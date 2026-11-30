import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CHECKPOINT_LIMIT, threadCheckpoints } from "../checkpoints.mjs";

test("threadCheckpoints normalizes ready checkpoints newest-first, bounds list, and never leaks paths", () => {
  const secretCwd = "/Users/tom/super-secret-repo/worktree-42";
  const secretRepoPath = "/Users/tom/other-tracked-repo";
  const checkpoints = [];
  const runs = [];
  const messages = [];
  for (let i = 1; i <= 60; i++) {
    runs.push({ id: `r${i}`, ordinal: i, status: "completed", userMessageId: `m${i}` });
    messages.push({ id: `m${i}`, runId: `r${i}`, role: "user", text: `  Turn ${i}\n\tprompt\x07 text  ` });
    checkpoints.push({
      id: `cp-${i}`,
      scopeId: "root",
      runId: `r${i}`,
      appRunOrdinal: i,
      ref: `refs/t3/cp-${i}`,
      status: "ready",
      capturedAt: `2026-11-29T12:00:${String(i % 60).padStart(2, "0")}Z`,
      files: [{ path: `src/f${i}.js`, additions: i, deletions: 1 }],
    });
  }
  // Extra edge entries: turn-0 baseline, stale/missing/error checkpoints, rolled-back run, tracked repo checkpoint.
  checkpoints.push(
    { id: "cp-0", scopeId: "root", runId: null, appRunOrdinal: null, status: "ready", files: [] },
    { id: "cp-stale", scopeId: "root", runId: "r61", appRunOrdinal: 61, status: "stale", files: [] },
    { id: "cp-missing", scopeId: "root", runId: "r62", appRunOrdinal: 62, status: "missing", files: [] },
    { id: "cp-error", scopeId: "root", runId: "r63", appRunOrdinal: 63, status: "error", files: [] },
    { id: "cp-rb", scopeId: "root", runId: "r64", appRunOrdinal: 64, status: "ready", files: [] },
    { id: "cp-repo", scopeId: "tracked", runId: "r60", appRunOrdinal: 60, status: "ready", files: [{ path: "doc.md", additions: 5, deletions: 2 }] },
  );
  runs.push({ id: "r64", ordinal: 64, status: "rolled_back", userMessageId: "m64" });

  const result = threadCheckpoints({
    thread: { id: "t1", deletedAt: null, archivedAt: null },
    checkpointScopes: [
      { id: "root", cwd: secretCwd, kind: "root_run" },
      { id: "tracked", cwd: secretRepoPath, repositoryPath: secretRepoPath, kind: "manual" },
    ],
    checkpoints,
    runs,
    messages,
  });

  assert.equal(result.items.length, CHECKPOINT_LIMIT);
  assert.equal(result.total, 60);
  assert.equal(result.canRollback, true);
  assert.equal(result.hasActiveRun, false);
  // Newest first, with tracked repo file counts merged into turn 60.
  assert.equal(result.items[0].turn, 60);
  assert.equal(result.items[0].id, "cp-60");
  assert.equal(result.items[0].fileCount, 2);
  assert.equal(result.items[0].additions, 65);
  assert.equal(result.items[0].deletions, 3);
  assert.equal(result.items[0].preview, "Turn 60 prompt text");
  assert.equal(result.items.at(-1).turn, 11);
  // No raw filesystem paths or git refs leak into the normalized output.
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretCwd), false);
  assert.equal(serialized.includes(secretRepoPath), false);
  assert.equal(serialized.includes("cwd"), false);
  assert.equal(serialized.includes("repositoryPath"), false);
  assert.equal(serialized.includes("refs/t3/"), false);

  // Active run disables canRollback while still exposing ready checkpoints for inspection.
  const busy = threadCheckpoints({
    thread: { id: "t1" },
    checkpointScopes: [{ id: "root", cwd: secretCwd }],
    checkpoints: [checkpoints[0]],
    runs: [runs[0], { id: "live", ordinal: 2, status: "running" }],
    messages,
  });
  assert.equal(busy.items.length, 1);
  assert.equal(busy.canRollback, false);
  assert.equal(busy.hasActiveRun, true);
});

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), "panel-checkpoints-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      fileURLToPath(new URL("./mock-checkpoints.mjs", import.meta.url)),
      fileURLToPath(new URL("../backend.mjs", import.meta.url)),
    ],
    { env: { ...process.env, T3_EDGE_DATA_DIR: dir }, stdio: ["pipe", "pipe", "inherit"] },
  );
  const calls = new Map();
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin, name: "fixture", value: "fixture" }),
      });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const commands = async () => {
    let raw = "";
    try {
      raw = await readFile(join(dir, "calls.jsonl"), "utf8");
    } catch {}
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === "orchestration.dispatchCommand")
      .map((r) => r.payload);
  };
  const close = async () => {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  };
  return { invoke, commands, close };
}

test("checkpoint.rollback dispatches with restoreFiles true/false, enforces guards, and reconciles", async () => {
  const { invoke, commands, close } = await harness();
  const at = (threadId) => ({ environmentId: "test", threadId });
  try {
    await invoke("snapshot", { waitForConnections: true });

    // Detail includes normalized checkpoints without leaking cwd.
    const ready = await invoke("thread", at("ready"));
    assert.equal(ready.checkpoints.canRollback, true);
    assert.deepEqual(
      ready.checkpoints.items.map((c) => [c.id, c.turn, c.fileCount, c.additions, c.deletions, c.preview]),
      [
        ["cp-3", 3, 0, 0, 0, "Summarize rollback options"],
        ["cp-2", 2, 2, 10, 1, "Wire UI modal and touch controls"],
        ["cp-1", 1, 1, 12, 3, "Add initial checkpoint support"],
      ],
    );
    assert.equal(JSON.stringify(ready.checkpoints).includes("/Users/secret"), false);

    // Busy thread, stale/error checkpoints, repo scope, and read-only subagent are rejected without dispatch.
    const busyDetail = await invoke("thread", at("busy"));
    assert.equal(busyDetail.checkpoints.canRollback, false);
    const busyRes = await invoke("checkpoint.rollback", {
      ...at("busy"),
      scopeId: "scope-busy",
      checkpointId: "cp-b1",
      restoreFiles: true,
    });
    assert.equal(busyRes.status, "rejected");
    assert.match(busyRes.error, /Stop the active run/);

    const staleRes = await invoke("checkpoint.rollback", {
      ...at("ready"),
      scopeId: "scope-ready",
      checkpointId: "cp-stale",
      restoreFiles: true,
    });
    assert.equal(staleRes.status, "rejected");
    assert.match(staleRes.error, /stale/);

    const repoRes = await invoke("checkpoint.rollback", {
      ...at("ready"),
      scopeId: "scope-repo",
      checkpointId: "cp-2-repo",
      restoreFiles: true,
    });
    assert.equal(repoRes.status, "rejected");
    assert.match(repoRes.error, /tracked repository/);

    await assert.rejects(
      invoke("checkpoint.rollback", {
        ...at("sub"),
        scopeId: "scope-sub",
        checkpointId: "cp-s1",
        restoreFiles: true,
      }),
      /read-only/,
    );
    assert.equal((await commands()).filter((c) => c.type === "checkpoint.rollback").length, 0);

    // Rollback with restoreFiles: false (conversation only); concurrent double-tap dedupes.
    const rbConvArgs = { ...at("ready"), scopeId: "scope-ready", checkpointId: "cp-2", restoreFiles: false };
    const [r1, r2] = await Promise.all([
      invoke("checkpoint.rollback", rbConvArgs),
      invoke("checkpoint.rollback", rbConvArgs),
    ]);
    assert.deepEqual([r1.status, r2.status], ["rolled_back", "rolled_back"]);

    let dispatched = (await commands()).filter((c) => c.type === "checkpoint.rollback");
    assert.equal(dispatched.length, 1);
    assert.match(dispatched[0].commandId, /^edge-checkpoint-rollback-[0-9a-f]{64}$/);
    assert.deepEqual(
      { ...dispatched[0], commandId: undefined },
      {
        type: "checkpoint.rollback",
        commandId: undefined,
        threadId: "ready",
        scopeId: "scope-ready",
        checkpointId: "cp-2",
        restoreFiles: false,
      },
    );
    // Turn 3 is now rolled_back/stale and disappears from ready checkpoints.
    const afterFirst = await invoke("thread", at("ready"));
    assert.deepEqual(afterFirst.checkpoints.items.map((c) => c.id), ["cp-2", "cp-1"]);

    // Rollback with restoreFiles: true to Turn 1.
    const rbFiles = await invoke("checkpoint.rollback", {
      ...at("ready"),
      scopeId: "scope-ready",
      checkpointId: "cp-1",
      restoreFiles: true,
    });
    assert.equal(rbFiles.status, "rolled_back");
    dispatched = (await commands()).filter((c) => c.type === "checkpoint.rollback");
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1].restoreFiles, true);
    assert.equal(dispatched[1].checkpointId, "cp-1");
    assert.deepEqual((await invoke("thread", at("ready"))).checkpoints.items.map((c) => c.id), ["cp-1"]);

    // Lost acknowledgement after server applied rollback reconciles cleanly.
    const dropRes = await invoke("checkpoint.rollback", {
      ...at("dropRb"),
      scopeId: "scope-drop",
      checkpointId: "cp-d1",
      restoreFiles: true,
    });
    assert.equal(dropRes.status, "rolled_back");

    // Lost acknowledgement with no state change returns unknown.
    const lostRes = await invoke("checkpoint.rollback", {
      ...at("lostRb"),
      scopeId: "scope-lost",
      checkpointId: "cp-l1",
      restoreFiles: true,
    });
    assert.equal(lostRes.status, "unknown");

    // Server dispatch rejection and recorded rollbackFailure both return rejected with reason.
    const srvRefused = await invoke("checkpoint.rollback", {
      ...at("failRb"),
      scopeId: "scope-fail",
      checkpointId: "cp-f1",
      restoreFiles: true,
    });
    assert.equal(srvRefused.status, "rejected");
    assert.match(srvRefused.error, /Shared workspace/);

    const recordedFail = await invoke("checkpoint.rollback", {
      ...at("failRb"),
      scopeId: "scope-fail",
      checkpointId: "cp-f2",
      restoreFiles: true,
    });
    assert.equal(recordedFail.status, "rejected");
    assert.match(recordedFail.error, /Git restore failed/);
  } finally {
    await close();
  }
});

test("queued.reorder moves items up and to the end, reconciles drops, and rejects started or read-only", async () => {
  const { invoke, commands, close } = await harness();
  const busy = { environmentId: "test", threadId: "busy" };
  try {
    await invoke("snapshot", { waitForConnections: true });
    const initial = await invoke("thread", busy);
    assert.deepEqual(
      initial.queued.map((q) => q.runId),
      ["q1", "q2", "q3", "q-race", "q-drop"],
    );

    // Move q2 before q1 (move up).
    const up = await invoke("queued.reorder", { ...busy, runId: "q2", beforeRunId: "q1" });
    assert.equal(up.status, "reordered");
    assert.deepEqual(up.queued.map((q) => q.runId), ["q2", "q1", "q3", "q-race", "q-drop"]);

    // Repeating an already-satisfied position is a no-op with no extra dispatch.
    const noop = await invoke("queued.reorder", { ...busy, runId: "q2", beforeRunId: "q1" });
    assert.equal(noop.status, "reordered");
    let reorders = (await commands()).filter((c) => c.type === "queued-run.reorder");
    assert.equal(reorders.length, 1);
    assert.match(reorders[0].commandId, /^edge-queue-reorder-[0-9a-f]{64}$/);
    assert.deepEqual(
      { ...reorders[0], commandId: undefined },
      { type: "queued-run.reorder", commandId: undefined, threadId: "busy", runId: "q2", beforeRunId: "q1" },
    );

    // Move q2 to the end with beforeRunId: null.
    const toEnd = await invoke("queued.reorder", { ...busy, runId: "q2", beforeRunId: null });
    assert.equal(toEnd.status, "reordered");
    assert.deepEqual(toEnd.queued.map((q) => q.runId), ["q1", "q3", "q-race", "q-drop", "q2"]);
    reorders = (await commands()).filter((c) => c.type === "queued-run.reorder");
    assert.equal(reorders.length, 2);
    assert.equal(reorders[1].beforeRunId, null);

    // Lost acknowledgement after T3 applied reorder reconciles from fresh projection.
    const dropped = await invoke("queued.reorder", { ...busy, runId: "q-drop", beforeRunId: "q1" });
    assert.equal(dropped.status, "reordered");
    assert.equal(dropped.queued[0].runId, "q-drop");

    // A run that starts racing between read and dispatch returns already_started.
    const raced = await invoke("queued.reorder", { ...busy, runId: "q-race", beforeRunId: "q1" });
    assert.equal(raced.status, "already_started");
    assert.match(raced.error, /already started/);
    // Trying again once already running also returns already_started without dispatching.
    const countBefore = (await commands()).filter((c) => c.type === "queued-run.reorder").length;
    const alreadyRunning = await invoke("queued.reorder", { ...busy, runId: "q-race", beforeRunId: "q1" });
    assert.equal(alreadyRunning.status, "already_started");
    assert.equal((await commands()).filter((c) => c.type === "queued-run.reorder").length, countBefore);

    // Invalid target positions and automatic runs are rejected without dispatching.
    const selfTarget = await invoke("queued.reorder", { ...busy, runId: "q1", beforeRunId: "q1" });
    assert.equal(selfTarget.status, "rejected");
    const autoTarget = await invoke("queued.reorder", { ...busy, runId: "q1", beforeRunId: "q-auto" });
    assert.equal(autoTarget.status, "rejected");
    const missingTarget = await invoke("queued.reorder", { ...busy, runId: "q1", beforeRunId: "nope" });
    assert.equal(missingTarget.status, "rejected");
    assert.equal((await commands()).filter((c) => c.type === "queued-run.reorder").length, countBefore);

    // Read-only subagent never dispatches.
    await assert.rejects(
      invoke("queued.reorder", { environmentId: "test", threadId: "sub", runId: "sq2", beforeRunId: "sq1" }),
      /read-only/,
    );
    assert.equal((await commands()).filter((c) => c.threadId === "sub").length, 0);
  } finally {
    await close();
  }
});
