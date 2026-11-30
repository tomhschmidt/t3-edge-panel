import { appendFileSync } from "node:fs";
import path from "node:path";

const shell = {
  threads: [
    {
      id: "rich-thread",
      title: "Parity thread",
      projectId: "project",
      status: "running",
      activeRunId: "run-1",
      updatedAt: "2026-11-29T18:00:00.000Z",
      pendingRuntimeRequest: { id: "req-1", kind: "command", createdAt: "2026-11-29T18:00:00.000Z" },
      goal: {
        objective: "Verify context meter and approval feedback parity",
        status: "active",
        tokensUsed: 42000,
        tokenBudget: 150000,
        timeUsedSeconds: 185,
        checks: 3,
        lastCheck: "All unit tests green so far.",
      },
    },
  ],
  projects: [{ id: "project", title: "Panel" }],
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
    return Response.json({
      environmentId: "test",
      orchestrationProtocolVersion: 2,
    });
  }
  if (pathname === "/api/auth/websocket-ticket") {
    return Response.json({ ticket: "fixture" });
  }
  if (pathname === "/api/orchestration/shell") {
    return Response.json(shell);
  }
  if (pathname === "/api/orchestration/threads/rich-thread") {
    return Response.json({
      snapshotSequence: 2,
      projection: {
        thread: {
          id: "rich-thread",
          activeProviderThreadId: "pt-active",
        },
        messages: [],
        runs: [{ id: "run-1", status: "running" }],
        attempts: [{ runId: "run-1", providerThreadId: "pt-active" }],
        providerThreads: [
          {
            id: "pt-active",
            updatedAt: "2026-11-29T18:01:00.000Z",
            contextUsage: {
              usedTokens: 128400,
              maxTokens: 200000,
              inputTokens: 92000,
              cachedInputTokens: 31000,
              outputTokens: 5400,
              reasoningOutputTokens: 1800,
              totalProcessedTokens: 265000,
              toolUses: 14,
            },
            goal: {
              objective: "Verify context meter and approval feedback parity",
              status: "active",
              tokensUsed: 42000,
              tokenBudget: 150000,
              timeUsedSeconds: 185,
              checks: 3,
              lastCheck: "All unit tests green so far.",
            },
          },
        ],
        turnItems: [
          {
            id: "item-req-1",
            type: "approval_request",
            requestId: "req-1",
            requestKind: "command",
            title: "Run deploy script",
            prompt: "npm run deploy:staging",
            options: [
              { decision: "accept", label: "Allow once" },
              {
                decision: "acceptForSession",
                label: "Allow for session",
                warning: "Applies to matching commands in this session",
              },
              {
                decision: "acceptAlways",
                label: "Always allow",
                warning: "Saves a persistent allow rule",
              },
              { decision: "decline", label: "Deny" },
              { decision: "cancel", label: "Cancel" },
            ],
          },
        ],
        runtimeRequests: [
          {
            id: "req-1",
            kind: "command",
            status: "pending",
            responseCapability: { type: "live" },
          },
        ],
      },
    });
  }
  throw new Error("Unhandled test URL: " + pathname);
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
    if (packet.tag === "orchestration.dispatchCommand") {
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              _tag: "Exit",
              requestId: packet.id,
              exit: { _tag: "Success", value: { sequence: 3 } },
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
