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

test("queued replies list, cancel and edit by run id with already-started and read-only outcomes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-queue-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const child = spawn(process.execPath, [
    "--import", fileURLToPath(new URL("./mock-queue.mjs", import.meta.url)),
    fileURLToPath(new URL("../backend.mjs", import.meta.url)),
  ], { env: { ...process.env, T3_EDGE_DATA_DIR: dir }, stdio: ["pipe", "pipe", "inherit"] });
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
  const busy = { environmentId: "test", threadId: "busy" };
  const commands = async () => (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n")
    .map((l) => JSON.parse(l)).filter((r) => r.method === "orchestration.dispatchCommand").map((r) => r.payload);
  try {
    await invoke("snapshot", { waitForConnections: true });
    const before = await invoke("thread", busy);
    // Server queue order, every sender, no automatic completion delivery.
    assert.deepEqual(before.queued.map((q) => [q.runId, q.messageId, q.text, q.from, q.editable, q.position, q.total]), [
      ["from-web", "m-from-web", "Queued in the browser", "user", true, 1, 4],
      ["from-panel", "edge-message-abc", "Queued on the panel", "panel", true, 2, 4],
      ["guest", "m-guest", "Guest words", "guest", false, 3, 4],
      ["racing", "m-racing", "About to start", "user", true, 4, 4],
    ]);
    const shown = new Map(before.messages.map((m) => [m.id, m]));
    assert.equal(shown.get("m-from-web").queued, true);
    assert.equal(shown.get("m-current").queued, undefined);
    assert.equal([...shown.values()].some((m) => m.text === "Removed earlier"), false,
      "a cancelled, never-started reply leaves the conversation");
    // Retrying the draft that queued a since-removed reply never reports it as sent.
    const retry = await invoke("send", { ...busy, clientId: "withdrawn-draft", text: "Removed earlier", mode: "queue" });
    assert.equal(retry.status, "withdrawn");
    assert.equal(shown.has("m-promoted"), true, "a reply promoted to steer stays visible");

    // Edit keeps the run and message ids; repeated saves are idempotent.
    const editArgs = { ...busy, runId: "from-web", editId: "e1", baseText: "Queued in the browser", text: "Edited on the EDGE" };
    const [saved, again] = await Promise.all([invoke("queued.edit", editArgs), invoke("queued.edit", editArgs)]);
    assert.deepEqual([saved.status, again.status], ["saved", "saved"]);
    assert.equal((await invoke("queued.edit", editArgs)).status, "saved");
    assert.equal((await commands()).filter((c) => c.type === "message.dispatch").length, 0);
    let edits = (await commands()).filter((c) => c.type === "queued-run.edit");
    assert.equal(edits.length, 1);
    assert.match(edits[0].commandId, /^edge-queue-edit-[0-9a-f]{64}$/);
    assert.deepEqual({ ...edits[0], commandId: undefined },
      { type: "queued-run.edit", commandId: undefined, threadId: "busy", runId: "from-web", text: "Edited on the EDGE" });
    const afterEdit = await invoke("thread", busy);
    assert.equal(afterEdit.queued[0].text, "Edited on the EDGE");
    assert.equal(afterEdit.messages.find((m) => m.id === "m-from-web").text, "Edited on the EDGE");

    // Stale base text, guest messages and empty text never dispatch.
    assert.equal((await invoke("queued.edit", { ...editArgs, editId: "e2", baseText: "Old", text: "Other" })).status, "changed");
    await assert.rejects(invoke("queued.edit", { ...busy, runId: "guest", editId: "e3", text: "Rewrite" }), /Full workspace/);
    await assert.rejects(invoke("queued.edit", { ...editArgs, editId: "e4", text: "  " }), /can't be empty/);
    await assert.rejects(invoke("queued.edit", { ...busy, runId: "from-web", text: "x" }), /edit identifier/);
    assert.equal((await commands()).filter((c) => c.type === "queued-run.edit").length, 1);

    // A run that starts between the read and the command reports started.
    const raced = await invoke("queued.edit", { ...busy, runId: "racing", editId: "e5", text: "Too late" });
    assert.equal(raced.status, "started");
    assert.match(raced.error, /already started/);
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "racing" })).status, "started");
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "current" })).status, "started");
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "nope" })).status, "missing");
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "wake" })).status, "missing", "automatic deliveries are not offered");

    // Cancel is deterministic and idempotent; the reply leaves the queue and the conversation.
    const [cancelled, repeat] = await Promise.all([
      invoke("queued.cancel", { ...busy, runId: "from-panel", messageId: "edge-message-abc" }),
      invoke("queued.cancel", { ...busy, runId: "from-panel", messageId: "edge-message-abc" }),
    ]);
    assert.deepEqual([cancelled.status, repeat.status], ["cancelled", "cancelled"]);
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "from-panel" })).status, "cancelled");
    const cancels = (await commands()).filter((c) => c.type === "queued-run.cancel");
    assert.equal(cancels.length, 1);
    assert.match(cancels[0].commandId, /^edge-queue-cancel-[0-9a-f]{64}$/);
    assert.equal(cancels[0].runId, "from-panel");
    const afterCancel = await invoke("thread", busy);
    assert.deepEqual(afterCancel.queued.map((q) => q.runId), ["from-web", "guest"]);
    assert.equal(afterCancel.messages.some((m) => m.id === "edge-message-abc"), false);
    assert.equal(afterCancel.queued[1].total, 2);
    // A guest's message can still be removed.
    assert.equal((await invoke("queued.cancel", { ...busy, runId: "guest" })).status, "cancelled");

    // Read-only subagents never dispatch.
    const sub = { environmentId: "test", threadId: "sub", runId: "child-q" };
    await assert.rejects(invoke("queued.cancel", sub), /read-only/);
    await assert.rejects(invoke("queued.edit", { ...sub, editId: "e6", text: "x" }), /read-only/);
    assert.equal((await commands()).filter((c) => c.threadId === "sub").length, 0);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
