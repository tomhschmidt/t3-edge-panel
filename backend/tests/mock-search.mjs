// Multi-host T3 fixture for backend/tests/search.mjs:
// - mac (127.0.0.1:4101): modern T3 server with searchThreads, searchThread (including >17 nav entries), and getOlderSettledThreads.
// - mini (127.0.0.1:4102): second modern host for multi-host search merging & sorting.
// - legacy (127.0.0.1:4103): older server lacking searchThreads & searchThread to verify tolerance + local projection fallback.
import { appendFileSync } from "node:fs";
import path from "node:path";

const HOSTS = {
  "127.0.0.1:4101": { id: "mac", name: "MacBook", kind: "modern" },
  "127.0.0.1:4102": { id: "mini", name: "Build Mini", kind: "modern" },
  "127.0.0.1:4103": { id: "legacy", name: "Legacy Box", kind: "legacy" },
};

const baseThread = (id, projectId, title, extra = {}) => ({
  id,
  projectId,
  title,
  status: "idle",
  latestRunId: "r1",
  latestRunCompletedAt: "2026-11-28T11:00:00.000Z",
  lastVisitedAt: "2026-11-28T11:05:00.000Z",
  settledOverride: null,
  settledAt: null,
  unsettledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt: null,
  deletedAt: null,
  updatedAt: "2026-11-28T11:00:00.000Z",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  ...extra,
});

const macActiveThreads = [
  baseThread("mac-active-1", "relay", "Deploy webhook pipeline", {
    updatedAt: "2026-11-28T12:00:00.000Z",
  }),
  baseThread("mac-settled-recent", "relay", "Recent settled migration", {
    settledOverride: "settled",
    settledAt: "2026-11-28T10:30:00.000Z",
    updatedAt: "2026-11-28T10:30:00.000Z",
  }),
];

const macOlderSettled = [
  baseThread("old-1", "relay", "Old webhook incident", {
    settledOverride: "settled",
    settledAt: "2026-11-28T09:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
  }),
  baseThread("old-2", "relay", "Cache invalidation audit", {
    settledOverride: "settled",
    settledAt: "2026-11-28T08:00:00.000Z",
    updatedAt: "2026-11-28T08:00:00.000Z",
  }),
  baseThread("old-3", "docs", "Webhook reference guide", {
    settledOverride: "settled",
    settledAt: "2026-11-28T08:00:00.000Z",
    updatedAt: "2026-11-28T08:00:00.000Z",
  }),
  baseThread("old-4", "relay", "Legacy telemetry cleanup", {
    settledOverride: "settled",
    settledAt: "2026-11-28T07:00:00.000Z",
    updatedAt: "2026-11-28T07:00:00.000Z",
  }),
];

const miniActiveThreads = [
  baseThread("mini-1", "infra", "Cluster autoscaler tuning", {
    updatedAt: "2026-11-28T12:15:00.000Z",
  }),
];

const legacyActiveThreads = [
  baseThread("legacy-1", "core", "Legacy sync daemon", {
    updatedAt: "2026-11-28T11:30:00.000Z",
  }),
];

const allThreadsByHost = {
  mac: new Map([...macActiveThreads, ...macOlderSettled].map((t) => [t.id, t])),
  mini: new Map(miniActiveThreads.map((t) => [t.id, t])),
  legacy: new Map(legacyActiveThreads.map((t) => [t.id, t])),
};

const macProjects = [
  { id: "relay", title: "Relay", workspaceRoot: "/Users/secret/private/relay" },
  { id: "docs", title: "Docs", workspaceRoot: "/Users/secret/private/docs" },
];
const miniProjects = [{ id: "infra", title: "Infra", workspaceRoot: "/srv/secret/infra" }];
const legacyProjects = [{ id: "core", title: "Core", workspaceRoot: "/opt/secret/core" }];

// Build 22 matching entries (>17 navigation window) for mac-active-1 searchThread multi-hop test.
const manyNavEntries = Array.from({ length: 22 }, (_, i) => ({
  entryId: `msg-${i + 1}`,
  runId: "r1",
  startIndex: i,
  count: 1,
}));

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

function hostFor(url) {
  return HOSTS[new URL(url).host];
}

globalThis.fetch = async (url) => {
  const host = hostFor(url);
  if (!host) throw new Error("Unknown host: " + url);
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment") {
    return Response.json({
      environmentId: host.id,
      label: host.name,
      orchestrationProtocolVersion: 2,
    });
  }
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell") {
    if (host.id === "mac") {
      return Response.json({
        snapshotSequence: 5,
        projects: structuredClone(macProjects),
        threads: structuredClone(macActiveThreads),
        olderSettled: {
          before: "2026-11-28T10:00:00.000Z",
          asOfSequence: 5,
          counts: [
            { projectId: "relay", count: 3 },
            { projectId: "docs", count: 1 },
          ],
        },
      });
    }
    if (host.id === "mini") {
      return Response.json({
        snapshotSequence: 3,
        projects: structuredClone(miniProjects),
        threads: structuredClone(miniActiveThreads),
      });
    }
    return Response.json({
      snapshotSequence: 1,
      projects: structuredClone(legacyProjects),
      threads: structuredClone(legacyActiveThreads),
    });
  }
  if (pathname.startsWith("/api/orchestration/threads/")) {
    const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
    const th = allThreadsByHost[host.id]?.get(id);
    if (!th) return new Response("Not found", { status: 404 });
    let messages = [
      { id: "m1", role: "user", text: "Check webhook retry policy.", createdAt: "2026-11-28T11:00:00.000Z" },
      { id: "m2", role: "assistant", text: "Webhook retries use exponential backoff.", createdAt: "2026-11-28T11:01:00.000Z" },
    ];
    if (host.id === "legacy" && id === "legacy-1") {
      messages = [
        {
          id: "leg-1",
          role: "user",
          text: "Why did the fallback needle fail on startup?",
          runId: "lr1",
          createdAt: "2026-11-28T11:20:00.000Z",
        },
        {
          id: "leg-2",
          role: "assistant",
          text: "First needle occurrence and a second NEEDLE occurrence in the same reply.",
          runId: "lr1",
          createdAt: "2026-11-28T11:21:00.000Z",
        },
      ];
    }
    return Response.json({
      snapshotSequence: 6,
      projection: {
        thread: structuredClone(th),
        messages,
        turnItems: [
          {
            id: "tool-1",
            type: "command_execution",
            title: "grep needle",
            output: "needle in tool output should be ignored by conversation fallback",
            status: "completed",
            startedAt: "2026-11-28T11:20:30.000Z",
          },
        ],
        runs: [{ id: "r1", ordinal: 1, status: "completed", completedAt: th.latestRunCompletedAt }],
      },
    });
  }
  throw new Error("Unhandled test URL: " + url);
};

globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor(url) {
    super();
    this.host = hostFor(url);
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
  fail(packet, reason) {
    return this.reply(packet, {
      _tag: "Failure",
      cause: [{ _tag: "Fail", error: { _tag: "RpcError", message: reason } }],
    });
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ host: this.host.id, method: packet.tag, payload: packet.payload });

    if (packet.tag === "server.getConfig") {
      return this.reply(packet, { _tag: "Success", value: { providers: [] } });
    }

    if (packet.tag === "orchestration.searchThreads") {
      if (this.host.kind === "legacy") {
        return this.fail(packet, "Unknown RPC method orchestration.searchThreads");
      }
      const p = packet.payload;
      if (this.host.id === "mac") {
        const longSnippet =
          "Webhook\x00\x07 delivery\nfailed   " + "x".repeat(300) + " tail";
        const matches = [
          {
            threadId: "old-1",
            projectId: "relay",
            source: "assistant",
            snippet: longSnippet,
            messageCreatedAt: "2026-11-28T08:55:00.000Z",
            quality: 0.95,
            messageId: "m-old-1",
          },
          {
            threadId: "mac-active-1",
            projectId: "relay",
            source: "user",
            snippet: "Investigate webhook retries",
            messageCreatedAt: "2026-11-28T11:50:00.000Z",
            quality: 0.8,
            messageId: "m-active-1",
          },
        ];
        // Include both old-1 (message hit) and old-3 (older settled title-only match in docs).
        const olderRows = p.olderSettledBefore
          ? [structuredClone(macOlderSettled[0]), structuredClone(macOlderSettled[2])]
          : [];
        return this.reply(packet, {
          _tag: "Success",
          value: { snapshotSequence: 5, matches, threads: olderRows },
        });
      }
      if (this.host.id === "mini") {
        return this.reply(packet, {
          _tag: "Success",
          value: {
            snapshotSequence: 3,
            matches: [
              {
                threadId: "mini-1",
                projectId: "infra",
                source: "assistant",
                snippet: "Autoscaler webhook alert threshold set to 80%",
                messageCreatedAt: "2026-11-28T12:10:00.000Z",
                quality: 1.0,
                messageId: "m-mini-1",
              },
            ],
            threads: [],
          },
        });
      }
    }

    if (packet.tag === "orchestration.searchThread") {
      if (this.host.kind === "legacy") {
        return this.fail(packet, "Unknown RPC method orchestration.searchThread");
      }
      const { query, index = 0 } = packet.payload;
      if (query === "none") {
        return this.reply(packet, {
          _tag: "Success",
          value: {
            snapshotSequence: 6,
            totalMatches: 0,
            activeIndex: 0,
            match: null,
            navigation: [],
          },
        });
      }
      if (query === "many") {
        const clamped = Math.min(Math.max(0, index), manyNavEntries.length - 1);
        const nav = Array.from(
          { length: 17 },
          (_, i) => manyNavEntries[(clamped + i - 8 + manyNavEntries.length) % manyNavEntries.length],
        );
        return this.reply(packet, {
          _tag: "Success",
          value: {
            snapshotSequence: 6,
            totalMatches: manyNavEntries.length,
            activeIndex: clamped,
            match: { entryId: manyNavEntries[clamped].entryId, runId: "r1", occurrence: 0 },
            navigation: nav,
          },
        });
      }
      return this.reply(packet, {
        _tag: "Success",
        value: {
          snapshotSequence: 6,
          totalMatches: 3,
          activeIndex: 0,
          match: { entryId: "m1", runId: "r1", occurrence: 0 },
          navigation: [
            { entryId: "m1", runId: "r1", startIndex: 0, count: 1 },
            { entryId: "m2", runId: "r1", startIndex: 1, count: 2 },
          ],
        },
      });
    }

    if (packet.tag === "orchestration.getOlderSettledThreads") {
      if (this.host.kind === "legacy") {
        return this.fail(packet, "Unknown RPC method orchestration.getOlderSettledThreads");
      }
      const { before, projectIds, limit } = packet.payload;
      const filtered = macOlderSettled
        .filter((t) => !projectIds || projectIds.includes(t.projectId))
        .filter((t) => {
          if (before.threadId === undefined) return t.settledAt < before.settledAt;
          return (
            t.settledAt < before.settledAt ||
            (t.settledAt === before.settledAt && t.id > before.threadId)
          );
        })
        .sort((a, b) => b.settledAt.localeCompare(a.settledAt) || a.id.localeCompare(b.id));
      const page = filtered.slice(0, limit);
      return this.reply(packet, {
        _tag: "Success",
        value: {
          snapshotSequence: 6,
          threads: structuredClone(page),
          counts: [],
        },
      });
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
