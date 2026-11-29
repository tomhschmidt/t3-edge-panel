import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { detail } from "../model.mjs";
import { currentPlan, latestTaskList, planLimits } from "../plan.mjs";

const step = (id, status, text = "Step " + id, extra = {}) => ({ id, text, status, ...extra });
const todo = (id, runId, steps, extra = {}) => ({
  id, threadId: "t", runId, nodeId: "n-" + id, status: "active", kind: "todo_list", steps, ...extra,
});
const runs = [
  { id: "r1", ordinal: 1, status: "completed" },
  { id: "r2", ordinal: 2, status: "running" },
  { id: "r3", ordinal: 3, status: "completed" },
];

test("the newest run's non-superseded task list is current, as in T3's findLatestTaskList", () => {
  // Run ordinal decides, not snapshot order.
  assert.equal(latestTaskList({ runs, plans: [todo("b", "r2", [step("1", "pending")]), todo("a", "r1", [step("1", "pending")])] }).id, "b");
  // A later entry wins a tie within one run.
  assert.equal(latestTaskList({ runs, plans: [todo("a", "r2", [step("1", "pending")]), todo("b", "r2", [step("1", "pending")])] }).id, "b");
  // Superseded lists and proposed plans never count; a list without a run sorts first.
  assert.equal(
    latestTaskList({
      runs,
      plans: [
        todo("old", "r1", [step("1", "pending")]),
        todo("gone", "r3", [step("1", "pending")], { status: "superseded" }),
        { id: "p", runId: "r3", kind: "proposed_plan", status: "active", markdown: "x" },
        todo("loose", null, [step("1", "pending")]),
      ],
    }).id,
    "old",
  );
  // T3 keeps a completed run's list on screen; it is not hidden when the run ends.
  assert.equal(latestTaskList({ runs, plans: [todo("done", "r3", [step("1", "completed")], { status: "completed" })] }).id, "done");
  // The newest list being empty hides the list rather than falling back to an older one.
  assert.equal(latestTaskList({ runs, plans: [todo("a", "r1", [step("1", "pending")]), todo("b", "r3", [])] }), null);
  assert.equal(latestTaskList({}), null);
  assert.equal(detail({ projection: {} }).plan, null);
});

test("detail exposes counts, steps, explanation, run and timestamps", () => {
  const plan = detail({
    projection: {
      runs,
      plans: [todo("p", "r2", [
        step("a", "completed", "Read", { durationMs: 2500 }),
        step("b", "running", "  Write  "),
        step("c", "pending", "Test", { durationMs: -1 }),
      ], { explanation: "Why\nthis order" })],
      turnItems: [
        { id: "i1", type: "todo_list", planId: "p", updatedAt: "2026-11-28T10:00:00Z", explanation: "older" },
        { id: "i2", type: "todo_list", planId: "p", updatedAt: "2026-11-28T10:02:00Z" },
        { id: "i3", type: "todo_list", planId: "other", updatedAt: "2026-11-28T11:00:00Z" },
      ],
    },
  }).plan;
  assert.deepEqual(plan, {
    id: "p",
    runId: "r2",
    runActive: true,
    total: 3,
    completed: 1,
    steps: [
      { id: "a", status: "completed", text: "Read", durationMs: 2500 },
      { id: "b", status: "running", text: "Write" },
      { id: "c", status: "pending", text: "Test" },
    ],
    hiddenSteps: 0,
    explanation: "Why\nthis order",
    updatedAt: "2026-11-28T10:02:00Z",
  });
  // A bounded snapshot leaves the explanation on the turn item.
  const bounded = currentPlan({
    runs,
    plans: [todo("p", "r3", [step("a", "completed")], { detailInTurnItem: true })],
    turnItems: [{ id: "i", type: "todo_list", planId: "p", explanation: "From the item", startedAt: "2026-11-28T09:00:00Z" }],
  });
  assert.equal(bounded.explanation, "From the item");
  assert.equal(bounded.updatedAt, "2026-11-28T09:00:00Z");
  assert.equal(bounded.runActive, false);
});

test("text the panel cannot show faithfully is marked unsupported and long lists are capped", () => {
  const plan = currentPlan({
    runs,
    plans: [todo("p", "r2", [
      step("rtl", "pending", "bad\u202e text"),
      step("zw", "running", "zero\u200bwidth"),
      step("bell", "pending", "ring\u0007"),
      step("odd", "blocked", "Unknown status"),
      step("long", "pending", "x".repeat(planLimits.text + 50)),
      step("emoji", "pending", "😀".repeat(planLimits.text + 1)),
      { id: 7, status: "completed", text: "No string id" },
    ], { explanation: "hidden‮flip" })],
  });
  assert.deepEqual(plan.steps.slice(0, 4), [
    { id: "rtl", status: "pending", unsupported: true },
    { id: "zw", status: "running", unsupported: true },
    { id: "bell", status: "pending", unsupported: true },
    { id: "odd", status: "pending", unsupported: true },
  ]);
  assert.equal(Array.from(plan.steps[4].text).length, planLimits.text);
  assert.ok(plan.steps[4].text.endsWith("…"));
  // Clipping never splits a surrogate pair.
  assert.equal(Array.from(plan.steps[5].text).length, planLimits.text);
  assert.ok(!/[\ud800-\udfff]…$/.test(plan.steps[5].text.replace(/😀/g, "")));
  assert.equal(plan.steps[6].id, "step-6");
  assert.equal(plan.completed, 1);
  assert.equal(plan.explanation, null);
  assert.equal(plan.explanationUnsupported, true);
  const many = currentPlan({
    runs,
    plans: [todo("p", "r2", Array.from({ length: planLimits.steps + 5 }, (_, i) => step("s" + i, i < 42 ? "completed" : "pending")))],
  });
  assert.equal(many.steps.length, planLimits.steps);
  assert.equal(many.hiddenSteps, 5);
  assert.equal(many.total, planLimits.steps + 5);
  // Counts cover the whole list, including steps beyond the cap.
  assert.equal(many.completed, 42);
});

test("the thread operation returns the current plan from the host projection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-plan-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-plan.mjs", import.meta.url));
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
  try {
    await invoke("snapshot", { waitForConnections: true });
    const busy = await invoke("thread", { environmentId: "test", threadId: "busy" });
    assert.deepEqual(busy.plan, {
      id: "plan-new",
      runId: "run-2",
      runActive: true,
      total: 3,
      completed: 1,
      steps: [
        { id: "a", status: "completed", text: "Read the code", durationMs: 1500 },
        { id: "b", status: "running", text: "Write the fix" },
        { id: "c", status: "pending", text: "Run tests" },
      ],
      hiddenSteps: 0,
      explanation: "Small fix first.",
      updatedAt: "2026-11-28T10:05:00.000Z",
    });
    const none = await invoke("thread", { environmentId: "test", threadId: "none" });
    assert.equal(none.plan, null);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
