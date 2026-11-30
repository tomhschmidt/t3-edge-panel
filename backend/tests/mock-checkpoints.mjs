// A T3 orchestration v2 stand-in for checkpoint.rollback and queued-run.reorder.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (m) => "2026-11-29T18:" + String(m).padStart(2, "0") + ":00Z";

const scope = (id, threadId, extra = {}) => ({
  id,
  threadId,
  runId: null,
  nodeId: "node-" + id,
  parentScopeId: null,
  providerThreadId: "pt-" + threadId,
  kind: "root_run",
  ordinalWithinParent: 0,
  advancesAppRunCount: true,
  cwd: "/Users/secret/private-workspace/" + threadId,
  createdAt: at(0),
  ...extra,
});

const checkpoint = (id, threadId, scopeId, runId, appRunOrdinal, files, extra = {}) => ({
  id,
  threadId,
  scopeId,
  runId,
  nodeId: "node-" + id,
  parentCheckpointId: null,
  ordinalWithinScope: appRunOrdinal ?? 0,
  appRunOrdinal,
  ref: "refs/t3/checkpoints/" + id,
  status: "ready",
  files,
  capturedAt: at(10 + (appRunOrdinal ?? 0)),
  ...extra,
});

const run = (id, threadId, ordinal, status, extra = {}) => ({
  id,
  threadId,
  ordinal,
  status,
  userMessageId: "m-" + id,
  requestedAt: at(ordinal),
  startedAt: status === "queued" || status === "cancelled" ? null : at(ordinal),
  completedAt: status === "completed" ? at(ordinal + 1) : null,
  ...extra,
});

const msg = (id, threadId, runId, text, extra = {}) => ({
  id: "m-" + id,
  threadId,
  runId,
  role: "user",
  text,
  attachments: [],
  streaming: false,
  createdAt: at(1),
  updatedAt: at(1),
  createdBy: "user",
  creationSource: "web",
  ...extra,
});

