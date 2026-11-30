// T3 fixture for prompt suggestions (orchestration.subscribePromptSuggestion) and
// composer commands/skills catalog (server.getConfig).
import { appendFileSync } from "node:fs";
import path from "node:path";

const olderServer = process.env.MOCK_NO_SUGGESTIONS === "1";
const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();

const projects = [
  { id: "proj-a", title: "Alpha", workspaceRoot: "/secret/work/alpha" },
  { id: "proj-b", title: "Beta", workspaceRoot: "/secret/work/beta" },
];

const base = {
  projectId: "proj-a",
  status: "idle",
  latestRunId: "r1",
  providerInstanceId: "codex-1",
  modelSelection: { instanceId: "codex-1", model: "gpt-5.4" },
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
  updatedAt: at(-10),
};

const threads = {
  main: {
    runs: [{ id: "r1", ordinal: 1, status: "completed" }],
  },
  worktree: {
    worktreePath: "/secret/worktrees/alpha-wt",
    latestRunId: "r2",
    runs: [{ id: "r2", ordinal: 1, status: "completed" }],
  },
  busy: {
    status: "running",
    activeRunId: "r3",
    latestRunId: "r3",
    runs: [
      { id: "r1", ordinal: 1, status: "completed" },
      { id: "r3", ordinal: 2, status: "running" },
    ],
  },
  stale: {
    latestRunId: "r2",
    runs: [
      { id: "r1", ordinal: 1, status: "completed" },
      { id: "r2", ordinal: 2, status: "completed" },
    ],
  },
  withdrawn: {
    latestRunId: "r2",
    runs: [
      { id: "r1", ordinal: 1, status: "completed" },
      { id: "r2", ordinal: 2, status: "cancelled", startedAt: null },
    ],
  },
  longtext: {
    latestRunId: "r1",
    runs: [{ id: "r1", ordinal: 1, status: "completed" }],
  },
  clearable: {
    latestRunId: "r1",
    runs: [{ id: "r1", ordinal: 1, status: "completed" }],
  },
  drop: {
    latestRunId: "r1",
    runs: [{ id: "r1", ordinal: 1, status: "completed" }],
  },
  subagent: {
    lineage: { relationshipToParent: "subagent", parentThreadId: "main" },
    runs: [{ id: "r1", ordinal: 1, status: "completed" }],
  },
};

for (const [id, t] of Object.entries(threads)) {
  threads[id] = { ...base, ...t, id, title: id };
}

const config = {
  providers: [
    {
      instanceId: "codex-1",
      displayName: "OpenAI Codex",
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      slashCommands: [
        { name: "compact", description: "Compact thread context", input: { hint: "[focus]" } },
        { name: "/plan", description: "Switch to plan mode" },
        { name: "duplicate-cmd", description: "Global description", input: { hint: "global-hint" } },
        { name: "deploy", description: "Should be deduplicated against skill" },
        { name: "internal-only", description: "Should be hidden because skill is userInvocable:false" },
      ],
      skills: [
        {
          name: "deploy",
          displayName: "Deploy App",
          shortDescription: "Deploy current branch",
          description: "Longer deploy description",
          path: "/Users/alice/.codex/skills/deploy/SKILL.md",
          scope: "user",
          enabled: true,
          userInvocationOnly: true,
        },
        {
          name: "disabled-skill",
          description: "Disabled skill should not appear",
          path: "/Users/alice/.codex/skills/disabled/SKILL.md",
          enabled: false,
        },
        {
          name: "internal-only",
          description: "Agent-only skill should not appear",
          path: "/Users/alice/.codex/skills/internal/SKILL.md",
          enabled: true,
          userInvocable: false,
        },
        {
          name: "workspace-override",
          description: "Global enabled skill",
          path: "/Users/alice/.codex/skills/override/SKILL.md",
          enabled: true,
        },
      ],
      workspaceSnapshots: [
        {
          cwd: "/secret/work/alpha",
          checkedAt: at(-1),
          slashCommands: [
            { name: "duplicate-cmd", description: "Alpha workspace override", input: { hint: "alpha-hint" } },
            { name: "alpha-only", description: "Alpha workspace command" },
          ],
          skills: [
            {
              name: "alpha-skill",
              displayName: "Alpha Skill",
              description: "Workspace skill for Alpha",
              path: "/secret/work/alpha/.codex/skills/alpha/SKILL.md",
              scope: "project",
              enabled: true,
            },
            {
              name: "workspace-override",
              description: "Disabled in alpha workspace",
              path: "/secret/work/alpha/.codex/skills/override/SKILL.md",
              enabled: false,
            },
          ],
        },
        {
          cwd: "/secret/worktrees/alpha-wt",
          checkedAt: at(-1),
          slashCommands: [
            { name: "wt-cmd", description: "Worktree-specific command", input: { hint: "<target>" } },
          ],
          skills: [
            {
              name: "wt-skill",
              description: "Worktree-specific skill",
              path: "/secret/worktrees/alpha-wt/.agents/skills/wt/SKILL.md",
              enabled: true,
            },
          ],
        },
      ],
    },
    {
      instanceId: "claude-1",
      displayName: "Claude Code",
      driver: "claudeAgent",
      enabled: true,
      installed: true,
      status: "ready",
      slashCommands: [
        { name: "init", description: "Initialize CLAUDE.md" },
      ],
      skills: [
        {
          name: "claude-review",
          displayName: "Claude Review",
          description: "Review PR diff",
          path: "/Users/alice/.claude/skills/review/SKILL.md",
          enabled: true,
        },
      ],
    },
  ],
};

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

