// A T3 0.1.13 host that answers orchestration.getFullThreadDiff and orchestration.getTurnDiff, for
// backend/tests/changes.mjs. Diff requests are appended to calls.jsonl.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minute) => `2026-11-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const checkpoint = (id, runId, appRunOrdinal, files, extra = {}) => ({
  id, threadId: "work", scopeId: "root", runId, nodeId: "node", parentCheckpointId: null,
  ordinalWithinScope: appRunOrdinal ?? 0, appRunOrdinal, ref: "refs/t3/" + id, status: "ready", files,
  capturedAt: at(appRunOrdinal ?? 0), ...extra,
});
const file = (p, additions, deletions) => ({ path: p, kind: "modified", additions, deletions });
const threads = {
  work: {
    runs: [
      { id: "r1", status: "completed" }, { id: "r2", status: "completed" },
      { id: "r3", status: "completed" }, { id: "r4", status: "interrupted" },
    ],
    checkpointScopes: [{ id: "root", kind: "root_run", parentScopeId: null, cwd: "/repo" }],
    checkpoints: [
      checkpoint("c0", null, null, []),
      checkpoint("c1", "r1", 1, [file("src/app.js", 3, 1)]),
      checkpoint("c2", "r2", 2, []),
      checkpoint("c3", "r3", 3, [file("src/app.js", 2, 2), file("README.md", 4, 0)]),
      checkpoint("c4", "r4", 4, [file("notes.txt", 1, 0)]),
    ],
  },
  quiet: {
    runs: [{ id: "q1", status: "completed" }],
    checkpointScopes: [{ id: "root", kind: "root_run", parentScopeId: null, cwd: "/repo" }],
    checkpoints: [checkpoint("q0", null, null, []), checkpoint("q1", "q1", 1, [])],
  },
  kid: { runs: [], checkpoints: [] },
};
const diffs = {
  "work:0:3": {
    diff: [
      "diff --git a/README.md b/README.md",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/README.md",
      "@@ -0,0 +1,4 @@",
      "+# Relay", "+", "+Notes.", "+More.",
      "diff --git a/src/app.js b/src/app.js",
      "index 2222222..3333333 100644",
      "--- a/src/app.js",
      "+++ b/src/app.js",
      "@@ -1,3 +1,5 @@ function main() {",
      " const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", "+const d = 5;", " return a;",
      "",
    ].join("\n"),
    repositories: [{ name: "lib", repositoryPath: "/repo/lib", relativePath: "lib", diff: [
      "diff --git a/index.js b/index.js",
      "index 4444444..5555555 100644",
      "--- a/index.js",
      "+++ b/index.js",
      "@@ -1 +1 @@",
      "-export {};", "+export const x = 1;",
      "",
    ].join("\n") }],
  },
  "work:2:3": {
    diff: [
      "diff --git a/src/app.js b/src/app.js",
      "--- a/src/app.js",
      "+++ b/src/app.js",
      "@@ -1,2 +1,2 @@",
      "-const b = 2;", "+const b = 3;", " return a;",
      "",
    ].join("\n"),
  },
  "kid:0:1": { diff: "" },
};
const shell = {
  threads: [
    { id: "work", title: "Work", projectId: "project", status: "idle" },
    { id: "quiet", title: "Quiet", projectId: "project", status: "idle" },
    { id: "kid", title: "Subagent", projectId: "project", status: "idle",
      lineage: { parentThreadId: "work", relationshipToParent: "subagent" } },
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
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  const t = threads[id];
  if (!t) throw Error("Unhandled test URL");
  return Response.json({
    snapshotSequence: 1,
    projection: { thread: { id }, messages: [], runtimeRequests: [], turnItems: [], ...t },
  });
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  deliver(packet) {
    if (this.readyState !== 1) return;
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(packet) }));
  }
  exit(id, exit) {
    setTimeout(() => this.deliver({ _tag: "Exit", requestId: id, exit }), 0);
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    if (packet.tag === "server.getConfig") return this.exit(packet.id, { _tag: "Success", value: { providers: [] } });
    if (packet.tag !== "orchestration.getFullThreadDiff" && packet.tag !== "orchestration.getTurnDiff") return;
    record({ method: packet.tag, payload: packet.payload });
    const { threadId, toTurnCount } = packet.payload;
    const from = packet.payload.fromTurnCount ?? 0;
    // The connection drops before T3 answers.
    if (threadId === "work" && toTurnCount === 9) return setTimeout(() => this.close(), 10);
    const answer = diffs[`${threadId}:${from}:${toTurnCount}`];
    if (!answer) {
      const tag = packet.tag === "orchestration.getTurnDiff" ? "OrchestrationGetTurnDiffError" : "OrchestrationGetFullThreadDiffError";
      return this.exit(packet.id, { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: tag, message: "Failed to load turn diff" } }] });
    }
    this.exit(packet.id, { _tag: "Success", value: { threadId, fromTurnCount: from, toTurnCount, ...answer } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
