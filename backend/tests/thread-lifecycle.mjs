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

test("Thread lifecycle operations dispatch T3 commands, reconcile and enforce read-only bounds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-lifecycle-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-thread-lifecycle.mjs", import.meta.url));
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

    // Rows include pinned, pinnedAt, and pinOrderKey.
    let byId = await rows();
    assert.equal(byId.get("pinned").pinned, true);
    assert.ok(byId.get("pinned").pinnedAt);
    assert.equal(byId.get("pinned").pinOrderKey, "00001");
    assert.equal(byId.get("alpha").pinned, false);
    assert.equal(byId.get("alpha").pinnedAt, null);
    assert.equal(byId.get("alpha").pinOrderKey, null);
    assert.equal(byId.get("alpha").unread, false);

    // Pin and unpin (concurrent calls dedupe; pinning a settled thread promotes it).
    const [pin1, pin2] = await Promise.all([
      invoke("thread.pin", { environmentId: "test", threadId: "alpha", pinned: true }),
      invoke("thread.pin", { environmentId: "test", threadId: "alpha", pinned: true }),
    ]);
    assert.deepEqual(pin1, { status: "pinned" });
    assert.deepEqual(pin2, { status: "pinned" });
    assert.equal((await rows()).get("alpha").pinned, true);
    assert.ok((await rows()).get("alpha").pinnedAt);
    assert.equal((await dispatched()).filter((c) => c.type === "thread.pin").length, 1);

    // Pinning an already-pinned thread is a no-op.
    assert.deepEqual(
      await invoke("thread.pin", { environmentId: "test", threadId: "alpha", pinned: true }),
      { status: "pinned" },
    );
    assert.equal((await dispatched()).filter((c) => c.type === "thread.pin").length, 1);

    // Pinning a settled thread promotes it to active.
    assert.deepEqual(
      await invoke("thread.pin", { environmentId: "test", threadId: "settled", pinned: true }),
      { status: "pinned" },
    );
    byId = await rows();
    assert.equal(byId.get("settled").pinned, true);
    assert.equal(byId.get("settled").settled, false);

    // Unpin clears pinned/pinnedAt/pinOrderKey.
    assert.deepEqual(
      await invoke("thread.pin", { environmentId: "test", threadId: "alpha", pinned: false }),
      { status: "unpinned" },
    );
    byId = await rows();
    assert.equal(byId.get("alpha").pinned, false);
    assert.equal(byId.get("alpha").pinnedAt, null);
    assert.equal(byId.get("alpha").pinOrderKey, null);

    // Rename & regenerate title.
    await assert.rejects(
      invoke("thread.rename", { environmentId: "test", threadId: "alpha", title: "   " }),
      /Enter a thread title/,
    );
    assert.deepEqual(
      await invoke("thread.rename", { environmentId: "test", threadId: "alpha", title: "  Renamed   Alpha  " }),
      { status: "renamed", title: "Renamed   Alpha" },
    );
    assert.equal((await rows()).get("alpha").title, "Renamed   Alpha");

    const regen = await invoke("thread.rename", {
      environmentId: "test",
      threadId: "alpha",
      regenerate: true,
    });
    assert.equal(regen.status, "regenerating");
    const metaCmds = (await dispatched()).filter((c) => c.type === "thread.metadata.update");
    assert.equal(metaCmds.at(-2).title, "Renamed   Alpha");
    assert.equal(metaCmds.at(-1).regenerateTitle, true);

    // Mark unread updates lastVisitedAt so unread becomes true immediately, and does not trigger visit.
    await invoke("visit", { environmentId: "test", threadId: "alpha", opened: true });
    const visitsBefore = (await dispatched()).filter((c) => c.type === "thread.visit").length;
    assert.deepEqual(
      await invoke("thread.markUnread", { environmentId: "test", threadId: "alpha" }),
      { status: "unread" },
    );
    assert.equal((await rows()).get("alpha").unread, true);
    // Calling non-opened visit for the same watermark must not re-mark it read.
    await invoke("visit", { environmentId: "test", threadId: "alpha" });
    assert.equal((await dispatched()).filter((c) => c.type === "thread.visit").length, visitsBefore);

    // Mark unread on a thread without a completed run returns T3's rejection cleanly.
    const noRun = await invoke("thread.markUnread", { environmentId: "test", threadId: "no-run" });
    assert.equal(noRun.status, "rejected");
    assert.match(noRun.error, /no completed run/);

    // Fork creates a deterministic targetThreadId, reconciles into e.shell/e.rows, and dedupes retries.
    const fork1 = await invoke("thread.fork", {
      environmentId: "test",
      threadId: "alpha",
      clientId: "fork-attempt-1",
    });
    assert.equal(fork1.status, "forked");
    assert.match(fork1.threadId, /^edge-fork-[0-9a-f]{64}$/);
    assert.equal(fork1.thread.id, fork1.threadId);
    assert.equal(fork1.thread.title, "Renamed   Alpha");
    assert.ok((await rows()).has(fork1.threadId), "forked thread appears in active snapshot rows");

    // Retrying with the same clientId returns the same forked thread without a second fork command.
    const forkRetry = await invoke("thread.fork", {
      environmentId: "test",
      threadId: "alpha",
      clientId: "fork-attempt-1",
    });
    assert.equal(forkRetry.threadId, fork1.threadId);
    const forkCmds = (await dispatched()).filter((c) => c.type === "thread.fork");
    assert.equal(forkCmds.length, 1);
    assert.equal(forkCmds[0].createdBy, "user");
    assert.equal(forkCmds[0].creationSource, "web");
    assert.equal(forkCmds[0].sourceThreadId, "alpha");
    assert.equal(forkCmds[0].targetThreadId, fork1.threadId);
    assert.deepEqual(forkCmds[0].sourcePoint, { type: "latest_stable" });

    // Dropped connection reconciles cleanly for pin & fork.
    assert.deepEqual(
      await invoke("thread.pin", { environmentId: "test", threadId: "dropped", pinned: true }),
      { status: "pinned" },
    );
    assert.equal((await rows()).get("dropped").pinned, true);
    const droppedFork = await invoke("thread.fork", {
      environmentId: "test",
      threadId: "dropped",
      clientId: "dropped-fork-1",
    });
    assert.equal(droppedFork.status, "forked");
    assert.ok((await rows()).has(droppedFork.threadId));

    // Archive removes from active rows; threads.archived lists archived top-level threads newest first.
    assert.deepEqual(
      await invoke("thread.archive", { environmentId: "test", threadId: "alpha" }),
      { status: "archived" },
    );
    assert.equal((await rows()).has("alpha"), false);

    const archived = await invoke("threads.archived", {});
    assert.deepEqual(archived.errors, []);
    assert.equal(archived.truncated, false);
    assert.deepEqual(
      archived.threads.map((t) => t.id),
      ["alpha", "arch-newer", "arch-older"],
      "archived top-level threads sort newest archivedAt first and exclude subagents",
    );
    assert.equal(
      archived.threads.find((t) => t.id === "arch-newer").project,
      "Legacy App",
      "project names from archived snapshot projects are resolved",
    );

    // Unarchive restores the thread into active rows via projection reconciliation.
    const restored = await invoke("thread.unarchive", {
      environmentId: "test",
      threadId: "arch-newer",
    });
    assert.equal(restored.status, "unarchived");
    assert.equal(restored.threadId, "arch-newer");
    assert.equal(restored.thread.id, "arch-newer");
    assert.ok((await rows()).has("arch-newer"));

    // Read-only subagents are rejected before any command is dispatched.
    const countBefore = (await dispatched()).length;
    await assert.rejects(
      invoke("thread.pin", { environmentId: "test", threadId: "subagent", pinned: true }),
      /subagent is read-only/,
    );
    await assert.rejects(
      invoke("thread.rename", { environmentId: "test", threadId: "subagent", title: "Nope" }),
      /subagent is read-only/,
    );
    await assert.rejects(
      invoke("thread.markUnread", { environmentId: "test", threadId: "subagent" }),
      /subagent is read-only/,
    );
    await assert.rejects(
      invoke("thread.fork", { environmentId: "test", threadId: "subagent" }),
      /subagent is read-only/,
    );
    await assert.rejects(
      invoke("thread.archive", { environmentId: "test", threadId: "subagent" }),
      /subagent is read-only/,
    );
    await assert.rejects(
      invoke("thread.unarchive", { environmentId: "test", threadId: "arch-sub" }),
      /subagent is read-only/,
    );
    assert.equal((await dispatched()).length, countBefore);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
