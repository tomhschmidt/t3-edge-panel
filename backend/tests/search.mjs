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

test("Server-side thread search, in-thread find with fallback, and older settled pagination", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-search-test-"));
  const origins = {
    mac: "http://127.0.0.1:4101",
    mini: "http://127.0.0.1:4102",
    legacy: "http://127.0.0.1:4103",
  };
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([
      { id: "mac", origin: origins.mac, name: "MacBook", threads: [] },
      { id: "mini", origin: origins.mini, name: "Build Mini", threads: [] },
      { id: "legacy", origin: origins.legacy, name: "Legacy Box", threads: [] },
    ]),
  );

  const fixture = fileURLToPath(new URL("./mock-search.mjs", import.meta.url));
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
    if (m.event === "credential") {
      const envId = String(m.key || "").replace(/^browser-session:/, "");
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin: origins[envId], name: "fixture", value: "fixture" }),
      });
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });

  const rpcCalls = async (method) =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => !method || row.method === method);

  try {
    const snap = await invoke("snapshot", { waitForConnections: true });
    const envById = new Map(snap.environments.map((e) => [e.id, e]));
    assert.equal(envById.get("mac").online, true);
    assert.equal(envById.get("mini").online, true);
    assert.equal(envById.get("legacy").online, true);

    // 1. olderSettledCount exposed cleanly on environments without leaking raw paths.
    assert.equal(envById.get("mac").olderSettledCount, 4);
    assert.equal(envById.get("mini").olderSettledCount, 0);
    assert.equal(envById.get("legacy").olderSettledCount, 0);
    assert.doesNotMatch(JSON.stringify(snap), /\/Users\/secret|\/srv\/secret|\/opt\/secret/);

    // 2. search.threads validates query bounds.
    await assert.rejects(invoke("search.threads", { query: "a" }), /2 to 200/);
    await assert.rejects(invoke("search.threads", { query: "x".repeat(201) }), /2 to 200/);

    // 3. Multi-host search.threads tolerates legacy server, merges & sorts by score, bounds snippets,
    //    and returns normalized older settled threads (both message hits and title-only matches).
    const multi = await invoke("search.threads", { query: "  webhook  " });
    assert.equal(multi.partial, true, "legacy rejection marks search partial without failing");
    assert.deepEqual(
      multi.matches.map((m) => [m.environmentId, m.threadId, m.source]),
      [
        ["mini", "mini-1", "assistant"],
        ["mac", "old-1", "assistant"],
        ["mac", "old-3", "title"],
        ["mac", "mac-active-1", "user"],
      ],
    );
    const old1Match = multi.matches.find((m) => m.threadId === "old-1");
    assert.ok(old1Match.snippet.length <= 240, "snippet bounded to 240 chars");
    assert.doesNotMatch(old1Match.snippet, /[\x00-\x1f]/, "control chars stripped from snippet");
    assert.equal(old1Match.thread.id, "old-1");
    assert.equal(old1Match.thread.settled, true);
    assert.equal(old1Match.thread.project, "Relay");
    assert.equal(old1Match.messageId, "m-old-1");

    // Verify olderSettledBefore was sent to mac and not mini.
    const searchCalls = await rpcCalls("orchestration.searchThreads");
    const macSearch = searchCalls.find((c) => c.host === "mac");
    assert.equal(macSearch.payload.olderSettledBefore, "2026-11-28T10:00:00.000Z");
    assert.equal(macSearch.payload.environmentLabel, "MacBook");

    // Project scoping filters results cleanly.
    const docsOnly = await invoke("search.threads", {
      query: "webhook",
      environmentId: "mac",
      projectId: "docs",
    });
    assert.equal(docsOnly.partial, false);
    assert.deepEqual(
      docsOnly.matches.map((m) => m.threadId),
      ["old-3"],
    );

    // Opening an older settled search match promotes it into e.shell/e.rows seamlessly.
    const openedOld = await invoke("thread", { environmentId: "mac", threadId: "old-1" });
    assert.equal(openedOld.thread.id, "old-1");
    const afterOpen = await invoke("snapshot");
    assert.ok(
      afterOpen.threads.some((t) => t.environmentId === "mac" && t.id === "old-1"),
      "opened older settled thread is now in active rows",
    );

    // 4. search.thread: server RPC (expanded navigation + multi-hop >17 entries + 0 matches).
    await assert.rejects(
      invoke("search.thread", { environmentId: "mac", threadId: "mac-active-1", query: "   " }),
      /1 to 200/,
    );
    const found = await invoke("search.thread", {
      environmentId: "mac",
      threadId: "mac-active-1",
      query: "webhook",
    });
    assert.equal(found.total, 3);
    assert.deepEqual(found.matches, [
      { entryId: "m1", messageId: "m1", runId: "r1", occurrence: 0, snippet: "" },
      { entryId: "m2", messageId: "m2", runId: "r1", occurrence: 0, snippet: "" },
      { entryId: "m2", messageId: "m2", runId: "r1", occurrence: 1, snippet: "" },
    ]);

    const emptyFound = await invoke("search.thread", {
      environmentId: "mac",
      threadId: "mac-active-1",
      query: "none",
    });
    assert.deepEqual(emptyFound, { total: 0, matches: [] });

    const manyFound = await invoke("search.thread", {
      environmentId: "mac",
      threadId: "mac-active-1",
      query: "many",
    });
    assert.equal(manyFound.total, 22);
    assert.equal(manyFound.matches.length, 22);
    assert.equal(manyFound.matches[0].entryId, "msg-1");
    assert.equal(manyFound.matches[21].entryId, "msg-22");

    // 5. search.thread: graceful fallback to local projection substring matching on legacy host.
    const fallback = await invoke("search.thread", {
      environmentId: "legacy",
      threadId: "legacy-1",
      query: "needle",
    });
    assert.equal(fallback.total, 3, "finds 1 match in leg-1 and 2 case-insensitive matches in leg-2");
    assert.deepEqual(
      fallback.matches.map((m) => [m.entryId, m.messageId, m.runId, m.occurrence]),
      [
        ["leg-1", "leg-1", "lr1", 0],
        ["leg-2", "leg-2", "lr1", 0],
        ["leg-2", "leg-2", "lr1", 1],
      ],
    );
    assert.match(fallback.matches[0].snippet, /fallback needle/i);
    assert.match(fallback.matches[1].snippet, /First needle/i);

    // 6. threads.olderSettled cursor pagination inserts into e.shell/e.rows and updates hasMore/remaining.
    const page1 = await invoke("threads.olderSettled", { environmentId: "mac", limit: 2 });
    // old-1 was already promoted above, so old-2 is the newly loaded one (loaded === 1), 2 remain.
    assert.equal(page1.loaded, 1);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.remaining, 2);

    const snapAfterP1 = await invoke("snapshot");
    assert.equal(snapAfterP1.environments.find((e) => e.id === "mac").olderSettledCount, 2);
    assert.ok(snapAfterP1.threads.some((t) => t.id === "old-2"));
    assert.ok(!snapAfterP1.threads.some((t) => t.id === "old-3"));

    const page2 = await invoke("threads.olderSettled", { environmentId: "mac", limit: 2 });
    assert.equal(page2.loaded, 2);
    assert.equal(page2.hasMore, false);
    assert.equal(page2.remaining, 0);

    const snapAfterP2 = await invoke("snapshot");
    assert.equal(snapAfterP2.environments.find((e) => e.id === "mac").olderSettledCount, 0);
    assert.ok(snapAfterP2.threads.some((t) => t.id === "old-3"));
    assert.ok(snapAfterP2.threads.some((t) => t.id === "old-4"));

    // Verify cursor progression passed strict settledAt first, then { settledAt, threadId }.
    const olderCalls = await rpcCalls("orchestration.getOlderSettledThreads");
    assert.equal(olderCalls.length, 2);
    assert.deepEqual(olderCalls[0].payload.before, { settledAt: "2026-11-28T10:00:00.000Z" });
    assert.deepEqual(olderCalls[1].payload.before, {
      settledAt: "2026-11-28T08:00:00.000Z",
      threadId: "old-2",
    });

    // Exhausted pagination returns 0 without extra RPC.
    const page3 = await invoke("threads.olderSettled", { environmentId: "mac", limit: 2 });
    assert.deepEqual(page3, { loaded: 0, hasMore: false, remaining: 0 });
    assert.equal((await rpcCalls("orchestration.getOlderSettledThreads")).length, 2);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
