// T3 fixture for live thread settings: server.getConfig, server.getProviderRuntimeModeLimits,
// and thread.model-selection.set / thread.interaction-mode.set / thread.runtime-mode.set.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const projects = [
  { id: "proj-a", title: "Alpha", workspaceRoot: "/work/alpha" },
  { id: "proj-b", title: "Beta", workspaceRoot: "/work/beta" },
];
const base = {
  projectId: "proj-a",
  status: "idle",
  latestRunId: "r1",
  providerInstanceId: "codex-1",
  modelSelection: {
    instanceId: "codex-1",
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "medium" }],
  },
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
  updatedAt: at(-20),
};
const threads = {
  // Writable thread with array options.
  main: {},
  // Thread with plain-object modelSelection.options including non-scalar junk to verify normalization.
  objopts: {
    modelSelection: {
      instanceId: "codex-1",
      model: "gpt-5.4",
      options: { reasoningEffort: "high", fast: true, ignored: 42, nested: { a: 1 } },
    },
    interactionMode: "plan",
    runtimeMode: "full-access",
  },
  // Thread on proj-b where full-access is blocked by checkout runtime mode limits.
  limited: {
    projectId: "proj-b",
    runtimeMode: "auto",
  },
  // Server rejects thread.runtime-mode.set with an OrchestratorDispatchError.
  rejects: {},
  // Connection drops after T3 applies the command (reconciles as updated).
  droppedApplied: {},
  // Connection drops BEFORE T3 applies the command (reconciles as unknown, retry uses same commandId).
  droppedLost: {},
  // Read-only subagent.
  subagent: {
    lineage: { relationshipToParent: "subagent", parentThreadId: "main" },
  },
};
for (const [id, t] of Object.entries(threads)) threads[id] = { ...base, ...t, id, title: id };

const config = {
  providers: [
    {
      instanceId: "codex-1",
      displayName: "OpenAI Codex",
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      showInteractionModeToggle: true,
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isDefault: true,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                currentValue: "medium",
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
              {
                id: "fast",
                label: "Fast mode",
                type: "boolean",
                currentValue: false,
              },
            ],
          },
        },
        {
          slug: "gpt-5.4-mini",
          name: "GPT-5.4 Mini",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
        { slug: "hidden-model", name: "Hidden Model" },
      ],
    },
    {
      instanceId: "claude-1",
      displayName: "Claude Code",
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      status: "ready",
      showInteractionModeToggle: false,
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      models: [
        {
          slug: "claude-sonnet-4.6",
          name: "Claude Sonnet 4.6",
          isDefault: true,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: [
                  { id: "medium", label: "Medium", isDefault: true },
                  { id: "max", label: "Max" },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      instanceId: "disabled-1",
      displayName: "Disabled",
      driver: "codex",
      enabled: false,
      installed: true,
      status: "ready",
      models: [{ slug: "nope", name: "Nope" }],
    },
  ],
  settings: {
    providerModelPreferences: {
      "codex-1": { hiddenModels: ["hidden-model"] },
    },
  },
};

const shell = () => ({
  threads: Object.values(threads).map((t) => structuredClone(t)),
  projects: structuredClone(projects),
  snapshotSequence: 1,
});

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  if (!threads[id]) throw new Error("Unhandled test URL: " + pathname);
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: structuredClone(threads[id]),
      messages: [],
      turnItems: [],
      runs: [{ id: "r1", ordinal: 1, status: "completed" }],
    },
  });
};

const seen = new Set();
let lostOnce = true;

function apply(command) {
  const t = threads[command.threadId];
  const now = new Date().toISOString();
  if (seen.has(command.commandId)) return;
  seen.add(command.commandId);
  if (command.type === "thread.model-selection.set") {
    t.providerInstanceId = command.modelSelection.instanceId;
    t.modelSelection = structuredClone(command.modelSelection);
  } else if (command.type === "thread.interaction-mode.set") {
    t.interactionMode = command.interactionMode;
  } else if (command.type === "thread.runtime-mode.set") {
    t.runtimeMode = command.runtimeMode;
  }
  t.updatedAt = now;
}

globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(packet, exit) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit }) }),
      ),
    );
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag === "server.getConfig") {
      return this.reply(packet, { _tag: "Success", value: structuredClone(config) });
    }
    if (packet.tag === "server.getProviderRuntimeModeLimits") {
      const limits =
        packet.payload?.cwd === "/work/beta"
          ? [{ mode: "full-access", reason: "workspace_policy" }]
          : [];
      return this.reply(packet, { _tag: "Success", value: { limits } });
    }
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const command = packet.payload;
    if (command.threadId === "rejects" && command.type === "thread.runtime-mode.set") {
      return this.reply(packet, {
        _tag: "Failure",
        cause: [
          {
            _tag: "Fail",
            error: {
              _tag: "OrchestratorDispatchError",
              cause: "Thread rejects cannot switch permission mode during an active hook.",
            },
          },
        ],
      });
    }
    if (command.threadId === "droppedLost" && lostOnce) {
      lostOnce = false;
      return queueMicrotask(() => this.close());
    }
    apply(command);
    if (command.threadId === "droppedApplied") {
      return queueMicrotask(() => this.close());
    }
    this.reply(packet, { _tag: "Success", value: { sequence: 2 } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
