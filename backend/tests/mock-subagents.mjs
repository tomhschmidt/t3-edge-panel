// Mock T3 0.1.13 host for subagent tests. The shell starts from shell.json in T3_EDGE_DATA_DIR;
// each line appended to control.jsonl merges into (or creates) a thread and is streamed as a
// thread.updated event, the way T3 streams shell rows.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const dir = process.env.T3_EDGE_DATA_DIR;
const threads = new Map(
  JSON.parse(readFileSync(path.join(dir, "shell.json"), "utf8")).map((t) => [t.id, t]),
);
const shell = () => ({
  threads: [...threads.values()], projects: [{ id: "project", title: "Project" }], snapshotSequence: 1,
});
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  throw Error("Unhandled test URL " + pathname);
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
        if (this.shellRequest)
          this.reply({ _tag: "Chunk", requestId: this.shellRequest, values: [
            { kind: "thread.updated", location: "active", sequence: ++sequence, thread: next },
          ] });
      }
      consumed = lines.length;
    }, 20);
  }
  reply(data) {
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })));
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag === "Request" && packet.tag === "orchestration.subscribeShell") this.shellRequest = packet.id;
  }
  close() {
    clearInterval(this.poll);
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
