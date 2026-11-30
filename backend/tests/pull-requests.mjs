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
import { prLimits, safeWebUrl, threadGitSummary } from "../pull-requests.mjs";

test("threadGitSummary strips worktreePath, validates URLs, handles fallbacks and issues", () => {
  assert.equal(safeWebUrl("https://github.com/acme/app/pull/1"), "https://github.com/acme/app/pull/1");
  assert.equal(safeWebUrl("http://localhost:8080/pr/1"), "http://localhost:8080/pr/1");
  assert.equal(safeWebUrl("javascript:alert(1)"), null);
  assert.equal(safeWebUrl("file:///etc/passwd"), null);
  assert.equal(safeWebUrl("https://user:pass@github.com/acme/app/pull/1"), null);

  const summary = threadGitSummary({
    branch: "  feat/git-parity  ",
    worktreePath: "/Users/alice/private/worktrees/feat-git-parity",
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 42,
        url: "https://github.com/acme/app/pull/42",
        source: "created",
        snapshot: {
          state: "open",
          title: "PR title",
          headBranch: "feat/git-parity",
          baseBranch: "main",
          isDraft: false,
          checksState: "passing",
          reviewDecision: "approved",
          mergeability: "mergeable",
          rebaseRequired: true,
          additions: 120,
          deletions: 15,
          changedFiles: 4,
        },
        watch: { startedAt: "2026-11-29T00:00:00.000Z" },
        stack: {
          kind: "native",
          id: "st-1",
          number: 7,
          url: "https://github.com/acme/app/pull/42",
          base: "main",
          layers: [
            { number: 41, headBranch: "feat/base", state: "merged" },
            { number: 42, headBranch: "feat/git-parity", state: "open" },
          ],
        },
      },
      {
        host: "github.com",
        repository: "acme/app",
        number: 43,
        url: "javascript:alert(1)",
        source: "manual",
        snapshot: { state: "open", title: "Bad URL PR", headBranch: "b", baseBranch: "main", isDraft: true },
        watch: { startedAt: "2026-11-29T00:00:00.000Z", until: "merged" },
      },
      {
        host: "github.com",
        repository: "acme/app",
        number: 44,
        url: "https://github.com/acme/app/pull/44",
        source: "stack-dismissed",
        snapshot: { state: "open", title: "Dismissed", headBranch: "c", baseBranch: "main", isDraft: false },
      },
    ],
    issues: [
      {
        tracker: "linear",
        displayKey: "ENG-12",
        title: "Add PR drawer",
        url: "https://linear.app/acme/issue/ENG-12",
      },
      {
        tracker: "github",
        displayKey: "#99",
        title: "Unsafe url issue",
        url: "data:text/html,hi",
      },
    ],
  });

  assert.equal(summary.branch, "feat/git-parity");
  assert.equal(summary.isWorktree, true);
  assert.equal("worktreePath" in summary, false);
  assert.equal(JSON.stringify(summary).includes("/Users/alice"), false);
  assert.equal(summary.pullRequests.length, 2, "stack-dismissed entry is excluded");
  assert.equal(summary.pullRequests[0].number, 42);
  assert.equal(summary.pullRequests[0].watching, true);
  assert.equal(summary.pullRequests[0].watchUntil, "checks");
  assert.equal(summary.pullRequests[0].rebaseRequired, true);
  assert.equal(summary.pullRequests[0].stack.layers.length, 2);
  assert.equal(summary.pullRequests[1].url, null, "unsafe PR URL is stripped");
  assert.equal(summary.pullRequests[1].isDraft, true);
  assert.equal(summary.pullRequests[1].watchUntil, "merged");
  assert.deepEqual(summary.issues, [
    { displayKey: "ENG-12", title: "Add PR drawer", url: "https://linear.app/acme/issue/ENG-12", tracker: "linear" },
    { displayKey: "#99", title: "Unsafe url issue", url: null, tracker: "github" },
  ]);

  // Fallback to linkedPullRequest / branchPullRequest when pullRequests is absent.
  const fallback = threadGitSummary({
    branch: null,
    worktreePath: null,
    linkedPullRequest: {
      projectId: "p",
      repository: "acme/app",
      number: 10,
      url: "https://github.com/acme/app/pull/10",
    },
    branchPullRequest: {
      projectId: "p",
      repository: "acme/app",
      number: 11,
      url: "https://github.com/acme/app/pull/11",
    },
  });
  assert.equal(fallback.isWorktree, false);
  assert.deepEqual(fallback.pullRequests.map((p) => [p.host, p.repository, p.number]), [
    ["github.com", "acme/app", 10],
    ["github.com", "acme/app", 11],
  ]);

  // Only stack-dismissed in pullRequests does not resurrect branchPullRequest.
  const dismissedOnly = threadGitSummary({
    pullRequests: [{ host: "github.com", repository: "acme/app", number: 11, url: "https://github.com/acme/app/pull/11", source: "stack-dismissed" }],
    branchPullRequest: { projectId: "p", repository: "acme/app", number: 11, url: "https://github.com/acme/app/pull/11" },
  });
  assert.deepEqual(dismissedOnly.pullRequests, []);
});

