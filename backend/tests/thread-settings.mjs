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

test("Live thread settings load catalog, validate choices, dispatch only changed commands and reconcile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-thread-settings-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-thread-settings.mjs", import.meta.url));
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
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin, name: "fixture", value: "fixture" }),
      });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const dispatched = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  const rows = async () => new Map((await invoke("snapshot")).threads.map((t) => [t.id, t]));

  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // 1. threadRow exposes normalized modelOptions, runtimeMode, and interactionMode.
    const byId = await rows();
    assert.equal(byId.get("main").runtimeMode, "auto-accept-edits");
    assert.equal(byId.get("main").interactionMode, "default");
    assert.deepEqual(byId.get("main").modelOptions, [{ id: "reasoningEffort", value: "medium" }]);
    assert.equal(byId.get("objopts").interactionMode, "plan");
    assert.equal(byId.get("objopts").runtimeMode, "full-access");
    assert.deepEqual(byId.get("objopts").modelOptions, [
      { id: "fast", value: true },
      { id: "reasoningEffort", value: "high" },
    ]);

    // 2. Catalog loading filters hidden models, disabled providers, and checkout runtime mode limits.
    const optsMain = await invoke("threadSettings.options", { environmentId: "test", threadId: "main" });
    assert.deepEqual(
      optsMain.providers.map((p) => p.id),
      ["codex-1", "claude-1"],
    );
    assert.deepEqual(
      optsMain.providers[0].models.map((m) => m.id),
      ["gpt-5.4", "gpt-5.4-mini"],
    );
    assert.equal(optsMain.providers[0].plan, true);
    assert.equal(optsMain.providers[1].plan, false);
    assert.deepEqual(optsMain.providers[0].runtimeModes, [
      "approval-required",
      "auto-accept-edits",
      "auto",
      "full-access",
    ]);
    assert.deepEqual(optsMain.current, {
      instanceId: "codex-1",
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "medium" }],
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
    });

    const optsLimited = await invoke("threadSettings.options", {
      environmentId: "test",
      threadId: "limited",
    });
    assert.deepEqual(optsLimited.providers[0].runtimeModes, [
      "approval-required",
      "auto-accept-edits",
      "auto",
    ]);

    // 3. Invalid inputs and catalog violations are rejected without dispatching commands.
    for (const bad of [
      {},
      { instanceId: "disabled-1", model: "nope" },
      { instanceId: "codex-1", model: "hidden-model" },
      { instanceId: "codex-1", model: "gpt-5.4", options: [{ id: "reasoningEffort", value: "ultra" }] },
      { instanceId: "codex-1", model: "gpt-5.4", options: [{ id: "fast", value: "yes" }] },
      { instanceId: "codex-1", model: "gpt-5.4", options: [{ id: "fast", value: true }, { id: "fast", value: false }] },
      { instanceId: "claude-1", model: "claude-sonnet-4.6", interactionMode: "plan" },
      { runtimeMode: "bogus" },
      { interactionMode: "bogus" },
    ]) {
      const res = await invoke("threadSettings.update", { environmentId: "test", threadId: "main", ...bad });
      assert.equal(res.status, "rejected", JSON.stringify(bad));
    }
    const limitedReject = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "limited",
      runtimeMode: "full-access",
    });
    assert.equal(limitedReject.status, "rejected");
    assert.equal((await dispatched()).length, 0);

    // 4. Read-only subagent is rejected before dispatching any command.
    await assert.rejects(
      invoke("threadSettings.update", {
        environmentId: "test",
        threadId: "subagent",
        interactionMode: "plan",
      }),
      /subagent is read-only/,
    );
    assert.equal((await dispatched()).length, 0);

    // 5. Partial update: changing only interactionMode dispatches only thread.interaction-mode.set.
    const [planRes, planDup] = await Promise.all([
      invoke("threadSettings.update", { environmentId: "test", threadId: "main", interactionMode: "plan" }),
      invoke("threadSettings.update", { environmentId: "test", threadId: "main", interactionMode: "plan" }),
    ]);
    assert.equal(planRes.status, "updated");
    assert.equal(planRes.thread.interactionMode, "plan");
    assert.deepEqual(planDup, planRes);
    let cmds = await dispatched();
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].type, "thread.interaction-mode.set");
    assert.equal(cmds[0].interactionMode, "plan");
    assert.match(cmds[0].commandId, /^edge-interaction-[0-9a-f]{64}$/);
    assert.equal((await rows()).get("main").interactionMode, "plan");

    // 6. No-op update dispatches nothing.
    const noop = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "main",
      interactionMode: "plan",
      runtimeMode: "auto-accept-edits",
    });
    assert.equal(noop.status, "updated");
    assert.equal((await dispatched()).length, 1);

    // 7. Partial update: changing only model options dispatches only thread.model-selection.set.
    const optRes = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "main",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fast", value: true },
      ],
    });
    assert.equal(optRes.status, "updated");
    assert.deepEqual(optRes.thread.modelOptions, [
      { id: "fast", value: true },
      { id: "reasoningEffort", value: "high" },
    ]);
    cmds = await dispatched();
    assert.equal(cmds.length, 2);
    assert.equal(cmds[1].type, "thread.model-selection.set");
    assert.deepEqual(cmds[1].modelSelection, {
      instanceId: "codex-1",
      model: "gpt-5.4",
      options: [
        { id: "fast", value: true },
        { id: "reasoningEffort", value: "high" },
      ],
    });

    // 8. Multi-field switch across providers dispatches all three changed commands and updates row immediately.
    const multi = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "main",
      instanceId: "claude-1",
      model: "claude-sonnet-4.6",
      options: [],
      interactionMode: "default",
      runtimeMode: "full-access",
    });
    assert.equal(multi.status, "updated");
    assert.equal(multi.thread.provider, "claude-1");
    assert.equal(multi.thread.providerLabel, "Claude Code");
    assert.equal(multi.thread.modelId, "claude-sonnet-4.6");
    assert.equal(multi.thread.modelLabel, "Claude Sonnet 4.6");
    assert.deepEqual(multi.thread.modelOptions, []);
    assert.equal(multi.thread.interactionMode, "default");
    assert.equal(multi.thread.runtimeMode, "full-access");
    cmds = await dispatched();
    assert.deepEqual(
      cmds.slice(2).map((c) => c.type),
      ["thread.model-selection.set", "thread.interaction-mode.set", "thread.runtime-mode.set"],
    );
    assert.deepEqual(cmds[2].modelSelection, {
      instanceId: "claude-1",
      model: "claude-sonnet-4.6",
    });

    // 9. Server rejection surfaces T3's reason cleanly (without thread id).
    const rejected = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "rejects",
      runtimeMode: "approval-required",
    });
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.error, "This thread cannot switch permission mode during an active hook.");

    // 10. Dropped ack after server applied command reconciles via fresh projection as updated.
    const appliedAfterDrop = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "droppedApplied",
      runtimeMode: "full-access",
    });
    assert.equal(appliedAfterDrop.status, "updated");
    assert.equal(appliedAfterDrop.thread.runtimeMode, "full-access");
    assert.equal((await rows()).get("droppedApplied").runtimeMode, "full-access");

    // 11. Dropped connection before server applied returns unknown; retry reuses the same commandId.
    const lost = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "droppedLost",
      runtimeMode: "approval-required",
    });
    assert.equal(lost.status, "unknown");
    const retried = await invoke("threadSettings.update", {
      environmentId: "test",
      threadId: "droppedLost",
      runtimeMode: "approval-required",
    });
    assert.equal(retried.status, "updated");
    assert.equal(retried.thread.runtimeMode, "approval-required");
    cmds = await dispatched();
    const lostCmds = cmds.filter((c) => c.threadId === "droppedLost");
    assert.equal(lostCmds.length, 2);
    assert.equal(lostCmds[0].commandId, lostCmds[1].commandId);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
