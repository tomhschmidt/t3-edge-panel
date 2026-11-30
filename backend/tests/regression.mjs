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
import { detail } from "../model.mjs";

test("approval prompt shows context and limits decisions to actionable requests", () => {
  function approval(overrides = {}, capability = "live") {
    return detail({
      projection: {
        turnItems: [
          {
            requestId: "request",
            type: "approval_request",
            requestKind: "command",
            prompt: "Run work?",
            appName: "Tool owner",
            fullAccessOverride: "ask_rule",
            reason: "Install requested package",
            options: [
              {
                decision: "accept",
                label: "Allow once",
                warning: "Starts a process",
              },
              { decision: "acceptAlways", label: "Always" },
            ],
            ...overrides,
          },
        ],
        runtimeRequests: [
          {
            id: "request",
            kind: "command",
            status: "pending",
            responseCapability: { type: capability },
          },
        ],
      },
    }).approvals[0];
  }
  let shown = approval();
  for (const s of [
    "Tool owner",
    "Run work?",
    "approval rule",
    "Install requested package",
    "Starts a process",
  ])
    assert.ok(shown.detail.includes(s), s);
  assert.deepEqual(shown.options, [
    { id: "accept", label: "Allow once", warning: "Starts a process" },
    { id: "acceptAlways", label: "Always" },
  ]);
  for (const args of [
    [{ prompt: "" }],
    [{ prompt: "bad\u202e" }],
    [{ requestKind: "permission" }],
    [{}, "not_resumable"],
    [{}, "message"],
    [{ fullAccessOverride: "unknown" }],
  ])
    assert.deepEqual(approval(...args).options, []);
});

test("cold status waits, latest detail retains the subscription, and a stale steer never dispatches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-backend-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-t3.mjs", import.meta.url));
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
      calls.set(id, (m) =>
        m.error ? reject(new Error(m.error)) : resolve(m.result),
      );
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
  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);
    assert.equal(cold.threads.length, 3);
    assert.equal(
      cold.threads.find((row) => row.id === "pr-watch").state,
      "waiting",
    );
    const selection = (threadId) => ({ environmentId: "test", threadId });
    const [slow, fast] = await Promise.all(
      ["slow", "fast"].map((id) => invoke("thread", selection(id))),
    );
    assert.equal(slow.activeRunId, "current");
    assert.equal(fast.canSteer, true);
    assert.equal(fast.messages.find(m => m.id === "cmd-output").loadDetail, true);
    const raw = itemId => invoke("toolDetail", {...selection("slow"), itemId});
    assert.equal((await raw("cmd-output")).text, "stdout line 1\nfull line 2  \n");
    assert.deepEqual(JSON.parse((await raw("structured")).text), {lines:[0,false]});
    await assert.rejects(raw("missing"), /no longer available/);
    await assert.rejects(raw("wrong-scope"), /no longer available/);
    const steer = (clientId, expectedRunId) =>
      invoke("send", {
        ...selection("fast"),
        text: "Fixture reply",
        clientId,
        mode: "steer",
        expectedRunId,
      });
    assert.equal((await steer("stale", "previous")).status, "rejected");
    assert.equal((await steer("missing")).status, "rejected");
    assert.equal((await steer("valid", "current")).status, "sent");
    const send = (threadId) =>
      invoke("send", {
        ...selection(threadId),
        text: "Fixture reply",
        clientId: "queue",
        mode: "queue",
      });
    assert.equal((await send("pr-watch")).status, "sent");
    assert.equal((await send("fast")).status, "queued");
    const records = (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records
        .filter((row) => row.method.endsWith("subscribeThread"))
        .map((r) => r.payload.threadId),
      ["fast"],
    );
    const itemRequests = records.filter(row => row.method === "orchestration.getTurnItem");
    assert.deepEqual(itemRequests.map(row => row.payload), ["cmd-output", "structured", "missing", "wrong-scope"]
      .map(itemId => ({threadId:"slow", itemId})));
    const commands = records.filter((row) =>
      row.method.endsWith("dispatchCommand"),
    );
    assert.equal(commands.length, 3);
    assert.equal(commands[0].payload.deliveryIntent, undefined);
    assert.equal(commands[1].payload.dispatchMode.type, "start_immediately");
    assert.equal(commands[2].payload.dispatchMode.type, "queue_after_active");
    assert.deepEqual(commands[0].payload.dispatchMode, {
      type: "steer_active",
      targetRunId: "current",
    });
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