const threads = {
  // Idle thread with 3 ready checkpoints, a tracked repo scope, a stale checkpoint, and a turn-0 baseline.
  ready: {
    thread: { id: "ready", title: "Ready checkpoints", activeProviderThreadId: "pt-ready", rollbackRequestId: null, rollbackFailure: null },
    checkpointScopes: [
      scope("scope-ready", "ready"),
      scope("scope-repo", "ready", {
        kind: "manual",
        label: "docs-repo",
        repositoryPath: "/Users/secret/private-workspace/docs-repo",
      }),
    ],
    checkpoints: [
      checkpoint("cp-0", "ready", "scope-ready", null, null, []),
      checkpoint("cp-1", "ready", "scope-ready", "r1", 1, [{ path: "src/app.js", additions: 12, deletions: 3 }]),
      checkpoint("cp-2", "ready", "scope-ready", "r2", 2, [{ path: "src/app.js", additions: 4, deletions: 1 }]),
      checkpoint("cp-2-repo", "ready", "scope-repo", "r2", 2, [{ path: "README.md", additions: 6, deletions: 0 }]),
      checkpoint("cp-3", "ready", "scope-ready", "r3", 3, []),
      checkpoint("cp-stale", "ready", "scope-ready", "r4", 4, [{ path: "old.js", additions: 1, deletions: 0 }], { status: "stale" }),
      checkpoint("cp-error", "ready", "scope-ready", "r5", 5, [{ path: "err.js", additions: 2, deletions: 0 }], { status: "error" }),
    ],
    runs: [
      run("r1", "ready", 1, "completed"),
      run("r2", "ready", 2, "completed"),
      run("r3", "ready", 3, "completed"),
    ],
    messages: [
      msg("r1", "ready", "r1", "Add initial checkpoint support"),
      msg("r2", "ready", "r2", "Wire UI modal and touch controls"),
      msg("r3", "ready", "r3", "Summarize rollback options"),
    ],
  },
  // Thread that drops connection after applying rollback (reconciliation test).
  dropRb: {
    thread: { id: "dropRb", title: "Drop rollback", activeProviderThreadId: "pt-dropRb", rollbackRequestId: null, rollbackFailure: null },
    checkpointScopes: [scope("scope-drop", "dropRb")],
    checkpoints: [
      checkpoint("cp-d1", "dropRb", "scope-drop", "rd1", 1, [{ path: "a.js", additions: 5, deletions: 2 }]),
      checkpoint("cp-d2", "dropRb", "scope-drop", "rd2", 2, [{ path: "b.js", additions: 3, deletions: 1 }]),
    ],
    runs: [run("rd1", "dropRb", 1, "completed"), run("rd2", "dropRb", 2, "completed")],
    messages: [msg("rd1", "dropRb", "rd1", "First turn"), msg("rd2", "dropRb", "rd2", "Second turn")],
  },
  // Thread where rollback fails in the server or records rollbackFailure.
  failRb: {
    thread: { id: "failRb", title: "Fail rollback", activeProviderThreadId: "pt-failRb", rollbackRequestId: null, rollbackFailure: null },
    checkpointScopes: [scope("scope-fail", "failRb")],
    checkpoints: [
      checkpoint("cp-f1", "failRb", "scope-fail", "rf1", 1, [{ path: "a.js", additions: 1, deletions: 0 }]),
      checkpoint("cp-f2", "failRb", "scope-fail", "rf2", 2, [{ path: "b.js", additions: 2, deletions: 0 }]),
    ],
    runs: [run("rf1", "failRb", 1, "completed"), run("rf2", "failRb", 2, "completed")],
    messages: [msg("rf1", "failRb", "rf1", "Will reject"), msg("rf2", "failRb", "rf2", "Will record failure")],
  },
  // Thread where ack is lost without applying rollback -> unknown.
  lostRb: {
    thread: { id: "lostRb", title: "Lost rollback", activeProviderThreadId: "pt-lostRb", rollbackRequestId: null, rollbackFailure: null },
    checkpointScopes: [scope("scope-lost", "lostRb")],
    checkpoints: [
      checkpoint("cp-l1", "lostRb", "scope-lost", "rl1", 1, [{ path: "a.js", additions: 1, deletions: 0 }]),
    ],
    runs: [run("rl1", "lostRb", 1, "completed")],
    messages: [msg("rl1", "lostRb", "rl1", "Lost ack turn")],
  },
  // Running thread: checkpoints exist, but canRollback is false and rollback is rejected.
  busy: {
    thread: { id: "busy", title: "Busy thread", activeProviderThreadId: "pt-busy" },
    checkpointScopes: [scope("scope-busy", "busy")],
    checkpoints: [
      checkpoint("cp-b1", "busy", "scope-busy", "rb1", 1, [{ path: "x.js", additions: 10, deletions: 2 }]),
    ],
    runs: [
      run("rb1", "busy", 1, "completed"),
      run("live", "busy", 2, "running"),
      run("q1", "busy", 3, "queued", { queuePosition: 1 }),
      run("q2", "busy", 4, "queued", { queuePosition: 2 }),
      run("q3", "busy", 5, "queued", { queuePosition: 3 }),
      run("q-race", "busy", 6, "queued", { queuePosition: 4 }),
      run("q-drop", "busy", 7, "queued", { queuePosition: 5 }),
      run("q-auto", "busy", 8, "queued", { queuePosition: 6 }),
    ],
    messages: [
      msg("rb1", "busy", "rb1", "Earlier turn"),
      msg("live", "busy", "live", "Active turn"),
      msg("q1", "busy", "q1", "First queued reply"),
      msg("q2", "busy", "q2", "Second queued reply"),
      msg("q3", "busy", "q3", "Third queued reply"),
      msg("q-race", "busy", "q-race", "Racing queued reply"),
      msg("q-drop", "busy", "q-drop", "Drop-ack queued reply"),
      msg("q-auto", "busy", "q-auto", "Subagent finished", { notification: { kind: "task" } }),
    ],
  },
  // Read-only subagent: neither rollback nor reorder may dispatch.
  sub: {
    thread: { id: "sub", title: "Subagent", activeProviderThreadId: "pt-sub" },
    checkpointScopes: [scope("scope-sub", "sub")],
    checkpoints: [
      checkpoint("cp-s1", "sub", "scope-sub", "rs1", 1, [{ path: "s.js", additions: 1, deletions: 0 }]),
    ],
    runs: [
      run("rs1", "sub", 1, "completed"),
      run("sq1", "sub", 2, "queued", { queuePosition: 1 }),
      run("sq2", "sub", 3, "queued", { queuePosition: 2 }),
    ],
    messages: [
      msg("rs1", "sub", "rs1", "Subagent turn"),
      msg("sq1", "sub", "sq1", "Sub queued 1"),
      msg("sq2", "sub", "sq2", "Sub queued 2"),
    ],
  },
};

