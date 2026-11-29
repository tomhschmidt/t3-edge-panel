// A T3 0.1.13 host that streams orchestration.subscribeCommandOutput frames, for
// backend/tests/command-output.mjs. Requests and interrupts are appended to calls.jsonl.
import { appendFileSync } from "node:fs";
import path from "node:path";

const streaming = process.env.MOCK_COMMAND_OUTPUT !== "off";
const item = (id, extra = {}) => ({
  id, threadId: "busy", type: "command_execution", input: "npm test", status: "running",
  outputOmitted: true, startedAt: "2026-11-28T10:00:00.000Z", ...extra,
});
const threads = {
  busy: {
    turnItems: [
      item("cmd"),
      item("slow"),
      item("drop"),
      { id: "edit", threadId: "busy", type: "file_change", fileName: "a.js", additions: 12, deletions: 3,
        status: "completed", startedAt: "2026-11-28T10:01:00.000Z" },
    ],
  },
  other: { turnItems: [] },
};
// Frames per command, as CommandOutputHub sends them: a replace, appends, then the final replace.
const scripts = {
  cmd: [
    { kind: "replace", text: "\u001b[32mstart\u001b[0m\n", truncated: false, running: true },
    { kind: "append", text: "50%\r", truncated: false, running: true },
    { kind: "append", text: "100%\n", truncated: false, running: true },
    { kind: "replace", text: "start\n100%\ndone\n", truncated: false, running: false },
  ],
  // Keeps running until the panel stops it.
  slow: [{ kind: "replace", text: "waiting\n", truncated: false, running: true }],
};
const shell = {
  threads: Object.keys(threads).map((id) => ({ id, title: id, projectId: "project", status: "running", activeRunId: "run" })),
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
    projection: { thread: { id }, messages: [], runtimeRequests: [], runs: [], ...t },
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
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag === "Interrupt") return record({ interrupt: packet.requestId });
    if (packet._tag !== "Request") return;
    if (packet.tag === "server.getConfig")
      return setTimeout(() => this.deliver({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: {
        environment: { capabilities: streaming ? { commandOutputStreaming: true } : {} }, providers: [],
      } } }), 0);
    if (packet.tag !== "orchestration.subscribeCommandOutput") return;
    record({ method: packet.tag, id: packet.id, payload: packet.payload });
    const { itemId } = packet.payload;
    if (itemId === "drop") return setTimeout(() => this.close(), 20);
    const frames = scripts[itemId];
    if (!frames) {
      return setTimeout(() => this.deliver({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Failure",
        cause: [{ _tag: "Fail", error: { _tag: "OrchestrationV2CommandOutputError", message: "No such command." } }] } }), 0);
    }
    frames.forEach((frame, index) => setTimeout(() => {
      this.deliver({ _tag: "Chunk", requestId: packet.id, values: [frame] });
      // takeUntil(!running) completes the stream after the final frame.
      if (!frame.running) this.deliver({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: undefined } });
    }, 20 * (index + 1)));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
