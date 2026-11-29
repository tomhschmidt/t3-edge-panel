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

test("Stop interrupts only the confirmed run of a writable thread", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-interrupt-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-interrupt.mjs", import.meta.url));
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
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin, name: "fixture", value: "fixture" }),
      });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const stop = (threadId, expectedRunId = "r1") =>
    invoke("interrupt", { environmentId: "test", threadId, expectedRunId });
  const dispatched = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // Success: one run-bound interrupt that holds the queue, like T3 mobile's Stop.
    const [first, repeat] = await Promise.all([stop("running"), stop("running")]);
    assert.deepEqual(first, { status: "stopped" });
    assert.deepEqual(repeat, { status: "stopped" });
    let commands = await dispatched();
    assert.equal(commands.length, 1, "concurrent taps share one dispatch");
    const { commandId, ...command } = commands[0];
    assert.match(commandId, /^edge-interrupt-[0-9a-f]{64}$/);
    assert.deepEqual(command, {
      type: "run.interrupt",
      threadId: "running",
      runId: "r1",
      holdQueue: true,
    });
    assert.deepEqual(await stop("slow"), { status: "stopping" });
    commands = await dispatched();
    assert.notEqual(commands[1].commandId, commandId);

    // Stale or missing run ids never dispatch.
    const replaced = await stop("replaced");
    assert.equal(replaced.status, "rejected");
    assert.match(replaced.error, /different run is active/);
    await assert.rejects(stop("slow", ""), /Select a running thread/);

    // Read-only subagents are rejected before any command.
    await assert.rejects(stop("subagent"), /subagent is read-only/);

    // A run that already finished is reported, not interrupted.
    assert.deepEqual(await stop("finished"), { status: "ended" });
    assert.equal((await dispatched()).length, 2);

    // T3 rejects an interrupt for a run that completed in flight.
    assert.deepEqual(await stop("racing"), { status: "ended" });
    // A dropped connection reconciles against the projection.
    assert.deepEqual(await stop("dropped"), { status: "stopped" });
    commands = await dispatched();
    assert.deepEqual(
      commands.map((c) => c.threadId),
      ["running", "slow", "racing", "dropped"],
    );
    assert.ok(commands.every((c) => c.type === "run.interrupt" && c.holdQueue === true));
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
