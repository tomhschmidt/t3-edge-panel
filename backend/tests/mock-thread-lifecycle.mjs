// T3 fixture for thread lifecycle operations: pin/unpin, rename/regenerate,
// mark-unread, fork, archive/unarchive, and getArchivedShellSnapshot.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const base = {
  projectId: "project",
  status: "idle",
  latestRunId: "r1",
  latestRunCompletedAt: at(-20),
  lastVisitedAt: at(-10),
  settledOverride: null,
  settledAt: null,
  unsettledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt: null,
  deletedAt: null,
  titleRegeneration: null,
  updatedAt: at(-15),
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "alpha" },
};

const threads = {
  alpha: { title: "Alpha thread" },
  pinned: { title: "Pinned thread", pinnedAt: at(-30), pinOrderKey: "00001" },
  settled: { title: "Settled thread", settledOverride: "settled", settledAt: at(-25) },
  "no-run": { title: "Empty thread", latestRunId: null, latestRunCompletedAt: null, lastVisitedAt: at(-10) },
  dropped: { title: "Dropped connection thread" },
  subagent: {
    title: "Child subagent",
    lineage: { relationshipToParent: "subagent", parentThreadId: "alpha", rootThreadId: "alpha" },
  },
  "arch-older": { title: "Old archived thread", archivedAt: at(-120), updatedAt: at(-120) },
  "arch-newer": {
    title: "Newer archived thread",
    projectId: "legacy",
    archivedAt: at(-40),
    updatedAt: at(-40),
  },
  "arch-sub": {
    title: "Archived subagent",
    archivedAt: at(-50),
    lineage: { relationshipToParent: "subagent", parentThreadId: "arch-older", rootThreadId: "arch-older" },
  },
};

for (const [id, t] of Object.entries(threads)) {
  threads[id] = {
    ...base,
    ...t,
    id,
    lineage: t.lineage ?? { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  };
}

const activeProjects = [{ id: "project", title: "Project" }];
const archivedProjects = [
  { id: "project", title: "Project" },
  { id: "legacy", title: "Legacy App" },
];

const shell = () => ({
  threads: Object.values(threads)
    .filter((t) => !t.archivedAt && !t.deletedAt)
    .map((t) => structuredClone(t)),
  projects: structuredClone(activeProjects),
  snapshotSequence: 1,
});

const archivedShell = () => ({
  schemaVersion: 1,
  snapshotSequence: 2,
  projects: structuredClone(archivedProjects),
  threads: Object.values(threads)
    .filter((t) => t.archivedAt != null && !t.deletedAt)
    .map((t) => structuredClone(t)),
});

const runsOf = (t) =>
  t.latestRunId
    ? [{ id: t.latestRunId, ordinal: 1, status: "completed", completedAt: t.latestRunCompletedAt }]
    : [];

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

globalThis.fetch = async (url) => {
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: "test", orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") return Response.json(shell());
  if (pathname.startsWith("/api/orchestration/threads/")) {
    const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
    if (!threads[id]) return new Response("Not found", { status: 404 });
    return Response.json({
      snapshotSequence: 2,
      projection: {
        thread: structuredClone(threads[id]),
        messages: [],
        turnItems: [],
        runs: runsOf(threads[id]),
      },
    });
  }
  throw new Error("Unhandled test URL: " + pathname);
};

const seen = new Set();
let seq = 2;

function apply(command) {
  if (seen.has(command.commandId)) return null;
  seen.add(command.commandId);
  const now = new Date().toISOString();

  if (command.type === "thread.fork") {
    const src = threads[command.sourceThreadId];
    if (!src) return `Thread ${command.sourceThreadId} not found.`;
    if (command.createdBy !== "user" || command.creationSource !== "web")
      return "Invalid creation fields on thread.fork.";
    if (command.sourcePoint?.type !== "latest_stable")
      return "Expected latest_stable sourcePoint.";
    threads[command.targetThreadId] = {
      ...structuredClone(src),
      id: command.targetThreadId,
      title: command.title || src.title,
      pinnedAt: null,
      pinOrderKey: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      updatedAt: now,
      forkedFrom: { type: "run", threadId: src.id, runId: src.latestRunId || "r1" },
      lineage: {
        parentThreadId: src.id,
        relationshipToParent: "fork",
        rootThreadId: src.lineage?.rootThreadId || src.id,
      },
    };
    return null;
  }

  const t = threads[command.threadId];
  if (!t) return `Thread ${command.threadId} not found.`;

  if (command.type === "thread.pin") {
    Object.assign(t, {
      pinnedAt: t.pinnedAt ?? now,
      pinOrderKey: command.orderKey ?? t.pinOrderKey ?? "00000",
      settledOverride: t.settledOverride === "settled" ? "active" : t.settledOverride,
      settledAt: t.settledOverride === "settled" ? null : t.settledAt,
      snoozedUntil: null,
      snoozedAt: null,
      updatedAt: now,
    });
  } else if (command.type === "thread.unpin") {
    Object.assign(t, { pinnedAt: null, pinOrderKey: null, updatedAt: now });
  } else if (command.type === "thread.metadata.update") {
    if (command.title !== undefined) {
      t.title = command.title;
      t.updatedAt = now;
    }
    if (command.regenerateTitle === true) {
      t.titleRegeneration = { requestId: command.commandId, startedAt: now };
      t.updatedAt = now;
    }
  } else if (command.type === "thread.mark-unread") {
    if (!t.latestRunCompletedAt) {
      return `Thread ${command.threadId} has no completed run to mark unread.`;
    }
    // Mirrors T3 Code runtimeLayer: sets lastVisitedAt = latestRunCompletedAt - 1ms without bumping updatedAt.
    t.lastVisitedAt = new Date(Date.parse(t.latestRunCompletedAt) - 1).toISOString();
  } else if (command.type === "thread.visit") {
    t.lastVisitedAt = command.visitedAt;
  } else if (command.type === "thread.archive") {
    t.archivedAt = now;
    t.updatedAt = now;
  } else if (command.type === "thread.unarchive") {
    t.archivedAt = null;
    t.updatedAt = now;
  }
  return null;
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
    if (packet.tag === "orchestration.getArchivedShellSnapshot") {
      return this.reply(packet, { _tag: "Success", value: archivedShell() });
    }
    if (packet.tag === "server.getConfig") {
      return this.reply(packet, { _tag: "Success", value: { providers: [] } });
    }
    if (packet.tag !== "orchestration.dispatchCommand") return;
    const command = packet.payload;
    const error = apply(command);
    if (error) {
      return this.reply(packet, {
        _tag: "Failure",
        cause: [{ _tag: "Fail", error: { _tag: "OrchestratorDispatchError", cause: error } }],
      });
    }
    const targetId = command.threadId ?? command.sourceThreadId;
    if (targetId === "dropped") return queueMicrotask(() => this.close());
    this.reply(packet, { _tag: "Success", value: { sequence: ++seq } });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
