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

test("Run failures reach the rows, and limit recovery dispatches T3's metadata update once and reconciles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-limit-recovery-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-limit-recovery.mjs", import.meta.url));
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
  const dispatched = async () => {
    let text = "";
    try {
      text = await readFile(join(dir, "calls.jsonl"), "utf8");
    } catch {}
    return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  };
  const rows = async () => new Map((await invoke("snapshot")).threads.map((t) => [t.id, t]));
  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // Field derivation: the shell's error fields, reset and recovery reach the rows.
    let byId = await rows();
    const limited = byId.get("limited").failure;
    const reset = limited.resetAt;
    assert.deepEqual(limited, {
      failed: true, limited: true, chatGpt: null,
      error: "You've hit your 5-hour limit · resets 7pm", errorClass: "usage_limit",
      runId: "r1", resetAt: reset, stoppedAt: limited.stoppedAt, recovery: null,
      requestPending: false, unseen: true,
    });
    assert.ok(Date.parse(reset) > Date.now() && Date.parse(limited.stoppedAt) < Date.now());
    assert.deepEqual(byId.get("scheduled").failure.recovery, { runId: "r1", resetAt: reset, autoResume: true, snooze: true });
    assert.equal(byId.get("scheduled").snoozedUntil, reset);
    assert.equal(byId.get("pending").failure.requestPending, true);
    const failed = byId.get("failed").failure;
    assert.equal(failed.limited, false);
    assert.equal(failed.errorClass, "provider_error");
    assert.equal(failed.error, '{"error":{"message":"Upstream provider returned 502"}}');
    assert.equal(failed.unseen, true, "a failure after the last visit is unseen");
    assert.equal(byId.get("seen").failure.unseen, false, "an opened failure settles back to ready");
    assert.equal(byId.get("chatgpt").failure.chatGpt, "usage");
    assert.equal(byId.get("chatgpt").failure.limited, false);
    assert.equal(byId.get("idle").failure, null);
    assert.equal(byId.get("limited").unread, false, "a failed run is never Done");

    // While the card shows, the run's usage-limit failure leaves the timeline; other errors stay.
    const conversation = await invoke("thread", { environmentId: "test", threadId: "limited" });
    assert.deepEqual(conversation.messages.map((m) => m.id), ["m1"]);
    const failedConversation = await invoke("thread", { environmentId: "test", threadId: "failed" });
    assert.deepEqual(failedConversation.messages.map((m) => [m.id, m.status ?? null]), [["m1", null], ["e1", "failed"]]);

    const set = (threadId, change, target = { runId: "r1", resetAt: byId.get(threadId).failure.resetAt }) =>
      invoke("limitRecovery.set", { environmentId: "test", threadId, ...target, ...change });

    // Resume at reset: concurrent taps share one dispatch.
    const [first, repeat] = await Promise.all([set("limited", { autoResume: true }), set("limited", { autoResume: true })]);
    assert.deepEqual(first, { status: "updated" });
    assert.deepEqual(repeat, { status: "updated" });
    let commands = await dispatched();
    assert.equal(commands.length, 1);
    const { commandId: resumeId, ...resume } = commands[0];
    assert.match(resumeId, /^edge-limit-recovery-[0-9a-f]{64}$/);
    assert.deepEqual(resume, {
      type: "thread.metadata.update", threadId: "limited",
      limitRecovery: { runId: "r1", resetAt: reset, autoResume: true },
    });
    // The row shows the new recovery before the shell stream echoes it.
    assert.deepEqual((await rows()).get("limited").failure.recovery, { runId: "r1", resetAt: reset, autoResume: true, snooze: false });
    // Asking again changes nothing.
    assert.deepEqual(await set("limited", { autoResume: true }), { status: "updated" });
    assert.equal((await dispatched()).length, 1);

    // Cancel auto-resume, then resume again: each change is its own command.
    assert.deepEqual(await set("limited", { autoResume: false }), { status: "updated" });
    assert.deepEqual(await set("limited", { autoResume: true }), { status: "updated" });
    commands = await dispatched();
    assert.deepEqual(commands.slice(1).map((c) => c.limitRecovery), [
      { runId: "r1", resetAt: reset, autoResume: false },
      { runId: "r1", resetAt: reset, autoResume: true },
    ]);
    assert.equal(new Set(commands.map((c) => c.commandId)).size, 3);

    // Snooze until reset parks the thread until the reset; Wake now ends that snooze only.
    assert.deepEqual(await set("limited", { snooze: true }), { status: "updated" });
    byId = await rows();
    assert.equal(byId.get("limited").snoozedUntil, reset);
    assert.deepEqual(byId.get("limited").failure.recovery, { runId: "r1", resetAt: reset, autoResume: true, snooze: true });
    assert.deepEqual(await set("limited", { snooze: false }), { status: "updated" });
    byId = await rows();
    assert.equal(byId.get("limited").snoozedUntil, null);
    assert.equal(byId.get("limited").failure.recovery.autoResume, true, "waking keeps auto-resume");
    commands = await dispatched();
    assert.deepEqual(commands.slice(3).map((c) => c.limitRecovery), [
      { runId: "r1", resetAt: reset, snooze: true },
      { runId: "r1", resetAt: reset, snooze: false },
    ]);
    // Waking the scheduled thread's recovery snooze.
    assert.deepEqual(await set("scheduled", { snooze: false }), { status: "updated" });
    assert.equal((await rows()).get("scheduled").snoozedUntil, null);
    // Resume now, after the reset passed.
    assert.deepEqual(await set("passed", { autoResume: true }), { status: "updated" });
    commands = await dispatched();
    assert.equal(commands.length, 7);
    assert.deepEqual(commands.at(-1).limitRecovery, { runId: "r1", resetAt: byId.get("passed").failure.resetAt, autoResume: true });

    // Refusals, before any command.
    const refused = async (threadId, change, error, target) =>
      assert.deepEqual(await set(threadId, change, target), { status: "rejected", error });
    await refused("passed", { snooze: true }, "The reset time has passed. Retry the thread manually.");
    await refused("settled", { autoResume: true }, "The thread is settled. Un-settle it to resume at the reset.");
    await refused("moved", { autoResume: true }, "The provider limit changed before recovery could be configured.");
    await refused("resumed", { autoResume: true }, "This thread is no longer stopped on a usage limit.");
    await refused("failed", { autoResume: true }, "This thread is no longer stopped on a usage limit.", { runId: "r1", resetAt: reset });
    await refused("limited", { autoResume: true }, "The provider limit changed before recovery could be configured.", { runId: "r0", resetAt: reset });
    await refused("pending", { autoResume: true }, "Answer the pending request before changing limit recovery.");
    await assert.rejects(set("subagent", { autoResume: true }), /subagent is read-only/);
    await assert.rejects(set("limited", {}), /Choose a limit recovery change/);
    await assert.rejects(set("limited", { autoResume: "yes" }), /Choose a limit recovery change/);
    await assert.rejects(set("limited", { autoResume: true }, { runId: "r1", resetAt: "soon" }), /stopped on a usage limit/);
    assert.equal((await dispatched()).length, 7);

    // T3's own refusal comes back with its reason.
    assert.deepEqual(await set("declined", { autoResume: true }), {
      status: "rejected", error: "The provider limit changed before recovery could be configured.",
    });
    // A dropped connection reconciles against the projection.
    assert.deepEqual(await set("dropped", { autoResume: true }), { status: "updated" });
    commands = await dispatched();
    assert.deepEqual(commands.slice(7).map((c) => c.threadId), ["declined", "dropped"]);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
