import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("Settle and snooze dispatch T3's thread commands once, reconcile and report outcomes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-triage-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-triage.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args = {}) =>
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
  const act = (action, threadId, extra = {}) =>
    invoke("triage." + action, { environmentId: "test", threadId, ...extra });
  const dispatched = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  const rows = async () =>
    new Map((await invoke("snapshot")).threads.map((t) => [t.id, t]));
  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // Rows carry the settle and snooze state from the shell.
    let byId = await rows();
    assert.equal(byId.get("idle").settled, false);
    assert.equal(byId.get("idle").snoozedUntil, null);
    assert.equal(byId.get("done").settled, true);
    assert.ok(byId.get("done").settledAt);
    assert.equal(byId.get("raised").snoozeWoken, true, "a new approval ends the snooze early");
    assert.equal(byId.get("raised").snoozeBlocked, "Answer the pending approval before snoozing.");
    assert.equal(byId.get("later").snoozeWoken, false, "a question asked before the snooze waits");
    assert.equal(byId.get("later").snoozeBlocked, null);
    assert.equal(byId.get("failed").snoozeWoken, true, "a failure after the snooze wakes it");
    assert.equal(byId.get("rerun").latestRunId, "r2");

    // Settle: concurrent taps share one dispatch, bound to the run the panel showed.
    const [first, repeat] = await Promise.all([
      act("settle", "idle", { expectedLatestRunId: "r1" }),
      act("settle", "idle", { expectedLatestRunId: "r1" }),
    ]);
    assert.deepEqual(first, { status: "settled" });
    assert.deepEqual(repeat, { status: "settled" });
    let commands = await dispatched();
    assert.equal(commands.length, 1);
    const { commandId: settleId, ...settle } = commands[0];
    assert.match(settleId, /^edge-settle-[0-9a-f]{64}$/);
    assert.deepEqual(settle, { type: "thread.settle", expectedLatestRunId: "r1", threadId: "idle" });
    // The row moves to Settled before the shell stream echoes it.
    assert.equal((await rows()).get("idle").settled, true);
    // Settling a settled thread changes nothing.
    assert.deepEqual(await act("settle", "idle"), { status: "settled" });
    assert.equal((await dispatched()).length, 1);

    // Un-settle, then settle again: each change has its own command.
    assert.deepEqual(await act("unsettle", "idle"), { status: "unsettled" });
    assert.deepEqual(await act("settle", "idle"), { status: "settled" });
    commands = await dispatched();
    assert.deepEqual(commands.slice(1).map((c) => c.type), ["thread.unsettle", "thread.settle"]);
    assert.equal(commands[1].reason, "user");
    assert.notEqual(commands[2].commandId, settleId);
    assert.equal(commands[2].expectedLatestRunId, undefined);

    // T3's refusal comes back with its reason, without the thread id.
    assert.deepEqual(await act("settle", "running"), {
      status: "rejected",
      error: "Failed to settle thread. This thread is still running. Stop it before settling.",
    });
    // A newer run than the one shown is never settled.
    const rerun = await act("settle", "rerun", { expectedLatestRunId: "r1" });
    assert.equal(rerun.status, "rejected");
    assert.match(rerun.error, /another run/);
    // A dropped connection reconciles against the projection.
    assert.deepEqual(await act("settle", "dropped"), { status: "settled" });
    commands = await dispatched();
    assert.deepEqual(commands.slice(3).map((c) => c.threadId), ["running", "dropped"]);

    // Snooze until a chosen time; the same target from a second tap is one command.
    const until = new Date(Date.now() + 3 * 3600_000).toISOString();
    const [snoozed, again] = await Promise.all([
      act("snooze", "later", { snoozedUntil: until }),
      act("snooze", "later", { snoozedUntil: until }),
    ]);
    assert.deepEqual(snoozed, { status: "snoozed" });
    assert.deepEqual(again, { status: "snoozed" });
    commands = await dispatched();
    const { commandId: snoozeId, ...snooze } = commands.at(-1);
    assert.match(snoozeId, /^edge-snooze-[0-9a-f]{64}$/);
    assert.deepEqual(snooze, { type: "thread.snooze", snoozedUntil: until, threadId: "later" });
    assert.equal(commands.filter((c) => c.type === "thread.snooze").length, 1);
    assert.equal((await rows()).get("later").snoozedUntil, until);
    // Indefinitely uses T3's far-future wake.
    assert.deepEqual(await act("snooze", "idle", { snoozedUntil: "9999-12-31T23:59:59.000Z" }), { status: "snoozed" });
    // Past or malformed wake times never dispatch.
    const count = (await dispatched()).length;
    await assert.rejects(act("snooze", "idle", { snoozedUntil: new Date(Date.now() - 1000).toISOString() }), /in the future/);
    await assert.rejects(act("snooze", "idle", { snoozedUntil: "soon" }), /in the future/);

    // Wake: one unsnooze, then nothing left to wake.
    assert.deepEqual(await act("unsnooze", "later"), { status: "woken" });
    assert.deepEqual(await act("unsnooze", "later"), { status: "woken" });
    commands = await dispatched();
    assert.equal(commands.length, count + 1);
    assert.deepEqual({ ...commands.at(-1), commandId: undefined }, {
      type: "thread.unsnooze", reason: "user", threadId: "later", commandId: undefined,
    });

    // Subagents are read-only: rejected before any command.
    await assert.rejects(act("settle", "subagent"), /subagent is read-only/);
    await assert.rejects(act("snooze", "subagent", { snoozedUntil: until }), /subagent is read-only/);
    assert.equal((await dispatched()).length, count + 1);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
