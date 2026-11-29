// Mock T3 0.1.13 host for read-watermark tests. Shell updates written to control.jsonl
// in T3_EDGE_DATA_DIR are streamed as thread.updated events; thread.visit is echoed the
// way T3 projects thread.visit-recorded into the shell.
import { appendFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";

const dir = process.env.T3_EDGE_DATA_DIR;
const run = (id, extra) => ({
  id, title: id, projectId: "project", status: "idle", activeRunId: null,
  latestRunId: "run-" + id, updatedAt: "2026-11-28T12:00:00.000Z",
  latestRunCompletedAt: "2026-11-28T12:00:00.000Z",
  lastVisitedAt: "2026-11-28T11:00:00.000Z",
  lineage: { relationshipToParent: null, parentThreadId: null }, ...extra,
});
const threads = new Map([
  run("done"),
  run("legacy", { lastVisitedAt: undefined }),
].map((t) => [t.id, t]));
const shell = () => ({
  threads: [...threads.values()], projects: [{ id: "project", title: "Project" }], snapshotSequence: 1,
});
function record(value) {
  appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify(value) + "\n");
}
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  if (!threads.has(id)) throw Error("Unhandled test URL");
  return Response.json({ snapshotSequence: 1, projection: { thread: { id }, messages: [], runs: [] } });
};
let sequence = 1;
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  shellRequest = null;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
    let consumed = 0;
    this.poll = setInterval(() => {
      const file = path.join(dir, "control.jsonl");
      if (!existsSync(file)) return;
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      for (const line of lines.slice(consumed)) {
        const patch = JSON.parse(line);
        const next = { ...threads.get(patch.id), ...patch };
        threads.set(next.id, next);
        this.pushShell(next);
      }
      consumed = lines.length;
    }, 20);
  }
  reply(data) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })));
  }
  pushShell(thread) {
    if (!this.shellRequest) return;
    this.reply({ _tag: "Chunk", requestId: this.shellRequest, values: [
      { kind: "thread.updated", location: "active", sequence: ++sequence, thread },
    ] });
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    if (packet.tag === "orchestration.subscribeShell") {
      this.shellRequest = packet.id;
      return;
    }
    if (packet.tag === "server.getConfig" || packet.tag === "orchestration.subscribeThread") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const cmd = packet.payload;
    this.reply({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: { sequence: ++sequence } } });
    if (cmd.type !== "thread.visit") return;
    const thread = threads.get(cmd.threadId);
    if (!thread.lastVisitedAt || Date.parse(cmd.visitedAt) > Date.parse(thread.lastVisitedAt)) {
      const next = { ...thread, lastVisitedAt: cmd.visitedAt };
      threads.set(next.id, next);
      setTimeout(() => this.pushShell(next), 5);
    }
  }
  close() {
    clearInterval(this.poll);
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
