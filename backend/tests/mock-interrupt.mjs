// T3 fixture for run.interrupt: each thread models one Stop outcome.
import { appendFileSync } from "node:fs";
import path from "node:path";

const run = (id, status) => ({ id, status });
const threads = {
  // Interrupt lands and the run ends as interrupted.
  running: { runs: [run("r1", "running"), run("q1", "queued")] },
  // T3 accepts the interrupt while the provider winds down.
  slow: { runs: [run("r1", "running")] },
  // A newer run replaced the one the panel showed.
  replaced: { runs: [run("r1", "completed"), run("r2", "running")] },
  // The shell still lists the run, but it has completed.
  finished: { runs: [run("r1", "completed")] },
  // The run completes while the interrupt is in flight; T3 rejects it.
  racing: { runs: [run("r1", "running")] },
  // The socket drops before T3 answers; the run is interrupted by then.
  dropped: { runs: [run("r1", "running")] },
  subagent: {
    runs: [run("r1", "running")],
    lineage: { relationshipToParent: "subagent", parentThreadId: "running" },
  },
};
const shell = {
  threads: Object.entries(threads).map(([id, t]) => ({
    id,
    title: id,
    projectId: "project",
    status: "running",
    activeRunId: "r1",
    ...(t.lineage ? { lineage: t.lineage } : {}),
  })),
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
};
function record(value) {
  appendFileSync(
    path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"),
    JSON.stringify(value) + "\n",
  );
}
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket")
    return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = pathname.slice("/api/orchestration/threads/".length);
  if (!threads[id]) throw Error("Unhandled test URL");
  return Response.json({
    snapshotSequence: 1,
    projection: { thread: { id }, messages: [], turnItems: [], runs: threads[id].runs },
  });
};
const setStatus = (id, status) => {
  threads[id].runs.find((r) => r.id === "r1").status = status;
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(packet, exit) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit }),
        }),
      ),
    );
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const { threadId } = packet.payload;
    if (threadId === "racing") {
      setStatus(threadId, "completed");
      return this.reply(packet, {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: { _tag: "OrchestrationDispatchCommandError" } }],
      });
    }
    if (threadId === "dropped") {
      setStatus(threadId, "interrupted");
      return queueMicrotask(() => this.close());
    }
    if (threadId !== "slow") setStatus(threadId, "interrupted");
    this.reply(packet, { _tag: "Success", value: { sequence: 2 } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