const shell = {
  threads: [
    { id: "ready", title: "Ready checkpoints", projectId: "project", status: "idle" },
    { id: "dropRb", title: "Drop rollback", projectId: "project", status: "idle" },
    { id: "failRb", title: "Fail rollback", projectId: "project", status: "idle" },
    { id: "lostRb", title: "Lost rollback", projectId: "project", status: "idle" },
    { id: "busy", title: "Busy thread", projectId: "project", status: "running", activeRunId: "live" },
    {
      id: "sub",
      title: "Subagent",
      projectId: "project",
      status: "idle",
      lineage: { relationshipToParent: "subagent", parentThreadId: "busy" },
    },
  ],
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
};

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = pathname.slice("/api/orchestration/threads/".length);
  const t = threads[id];
  if (!t) throw Error("Unhandled test URL: " + pathname);
  const { thread, ...rest } = structuredClone(t);
  return Response.json({ snapshotSequence: 1, projection: { thread, ...rest } });
};

globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(id, exit) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ _tag: "Exit", requestId: id, exit }),
        }),
      ),
    );
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const cmd = packet.payload;
    const t = threads[cmd.threadId];
    const fail = (cause) =>
      this.reply(packet.id, {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: { _tag: "OrchestratorDispatchError", ...(cause ? { cause } : {}) } }],
      });
    const ok = () => this.reply(packet.id, { _tag: "Success", value: { sequence: 2 } });

    if (cmd.type === "checkpoint.rollback") {
      if (cmd.threadId === "failRb" && cmd.checkpointId === "cp-f1") {
        return fail("Shared workspace cannot restore files.");
      }
      if (cmd.threadId === "failRb" && cmd.checkpointId === "cp-f2") {
        t.thread.rollbackRequestId = cmd.commandId;
        t.thread.rollbackFailure = { requestId: cmd.commandId, message: "Git restore failed due to dirty index." };
        return ok();
      }
      if (cmd.threadId === "lostRb") {
        return queueMicrotask(() => this.close());
      }
      const target = t.checkpoints.find((c) => c.id === cmd.checkpointId);
      if (!target || target.scopeId !== cmd.scopeId || target.status !== "ready") {
        return fail("Checkpoint unavailable.");
      }
      const targetTurn = target.appRunOrdinal ?? 0;
      t.thread.rollbackRequestId = cmd.commandId;
      t.thread.rollbackFailure = null;
      for (const r of t.runs) {
        if ((r.ordinal ?? 0) > targetTurn) r.status = "rolled_back";
      }
      for (const c of t.checkpoints) {
        if (c.appRunOrdinal !== null && c.appRunOrdinal > targetTurn) c.status = "stale";
      }
      if (cmd.threadId === "dropRb") {
        return queueMicrotask(() => this.close());
      }
      return ok();
    }

    if (cmd.type === "queued-run.reorder") {
      const moving = t.runs.find((r) => r.id === cmd.runId);
      if (moving?.id === "q-race") {
        Object.assign(moving, { status: "running", startedAt: at(45), queuePosition: null });
        return fail("Run q-race is not queued.");
      }
      if (!moving || moving.status !== "queued") {
        return fail(`Run ${cmd.runId} is not queued.`);
      }
      const automaticIds = new Set(
        t.messages.filter((m) => m.delegatedCompletion !== undefined || m.notification !== undefined).map((m) => m.id),
      );
      const queued = t.runs
        .filter((r) => r.status === "queued")
        .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
      const autoRuns = queued.filter((r) => automaticIds.has(r.userMessageId));
      const userRuns = queued.filter((r) => !automaticIds.has(r.userMessageId));
      const without = userRuns.filter((r) => r.id !== cmd.runId);
      const idx = cmd.beforeRunId === null ? without.length : without.findIndex((r) => r.id === cmd.beforeRunId);
      if (idx === -1) return fail(`Queue target ${cmd.beforeRunId} is not queued.`);
      const next = [...autoRuns, ...without.slice(0, idx), moving, ...without.slice(idx)];
      next.forEach((r, i) => {
        r.queuePosition = i + 1;
      });
      if (cmd.runId === "q-drop") {
        return queueMicrotask(() => this.close());
      }
      return ok();
    }

    return fail("Unhandled command " + cmd.type);
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
