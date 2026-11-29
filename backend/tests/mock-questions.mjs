// A T3 0.1.13 host with pending agent questions, for backend/tests/questions.mjs.
import { appendFileSync } from "node:fs";
import path from "node:path";

const question = (overrides = {}) => ({
  id: "scope",
  header: "Scope",
  question: "Which packages should I update?",
  multiSelect: true,
  options: [
    { label: "Web", description: "apps/web" },
    { label: "Server", description: "apps/server", value: "server-pkg" },
  ],
  ...overrides,
});
const threads = {
  ask: {
    mode: "live",
    questions: [
      question(),
      {
        id: "plan",
        header: "Plan",
        question: "How should I proceed?",
        options: [{ label: "Fast", description: "Skip the slow checks" }],
      },
    ],
  },
  flaky: { mode: "live", questions: [question({ multiSelect: false, allowCustomAnswer: false })] },
  lost: { mode: "live", questions: [question({ multiSelect: false })] },
  later: { mode: "message", questions: [question({ id: "note", header: "Note", options: [], required: false })] },
  child: { mode: "live", questions: [question()], subagent: true },
};
const requests = new Map(
  Object.entries(threads).map(([id, t]) => [
    id,
    {
      id: "request-" + id,
      kind: "user_input",
      status: "pending",
      responseCapability:
        t.mode === "message" ? { type: "message" } : { type: "live", providerSessionId: "session" },
    },
  ]),
);
globalThis.questionFixture = { threads, requests };
function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
const shell = {
  threads: Object.entries(threads).map(([id, t]) => ({
    id,
    title: id,
    projectId: "project",
    status: "waiting",
    pendingRuntimeRequest: true,
    ...(t.subagent ? { lineage: { relationshipToParent: "subagent", parentThreadId: "ask" } } : {}),
  })),
  projects: [{ id: "project", title: "Project" }],
  snapshotSequence: 1,
};
globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell);
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  const t = threads[id];
  if (!t) throw Error("Unhandled test URL");
  const request = requests.get(id);
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: { id },
      messages: [],
      runs: [],
      turnItems: [
        {
          id: "item-" + id,
          threadId: id,
          type: "user_input_request",
          requestId: request.id,
          questions: t.questions,
          ...(t.mode === "message" ? { responseMode: "message" } : {}),
        },
      ],
      runtimeRequests: [request],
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
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const cmd = packet.payload;
    const request = requests.get(cmd.threadId);
    if (request?.status === "pending" && request.id === cmd.requestId && cmd.threadId !== "lost") {
      request.status = "resolved";
      if (cmd.type === "thread.user-input.dismiss") request.decision = "cancel";
      else request.answers = cmd.answers;
    }
    // The flaky host applies the answer, then drops the socket before acknowledging it.
    // The lost host drops it without applying the answer.
    if (cmd.threadId === "flaky" || cmd.threadId === "lost") return queueMicrotask(() => this.close());
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: { sequence: 2 } } }),
        }),
      ),
    );
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