const shell = () => ({
  threads: Object.values(threads).map(({ runs, ...rest }) => structuredClone(rest)),
  projects: structuredClone(projects),
  snapshotSequence: 1,
});

globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
  const t = threads[id];
  if (!t) throw new Error("Unhandled test URL: " + pathname);
  const { runs, ...threadData } = t;
  return Response.json({
    snapshotSequence: 1,
    projection: {
      thread: structuredClone(threadData),
      messages: [],
      turnItems: [],
      runs: structuredClone(runs),
    },
  });
};

let dropCount = 0;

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
    if (packet._tag === "Interrupt") {
      record({ interrupt: packet.requestId });
      return;
    }
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, id: packet.id, payload: packet.payload });
    if (packet.tag === "server.getConfig") {
      return setTimeout(
        () =>
          this.deliver({
            _tag: "Exit",
            requestId: packet.id,
            exit: { _tag: "Success", value: structuredClone(config) },
          }),
        0,
      );
    }
    if (packet.tag !== "orchestration.subscribePromptSuggestion") return;
    const { threadId } = packet.payload;
    if (olderServer) {
      return setTimeout(
        () =>
          this.deliver({
            _tag: "Exit",
            requestId: packet.id,
            exit: {
              _tag: "Failure",
              cause: [{ _tag: "Fail", error: { _tag: "RpcMethodNotFound", message: "Unknown method" } }],
            },
          }),
        5,
      );
    }
    if (threadId === "main") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "  Run the backend unit tests next  " }],
          }),
        15,
      );
    } else if (threadId === "busy") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "Should stay hidden while busy" }],
          }),
        15,
      );
    } else if (threadId === "stale") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "Stale suggestion for older run" }],
          }),
        15,
      );
    } else if (threadId === "withdrawn") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "Still valid after cancelled queued run" }],
          }),
        15,
      );
    } else if (threadId === "longtext") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "x".repeat(1400) }],
          }),
        15,
      );
    } else if (threadId === "clearable") {
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "Temporary suggestion" }],
          }),
        15,
      );
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [null],
          }),
        90,
      );
    } else if (threadId === "drop") {
      const attempt = ++dropCount;
      setTimeout(
        () =>
          this.deliver({
            _tag: "Chunk",
            requestId: packet.id,
            values: [{ runId: "r1", text: "Before disconnect " + attempt }],
          }),
        15,
      );
      if (attempt === 1) {
        setTimeout(() => this.close(), 70);
      }
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
