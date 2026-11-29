import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { threadRow } from "../model.mjs";

const env = { id: "test", providers: new Map(), rows: new Map() };
const row = (overrides) => threadRow({
  id: "t", title: "T", projectId: "p", status: "idle", activeRunId: null,
  latestRunId: "run", updatedAt: "2026-11-28T12:00:00.000Z",
  latestRunCompletedAt: "2026-11-28T12:00:00.000Z",
  lastVisitedAt: "2026-11-28T11:00:00.000Z",
  lineage: { relationshipToParent: null, parentThreadId: null }, ...overrides,
}, env, new Map());

test("unread mirrors T3's unseen-completion rule on ready rows", () => {
  assert.equal(row({}).unread, true);
  // Visited at or after completion.
  assert.equal(row({ lastVisitedAt: "2026-11-28T12:00:00.000Z" }).unread, false);
  // Activity after the visit that is not a completion does not make a thread unread.
  assert.equal(row({ lastVisitedAt: "2026-11-28T12:00:00.000Z", updatedAt: "2026-11-28T12:05:00.000Z" }).unread, false);
  // Never visited, or a server without visit tracking.
  assert.equal(row({ lastVisitedAt: null }).unread, false);
  assert.equal(row({ lastVisitedAt: undefined }).unread, false);
  // No run, a stopped run, or a cancelled run.
  assert.equal(row({ latestRunId: null }).unread, false);
  assert.equal(row({ status: "interrupted" }).unread, false);
  assert.equal(row({ status: "cancelled" }).unread, false);
  // Older servers omit latestRunCompletedAt; a settled thread is completed at updatedAt.
  assert.equal(row({ latestRunCompletedAt: undefined }).unread, true);
  assert.equal(row({ latestRunCompletedAt: null }).unread, false);
  // A malformed watermark reads unread, as in T3.
  assert.equal(row({ lastVisitedAt: "not a date" }).unread, true);
  // Status precedence: work, requests, background holds and failures replace Done.
  assert.equal(row({ status: "running", activeRunId: "run" }).unread, false);
  assert.equal(row({ pendingRuntimeRequest: { id: "r", kind: "command" } }).unread, false);
  assert.equal(row({ pendingBackgroundTasks: [{ id: "b" }] }).unread, false);
  assert.equal(row({ pendingGuestMessageCount: 1 }).unread, false);
  assert.equal(row({ status: "failed" }).unread, false);
  // Subagents use the same rule; they remain read-only for replies.
  const agent = row({ lineage: { relationshipToParent: "subagent", parentThreadId: "parent" } });
  assert.deepEqual([agent.unread, agent.readOnly], [true, true]);
});

test("visits dispatch thread.visit with T3's watermark, throttle and dedupe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-unread-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-unread.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir, T3_EDGE_VISIT_THROTTLE_MS: "400" },
    stdio: ["pipe", "pipe", "inherit"],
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
  const visits = async () => (await readFile(join(dir, "calls.jsonl"), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((c) => c.method === "orchestration.dispatchCommand" && c.payload.type === "thread.visit")
    .map((c) => c.payload);
  const until = async (check) => {
    for (let i = 0; i < 100; i++) { if (await check()) return; await delay(20); }
    assert.fail("condition not met");
  };
  const shellUpdate = (patch) => appendFile(join(dir, "control.jsonl"), JSON.stringify(patch) + "\n");
  const selection = (threadId) => ({ environmentId: "test", threadId });
  const unread = async (id) => (await invoke("snapshot", {})).threads.find((t) => t.id === id).unread;
  try {
    await invoke("snapshot", { waitForConnections: true });
    assert.equal(await unread("done"), true);
    assert.equal(await unread("legacy"), false);

    // Opening sends one visit at the shell's updatedAt, flagged as an open.
    assert.equal((await invoke("visit", { ...selection("done"), opened: true, openId: "open-1" })).status, "sent");
    await until(async () => (await visits()).length === 1);
    const [first] = await visits();
    assert.deepEqual(
      { type: first.type, threadId: first.threadId, visitedAt: first.visitedAt, opened: first.opened },
      { type: "thread.visit", threadId: "done", visitedAt: "2026-11-28T12:00:00.000Z", opened: true });
    assert.match(first.commandId, /^edge-visit-[0-9a-f]{64}$/);
    await until(async () => (await unread("done")) === false);

    // A retried open replays the same command; a new open is a distinct command.
    await invoke("visit", { ...selection("done"), opened: true, openId: "open-1" });
    await invoke("visit", { ...selection("done"), opened: true, openId: "open-2" });
    await until(async () => (await visits()).length === 3);
    const ids = (await visits()).map((v) => v.commandId);
    assert.equal(ids[1], ids[0]);
    assert.notEqual(ids[2], ids[0]);
    // Nothing new to read: no visit.
    assert.equal((await invoke("visit", selection("done"))).status, "current");

    // Streaming activity on the viewed thread is visited after the throttle, without opened.
    await delay(450);
    await shellUpdate({ id: "done", updatedAt: "2026-11-28T12:01:00.000Z" });
    await shellUpdate({ id: "done", updatedAt: "2026-11-28T12:01:30.000Z" });
    await until(async () => (await visits()).length === 4);
    await shellUpdate({ id: "done", updatedAt: "2026-11-28T12:01:40.000Z" });
    await delay(150);
    assert.equal((await visits()).length, 4, "throttled while a run streams");
    await until(async () => (await visits()).length === 5);
    const throttled = (await visits())[4];
    assert.equal(throttled.visitedAt, "2026-11-28T12:01:40.000Z");
    assert.equal(throttled.opened, undefined);

    // A completed run is visited at once, inside the throttle window.
    await shellUpdate({ id: "done", updatedAt: "2026-11-28T12:02:00.000Z", latestRunCompletedAt: "2026-11-28T12:02:00.000Z" });
    await until(async () => (await visits()).length === 6);
    assert.equal((await visits())[5].visitedAt, "2026-11-28T12:02:00.000Z");

    // After the panel stops viewing, new completions stay unread and nothing is sent.
    assert.equal((await invoke("visit", { viewing: false })).status, "stopped");
    await shellUpdate({ id: "done", updatedAt: "2026-11-28T12:03:00.000Z", latestRunCompletedAt: "2026-11-28T12:03:00.000Z" });
    await until(async () => (await unread("done")) === true);
    await delay(500);
    assert.equal((await visits()).length, 6);

    // Servers without visit tracking are left alone.
    assert.equal((await invoke("visit", { ...selection("legacy"), opened: true })).status, "unsupported");
    assert.equal((await visits()).length, 6);
    await assert.rejects(invoke("visit", { environmentId: "missing", threadId: "done" }), /paired environment/);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
