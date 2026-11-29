import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { detail, threadRow } from "../model.mjs";
import { proposedPlan, splitPlan } from "../proposed-plan.mjs";

const plan = (overrides = {}) => ({ id: "p", threadId: "t", kind: "proposed_plan", status: "active", markdown: "# Title\n\nDo it.", ...overrides });
const projection = (overrides = {}) => ({
  thread: { id: "t", interactionMode: "plan" },
  messages: [],
  runs: [{ id: "r", status: "completed" }],
  plans: [plan()],
  runtimeRequests: [],
  ...overrides,
});

test("the actionable plan is the active proposed plan of a settled plan-mode thread", () => {
  const shown = detail({ projection: projection() }).proposedPlan;
  assert.equal(shown.id, "p");
  assert.equal(shown.title, "Title");
  assert.equal(shown.markdown, "Do it.");
  assert.equal(shown.available, true);
  assert.match(shown.revision, /^[0-9a-f]{64}$/);
  assert.notEqual(proposedPlan(projection({ plans: [plan({ markdown: "# Title\n\nDo more." })] })).revision, shown.revision);
  const none = [
    projection({ thread: { id: "t", interactionMode: "default" } }),
    projection({ runs: [{ id: "r", status: "running" }] }),
    projection({ runs: [{ id: "r", status: "queued" }] }),
    projection({ runtimeRequests: [{ id: "q", kind: "user_input", status: "pending" }] }),
    projection({ plans: [plan({ status: "completed" })] }),
    projection({ plans: [plan({ kind: "todo_list" })] }),
    projection({ plans: [plan({ threadId: "other" })] }),
    projection({ plans: undefined }),
  ];
  for (const p of none) assert.equal(proposedPlan(p), null);
  // The newest active plan wins.
  assert.equal(proposedPlan(projection({ plans: [plan(), plan({ id: "q" })] })).id, "q");
});

test("plans the panel cannot show faithfully fall back to Full workspace", () => {
  for (const markdown of ["", "  ", "bad‮text", "zero​width", "bell\u0007", "x".repeat(60001)]) {
    const shown = proposedPlan(projection({ plans: [plan({ markdown })] }));
    assert.equal(shown.available, false, JSON.stringify(markdown.slice(0, 20)));
    assert.equal(shown.markdown, undefined);
    assert.equal(shown.title, "Proposed plan");
    assert.match(shown.detail, /Full workspace/);
  }
  assert.equal(proposedPlan(projection({ plans: [plan({ markdown: "# T\r\n\r\n\tTabs and CRLF" })] })).available, true);
  assert.equal(proposedPlan(projection({ plans: [plan({ markdown: "# " + "x".repeat(201) + "\n\nBody" })] })).title, "Proposed plan");
});

test("titles and a leading summary heading are split off like T3", () => {
  assert.deepEqual(splitPlan("﻿\n# Plan ##\n\n## Summary\n\nBody\n"), { title: "Plan", body: "Body" });
  assert.deepEqual(splitPlan("Intro\n# Later"), { title: null, body: "Intro\n# Later" });
  assert.deepEqual(splitPlan("## Only\n\n- a"), { title: "Only", body: "- a" });
});

test("a proposed plan needs input only while its thread is in plan mode", () => {
  const env = { id: "e", rows: new Map(), providers: new Map() };
  const row = (t) =>
    threadRow({ id: "t", projectId: "p", status: "idle", hasActionableProposedPlan: true, ...t }, env, new Map()).state;
  assert.equal(row({ interactionMode: "plan" }), "needs_input");
  assert.equal(row({ interactionMode: "default" }), "idle");
});

test("implementing re-reads the plan, leaves plan mode, dispatches it and reconciles a dropped ack", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-plan-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-proposed-plan.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });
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
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const commands = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  try {
    const snapshot = await invoke("snapshot", { waitForConnections: true });
    const state = (id) => snapshot.threads.find((t) => t.id === id).state;
    assert.equal(state("plan"), "needs_input");
    assert.equal(state("left"), "idle");
    const at = (threadId) => ({ environmentId: "test", threadId });
    const shown = (await invoke("thread", at("plan"))).proposedPlan;
    assert.equal(shown.title, "Rewrite the cache");
    assert.equal(shown.markdown, "Use an LRU.\n\n- Step one");
    assert.equal((await invoke("thread", at("left"))).proposedPlan, null);
    assert.equal((await invoke("thread", at("busy"))).proposedPlan, null);
    // Threads out of plan mode or still running show no plan; their revision is the same hash.
    const markdown = "# Rewrite the cache\n\n## Summary\n\nUse an LRU.\n\n- Step one\n";
    const revision = (id) => createHash("sha256").update(JSON.stringify(["plan-" + id, markdown])).digest("hex");
    assert.equal(revision("plan"), shown.revision);
    const implement = (threadId, expectedRevision = revision(threadId), planId = "plan-" + threadId) =>
      invoke("implementPlan", { ...at(threadId), planId, expectedRevision });

    await assert.rejects(implement("plan", "old"), /plan changed/);
    await assert.rejects(implement("plan", shown.revision, "old-plan"), /implemented or replaced/);
    await assert.rejects(implement("plan", shown.revision, ""), /Select a proposed plan/);
    await assert.rejects(implement("child"), /read-only/);
    await assert.rejects(implement("busy"), /still working/);
    assert.deepEqual(await commands(), []);

    assert.deepEqual(await implement("plan"), { status: "confirmed" });
    assert.equal((await invoke("thread", at("plan"))).proposedPlan, null);
    // A repeated tap finds its own message instead of sending again.
    assert.deepEqual(await implement("plan"), { status: "confirmed" });

    // A thread already out of plan mode keeps its mode; only the plan is sent.
    assert.deepEqual(await implement("left"), { status: "confirmed" });
    assert.deepEqual(await implement("flaky"), { status: "confirmed" });
    assert.deepEqual(await implement("lost"), { status: "unknown" });
    // The retry reuses the same IDs and skips the mode switch that already landed.
    assert.deepEqual(await implement("lost"), { status: "confirmed" });

    const sent = await commands();
    assert.deepEqual(sent.map((c) => [c.threadId, c.type]), [
      ["plan", "thread.interaction-mode.set"],
      ["plan", "message.dispatch"],
      ["left", "message.dispatch"],
      ["flaky", "thread.interaction-mode.set"],
      ["flaky", "message.dispatch"],
      ["lost", "thread.interaction-mode.set"],
      ["lost", "message.dispatch"],
      ["lost", "message.dispatch"],
    ]);
    assert.deepEqual(sent[0], {
      type: "thread.interaction-mode.set",
      commandId: sent[0].commandId,
      threadId: "plan",
      interactionMode: "default",
    });
    assert.match(sent[0].commandId, /^edge-plan-mode-[0-9a-f]{64}$/);
    assert.deepEqual(sent[1], {
      type: "message.dispatch",
      commandId: sent[1].commandId,
      threadId: "plan",
      messageId: sent[1].messageId,
      createdBy: "user",
      creationSource: "web",
      text: "PLEASE IMPLEMENT THIS PLAN:\n# Rewrite the cache\n\n## Summary\n\nUse an LRU.\n\n- Step one\n",
      attachments: [],
      sourcePlanRef: { threadId: "plan", planId: "plan-plan" },
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
    assert.match(sent[1].commandId, /^edge-plan-[0-9a-f]{64}$/);
    assert.match(sent[1].messageId, /^edge-plan-message-[0-9a-f]{64}$/);
    assert.equal(sent[6].commandId, sent[7].commandId);
    assert.equal(sent[6].messageId, sent[7].messageId);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
