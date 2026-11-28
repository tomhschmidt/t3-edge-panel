import { appendFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const ids = ["slow", "fast", "pr-watch"];
const saved = new Map();
const shell = {
  threads: ids.map((id) => ({
    id,
    title: id,
    projectId: "project",
    status: id === "pr-watch" ? "idle" : "running",
    activeRunId: id === "pr-watch" ? null : "current",
    pullRequests: id === "pr-watch" ? [{ watch: true }] : [],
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
  if (pathname === "/.well-known/t3/environment") {
    await delay(100);
    return Response.json({
      environmentId: "test",
      orchestrationProtocolVersion: 2,
    });
  }
  if (pathname === "/api/auth/websocket-ticket")
    return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = pathname.slice("/api/orchestration/threads/".length);
  if (!ids.includes(id)) throw Error("Unhandled test URL");
  if (id === "slow") await delay(200);
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: { id },
      turnItems: [
        {id:"cmd-output", threadId:id, type:"command_execution", input:"npm test",
          status:"completed", updatedAt:"2026-11-28T15:00:00Z", outputOmitted:true},
        {id:"structured", threadId:id, type:"dynamic_tool", toolName:"inspect",
          status:"completed", output:{preview:"Only a preview"}, outputOmitted:true},
      ],
      messages: saved.has(id) ? [saved.get(id).message] : [],
      runs: [
        ...(id === "pr-watch" ? [] : [{ id: "current", status: "running" }]),
        ...(saved.has(id) ? [saved.get(id).run] : []),
      ],
      attempts: [{ runId: "current", providerThreadId: "provider-thread" }],
      providerThreads: [
        { id: "provider-thread", providerSessionId: "provider-session" },
      ],
      providerSessions: [
        {
          id: "provider-session",
          capabilities: { turns: { supportsActiveSteering: true } },
        },
      ],
    },
  });
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag === "orchestration.getTurnItem") {
      const {threadId, itemId} = packet.payload;
      const item = itemId === "missing" ? null : {
        threadId:itemId === "wrong-scope" ? "other" : threadId, id:itemId,
        type:itemId === "structured" ? "dynamic_tool" : "command_execution",
        output:itemId === "structured" ? {lines:[0, false]} : "stdout line 1\nfull line 2  \n",
      };
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
        data:JSON.stringify({_tag:"Exit", requestId:packet.id, exit:{_tag:"Success", value:{item}}}),
      })));
      return;
    }
    if (packet.tag === "orchestration.dispatchCommand") {
      const cmd = packet.payload;
      saved.set(cmd.threadId, {
        message: { id: cmd.messageId, text: cmd.text },
        run: {
          id: "result",
          userMessageId: cmd.messageId,
          status:
            cmd.dispatchMode.type === "queue_after_active"
              ? "queued"
              : "completed",
        },
      });
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              _tag: "Exit",
              requestId: packet.id,
              exit: { _tag: "Success", value: { sequence: 2 } },
            }),
          }),
        ),
      );
    }
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
