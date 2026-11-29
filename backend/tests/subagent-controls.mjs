import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { threadRow } from "../model.mjs";
import { subagentLabel, subagentStopTarget } from "../subagent-controls.mjs";

const parent = (extra) => ({
  id: "parent", title: "Parent", projectId: "project", creationSource: "user",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "parent" },
  status: "completed", activityRunStatus: null, activeRunId: null, latestRunId: "run-1",
  updatedAt: "2026-11-29T12:00:00.000Z", pendingBackgroundTasks: [], pendingRuntimeRequest: null, ...extra,
});
const child = (id, parentThreadId, extra) => parent({
  id, title: "Child " + id, creationSource: "agent", status: "running", activityRunStatus: "running",
  activeRunId: "run-" + id, lineage: { parentThreadId, relationshipToParent: "subagent", rootThreadId: "parent" },
  ...extra,
});
const rowsOf = (...threads) => {
  const env = { id: "test", providers: new Map(), rows: new Map(), shell: new Map(threads.map((t) => [t.id, t])) };
  return new Map(threads.map((t) => [t.id, threadRow(t, env, new Map())]));
};
const asks = (kind = "command") => ({ pendingRuntimeRequest: { id: "r", kind, createdAt: "2026-11-29T12:00:00.000Z" } });

test("a subagent's live approval raises the hands of the threads above it", () => {
  let rows = rowsOf(parent(), child("a", "parent", asks()));
  assert.deepEqual([rows.get("parent").state, rows.get("a").state], ["needs_input", "needs_input"]);
  assert.equal(rows.get("parent").unread, false);
  // Through nested subagents to the root.
  rows = rowsOf(parent(), child("a", "parent"), child("b", "a", asks("file-change")));
  assert.deepEqual(["parent", "a", "b"].map((id) => rows.get(id).state), ["needs_input", "needs_input", "needs_input"]);
  // Not for questions (the coordinating agent answers them), ended runs, provider-native children
  // (they ask on the parent's own thread) or another thread's subagents.
  for (const extra of [asks("user_input"), { ...asks(), activityRunStatus: null, status: "completed" },
    { ...asks(), creationSource: "provider" }, asks("auth_refresh")])
    assert.equal(rowsOf(parent(), child("a", "parent", extra)).get("parent").state, "idle", JSON.stringify(extra));
  rows = rowsOf(parent(), parent({ id: "other" }), child("a", "other", asks()));
  assert.deepEqual([rows.get("parent").state, rows.get("other").state], ["idle", "needs_input"]);
});

test("Stop targets follow T3's resolveSubagentStopTarget", () => {
  const native = {
    id: "node-1", threadId: "parent", runId: "run-1", origin: "provider_native", driver: "claudeAgent",
    childThreadId: "child", status: "running", title: null, prompt: "Audit the timestamps",
    nativeTaskRef: { driver: "claudeAgent", nativeId: "native-task", strength: "strong" },
  };
  for (const status of ["pending", "running", "waiting"])
    assert.equal(subagentStopTarget({ ...native, status }), "agent", status);
  for (const status of ["idle", "completed", "failed", "cancelled", "interrupted"])
    assert.equal(subagentStopTarget({ ...native, status }), null, status);
  assert.equal(subagentStopTarget({ ...native, nativeTaskRef: null }), null);
  assert.equal(subagentStopTarget({ ...native, nativeTaskRef: { ...native.nativeTaskRef, strength: "weak" } }), null);
  assert.equal(subagentStopTarget({ ...native, runId: null }), null);
  assert.equal(subagentStopTarget({ ...native, driver: "codex" }), null);
  const owned = { ...native, origin: "app_owned", nativeTaskRef: null };
  assert.equal(subagentStopTarget(owned), "agent");
  assert.equal(subagentStopTarget({ ...owned, childThreadId: null }), null);
  const workflow = { ...native, workflow: { name: "Review" } };
  assert.equal(subagentStopTarget(workflow), "workflow");
  assert.equal(subagentStopTarget({ ...workflow, status: "waiting" }), null);
  // Labels as SubagentStopButton confirms them.
  assert.equal(subagentLabel(native), "Audit the timestamps");
  assert.equal(subagentLabel({ ...native, title: "Subagent: /root/code_reviewer" }), "Code Reviewer");
  assert.equal(subagentLabel({ ...native, title: "  ", prompt: "x".repeat(81) }), "x".repeat(77) + "...");
  assert.equal(subagentLabel({ ...native, prompt: "" }), "Subagent");
  assert.equal(subagentLabel(workflow), "Review");
});