test("pr.checks and pr.watch fetch live checks, handle fallbacks, dispatch watch commands and reconcile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-pr-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-pull-requests.mjs", import.meta.url));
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

  const rpcLog = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const rows = async () => new Map((await invoke("snapshot")).threads.map((t) => [t.id, t]));

  try {
    const cold = await invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // Snapshot rows expose display-safe branch/worktree/PR/issue fields and never leak worktreePath.
    const byId = await rows();
    const mainRow = byId.get("main");
    assert.equal(mainRow.branch, "feat/pr-drawer");
    assert.equal(mainRow.isWorktree, true);
    assert.equal("worktreePath" in mainRow, false);
    assert.equal(JSON.stringify(mainRow).includes("/Users/secret"), false);
    assert.equal(mainRow.pullRequests.length, 1);
    assert.equal(mainRow.pullRequests[0].number, 42);
    assert.equal(mainRow.pullRequests[0].watching, false);
    assert.equal(mainRow.issues.length, 1);
    assert.equal(mainRow.issues[0].displayKey, "ENG-401");

    // pr.checks returns normalized, display-safe checks and strips unsafe check URLs.
    const liveChecks = await invoke("pr.checks", {
      environmentId: "test",
      threadId: "main",
      host: "github.com",
      repository: "acme/panel",
      number: 42,
    });
    assert.equal(liveChecks.supported, true);
    assert.equal(liveChecks.checksState, "failing");
    assert.equal(liveChecks.workflowApprovalsRequired, 1);
    assert.equal(liveChecks.checks.length, 4);
    assert.equal(liveChecks.checks[0].url, "https://github.com/acme/panel/runs/1");
    assert.equal(liveChecks.checks[1].url, null, "javascript: check URL is stripped");
    assert.equal(liveChecks.checks[3].placeholder, true);

    // pr.checks bounds responses to prLimits.checks.
    const bounded = await invoke("pr.checks", {
      environmentId: "test",
      threadId: "many",
      host: "github.com",
      repository: "acme/panel",
      number: 99,
    });
    assert.equal(bounded.checks.length, prLimits.checks);
    assert.equal(bounded.totalChecks, 130);
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.checksState, "passing");

    // pr.checks degrades gracefully on older servers lacking pullRequests.checks.
    const unsupported = await invoke("pr.checks", {
      environmentId: "test",
      threadId: "older",
      host: "github.com",
      repository: "acme/panel",
      number: 77,
    });
    assert.equal(unsupported.supported, false);
    assert.equal(unsupported.checksState, "failing");
    assert.deepEqual(unsupported.checks, []);

    // pr.checks enriches legacy linkedPullRequest via pullRequests.detail.
    const legacy = await invoke("pr.checks", {
      environmentId: "test",
      threadId: "legacy",
      repository: "acme/panel",
      number: 55,
    });
    assert.equal(legacy.supported, true);
    assert.equal(legacy.summary.title, "Legacy PR enriched via detail");
    assert.equal(legacy.summary.additions, 44);
    assert.equal(legacy.summary.reviewDecision, "review-required");

    // Unlinked PR is rejected.
    await assert.rejects(
      invoke("pr.checks", {
        environmentId: "test",
        threadId: "main",
        host: "github.com",
        repository: "acme/panel",
        number: 999,
      }),
      /not linked/,
    );

    // pr.watch dispatches once for concurrent taps, sets checksPending and link, and updates row immediately.
    const [w1, w2] = await Promise.all([
      invoke("pr.watch", {
        environmentId: "test",
        threadId: "main",
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        watching: true,
        until: "checks",
      }),
      invoke("pr.watch", {
        environmentId: "test",
        threadId: "main",
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        watching: true,
        until: "checks",
      }),
    ]);
    assert.deepEqual(w1, { status: "updated", watching: true, watchUntil: "checks" });
    assert.deepEqual(w2, { status: "updated", watching: true, watchUntil: "checks" });

    let watchCmds = (await rpcLog())
      .filter((r) => r.method === "orchestration.dispatchCommand")
      .map((r) => r.payload);
    assert.equal(watchCmds.length, 1);
    assert.match(watchCmds[0].commandId, /^edge-pr-watch-[0-9a-f]{64}$/);
    assert.equal(watchCmds[0].type, "thread.pull-request.watch");
    assert.equal(watchCmds[0].watching, true);
    assert.equal(watchCmds[0].until, "checks");
    assert.equal(watchCmds[0].checksPending, true);
    assert.deepEqual(watchCmds[0].link, { url: "https://github.com/acme/panel/pull/42", source: "manual" });

    // Row reflects watch immediately (and thread moves to waiting).
    const afterWatch = (await rows()).get("main");
    assert.equal(afterWatch.pullRequests[0].watching, true);
    assert.equal(afterWatch.pullRequests[0].watchUntil, "checks");
    assert.equal(afterWatch.state, "waiting");

    // Repeating same watch state is a no-op.
    assert.deepEqual(
      await invoke("pr.watch", {
        environmentId: "test",
        threadId: "main",
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        watching: true,
        until: "checks",
      }),
      { status: "updated", watching: true, watchUntil: "checks" },
    );
    assert.equal(
      (await rpcLog()).filter((r) => r.method === "orchestration.dispatchCommand").length,
      1,
    );

    // Unwatching dispatches with watching: false and updates row back to idle.
    const unwatched = await invoke("pr.watch", {
      environmentId: "test",
      threadId: "main",
      host: "github.com",
      repository: "acme/panel",
      number: 42,
      watching: false,
    });
    assert.deepEqual(unwatched, { status: "updated", watching: false, watchUntil: null });
    const afterUnwatch = (await rows()).get("main");
    assert.equal(afterUnwatch.pullRequests[0].watching, false);
    assert.equal(afterUnwatch.state, "idle");

    // Dropped connection reconciles against fresh projection.
    const reconciled = await invoke("pr.watch", {
      environmentId: "test",
      threadId: "dropped",
      host: "github.com",
      repository: "acme/panel",
      number: 61,
      watching: true,
      until: "merged",
    });
    assert.deepEqual(reconciled, { status: "updated", watching: true, watchUntil: "merged" });
    assert.equal((await rows()).get("dropped").pullRequests[0].watchUntil, "merged");

    // Server refusal surfaces clean reason without thread id.
    const refused = await invoke("pr.watch", {
      environmentId: "test",
      threadId: "refused",
      host: "github.com",
      repository: "acme/panel",
      number: 62,
      watching: true,
    });
    assert.deepEqual(refused, {
      status: "rejected",
      error: "Failed to watch pull request. This thread cannot watch a closed pull request.",
    });

    // Read-only subagent is rejected before dispatching any command.
    const countBeforeSub = (await rpcLog()).filter((r) => r.method === "orchestration.dispatchCommand").length;
    await assert.rejects(
      invoke("pr.watch", {
        environmentId: "test",
        threadId: "subagent",
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        watching: true,
      }),
      /subagent is read-only/,
    );
    assert.equal(
      (await rpcLog()).filter((r) => r.method === "orchestration.dispatchCommand").length,
      countBeforeSub,
    );
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