test("subagent approvals route to the subagent, and Stop to its task", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-subagent-controls-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-subagent-controls.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const proc = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = (data) => proc.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    });
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const env = { environmentId: "test" };
  const log = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const commands = async () =>
    (await log()).filter((row) => row.method === "orchestration.dispatchCommand").map((row) => row.payload);
  const strip = ({ commandId, ...command }) => command;
  try {
    const snap = await invoke("snapshot", { waitForConnections: true });
    const rows = new Map(snap.threads.map((t) => [t.id, t]));
    // The parent needs input while its delegated subagent waits on an approval.
    assert.equal(rows.get("lead").state, "needs_input");
    assert.equal(rows.get("other").state, "needs_input");
    assert.equal(rows.get("scout").state, "running");
    assert.equal(rows.get("done").state, "finished");

    // A shell update that brings a subagent's approval re-derives the thread above it.
    let host;
    for (let i = 0; i < 50 && host?.state !== "needs_input"; i++, await delay(20))
      host = (await invoke("snapshot", {})).threads.find((t) => t.id === "host");
    assert.equal(host.state, "needs_input");

    // The parent lists its subagents' live approvals, nested ones too, labelled with their titles.
    const lead = await invoke("thread", { ...env, threadId: "lead" });
    assert.deepEqual(lead.approvals.map((r) => [r.id, r.threadId, r.from]),
      [["req-1", "delegate", "Delegate tests"], ["req-2", "deep", "Deep edit"]]);
    assert.equal(lead.approvals[0].detail, "npm test");
    assert.deepEqual(lead.approvals[0].options.map((o) => o.id), ["accept", "decline"]);
    assert.equal(lead.subagentStop, undefined, "a parent offers no subagent Stop of its own");
    // The subagent's own view lists its request as well.
    const own = await invoke("thread", { ...env, threadId: "delegate" });
    assert.deepEqual(own.approvals.map((r) => [r.id, r.threadId]), [["req-1", undefined], ["req-2", "deep"]]);

    // A decision goes to the subagent's thread with the subagent's request id.
    const decide = (threadId, requestId, extra = {}) =>
      invoke("approval", { ...env, threadId, requestId, decision: "accept", parentThreadId: "lead", ...extra });
    assert.deepEqual(await decide("delegate", "req-1", { expectedRevision: lead.approvals[0].revision }), { ok: true });
    assert.deepEqual(await decide("deep", "req-2"), { ok: true });
    let sent = await commands();
    assert.deepEqual(sent.map(strip), [
      { type: "runtime-request.respond", threadId: "delegate", requestId: "req-1", decision: "accept" },
      { type: "runtime-request.respond", threadId: "deep", requestId: "req-2", decision: "accept" },
    ]);
    assert.match(sent[0].commandId, /^edge-decision-[0-9a-f]{64}$/);

    // Refused: a request no longer pending, a subagent under another thread, one the fresh
    // projection moved, an unknown thread, or no parent named.
    await assert.rejects(decide("delegate", "req-gone"), /answered or expired/);
    await assert.rejects(decide("delegate", "req-1"), /answered or expired/);
    await assert.rejects(decide("stranger", "req-9"), /no longer belongs/);
    await assert.rejects(decide("moved", "req-5"), /no longer belongs/);
    await assert.rejects(decide("stranger", "req-9", { parentThreadId: "missing" }), /archived, deleted/);
    await assert.rejects(decide("stranger", "req-9", { parentThreadId: undefined }), /subagent is read-only/);
    // Everything else stays refused for subagents.
    await assert.rejects(invoke("send", { ...env, threadId: "delegate", clientId: "c", text: "hi" }), /subagent is read-only/);
    await assert.rejects(invoke("interrupt", { ...env, threadId: "delegate", expectedRunId: "run-delegate" }), /subagent is read-only/);
    await assert.rejects(invoke("triage.settle", { ...env, threadId: "delegate" }), /read-only/);
    assert.equal((await commands()).length, 2);

    // Stop is offered on a live subagent whose task T3 can stop.
    const scout = await invoke("thread", { ...env, threadId: "scout" });
    assert.deepEqual(scout.subagentStop, { subagentId: "node-scout", kind: "agent", label: "Code Scout" });
    assert.equal((await invoke("thread", { ...env, threadId: "weak" })).subagentStop, undefined);
    assert.equal((await invoke("thread", { ...env, threadId: "done" })).subagentStop, undefined);
    assert.deepEqual((await invoke("thread", { ...env, threadId: "flow" })).subagentStop,
      { subagentId: "node-flow", kind: "workflow", label: "Release checklist" });

    const stop = (threadId, subagentId = "node-" + threadId) =>
      invoke("stopSubagent", { ...env, threadId, subagentId });
    // A provider-native task: subagent.stop on the parent with the task's run, once for two taps.
    const [first, repeat] = await Promise.all([stop("scout"), stop("scout")]);
    assert.deepEqual([first, repeat], [{ status: "stopped" }, { status: "stopped" }]);
    sent = (await commands()).slice(2);
    assert.equal(sent.length, 1);
    assert.match(sent[0].commandId, /^edge-subagent-stop-[0-9a-f]{64}$/);
    assert.deepEqual(strip(sent[0]),
      { type: "subagent.stop", threadId: "lead", runId: "run-lead", subagentId: "node-scout" });
    // Refused once it is no longer running, by a fresh read of the parent.
    assert.deepEqual(await stop("scout"), { status: "stopped" });
    assert.deepEqual(await stop("done"), { status: "ended" });
    assert.equal((await commands()).length, 3);
    // A different task than the one confirmed, an untargetable one, and a thread that is no subagent.
    assert.equal((await stop("racer", "node-other")).status, "rejected");
    await assert.rejects(stop("weak"), /Could not stop agent\. Stop it in Full workspace/);
    await assert.rejects(stop("lead", "node-lead"), /Select a running subagent/);
    await assert.rejects(invoke("stopSubagent", { ...env, threadId: "scout" }), /Select a running subagent/);
    assert.equal((await commands()).length, 3);
    // T3 refuses a task that ended in flight: reconciled. One still running: "Could not stop agent".
    assert.deepEqual(await stop("racer"), { status: "ended" });
    await assert.rejects(stop("refused"), /^Error: Could not stop agent\.$/);

    // An app-owned task: the parent ends the task, then the child thread stops (T3 threadStop).
    assert.deepEqual(await stop("delegate"), { status: "stopped" });
    sent = (await commands()).slice(5).map(strip);
    assert.deepEqual(sent, [
      { type: "subagent.stop", threadId: "lead", runId: "run-lead", subagentId: "node-delegate" },
      { type: "thread.stop", threadId: "delegate" },
    ]);
    // A workflow stops through stopWorkflow.
    assert.deepEqual(await stop("flow"), { status: "stopped" });
    const workflow = (await log()).filter((row) => row.method === "orchestration.stopWorkflow");
    assert.deepEqual(workflow.map((row) => row.payload), [{ threadId: "lead", subagentId: "node-flow" }]);
  } finally {
    const exited = once(proc, "exit");
    proc.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
