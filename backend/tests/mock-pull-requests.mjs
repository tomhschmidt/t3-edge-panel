// T3 fixture for git/worktree metadata, pullRequests.checks, pullRequests.detail, and thread.pull-request.watch.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const base = {
  projectId: "proj-1",
  status: "idle",
  latestRunId: "r1",
  updatedAt: at(-20),
};

const threads = {
  // Modern worktree thread with linked PR, pending checks, and linked issue.
  main: {
    branch: "feat/pr-drawer",
    worktreePath: "/Users/secret/private/worktrees/feat-pr-drawer",
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        url: "https://github.com/acme/panel/pull/42",
        source: "created",
        linkedAt: at(-15),
        snapshot: {
          state: "open",
          title: "Add PR checks drawer and watch toggle",
          headBranch: "feat/pr-drawer",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          additions: 320,
          deletions: 18,
          changedFiles: 7,
          reviewDecision: "approved",
          checksState: "pending",
          mergeability: "mergeable",
          rebaseRequired: false,
        },
        stack: null,
      },
    ],
    issues: [
      {
        tracker: "linear",
        host: "linear.app",
        scope: "ENG",
        key: "ENG-401",
        projectId: "proj-1",
        url: "https://linear.app/acme/issue/ENG-401",
        source: "agent",
        linkedAt: at(-18),
        displayKey: "ENG-401",
        title: "Reach PR drawer parity on EDGE panel",
      },
    ],
  },
  // Thread with >100 checks to test bounding.
  many: {
    branch: "feat/huge-ci",
    worktreePath: null,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 99,
        url: "https://github.com/acme/panel/pull/99",
        source: "manual",
        linkedAt: at(-10),
        snapshot: {
          state: "open",
          title: "Huge CI matrix",
          headBranch: "feat/huge-ci",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          checksState: "passing",
          mergeability: "mergeable",
        },
        stack: null,
      },
    ],
  },
  // Thread simulating an older server that doesn't implement pullRequests.checks.
  older: {
    branch: "fix/legacy",
    worktreePath: null,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 77,
        url: "https://github.com/acme/panel/pull/77",
        source: "manual",
        linkedAt: at(-10),
        snapshot: {
          state: "open",
          title: "Legacy server PR",
          headBranch: "fix/legacy",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          checksState: "failing",
        },
        stack: null,
      },
    ],
  },
  // Legacy linkedPullRequest without pullRequests array; detail RPC enriches metadata.
  legacy: {
    branch: "feat/legacy-link",
    worktreePath: null,
    linkedPullRequest: {
      projectId: "proj-1",
      repository: "acme/panel",
      number: 55,
      url: "https://github.com/acme/panel/pull/55",
    },
  },
  // Socket drops right after T3 commits thread.pull-request.watch.
  dropped: {
    branch: "feat/dropped",
    worktreePath: null,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 61,
        url: "https://github.com/acme/panel/pull/61",
        source: "created",
        linkedAt: at(-10),
        snapshot: {
          state: "open",
          title: "Dropped connection PR",
          headBranch: "feat/dropped",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          checksState: "passing",
        },
        stack: null,
      },
    ],
  },
  // Server rejects thread.pull-request.watch.
  refused: {
    branch: "feat/closed",
    worktreePath: null,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 62,
        url: "https://github.com/acme/panel/pull/62",
        source: "manual",
        linkedAt: at(-10),
        snapshot: {
          state: "closed",
          title: "Closed PR",
          headBranch: "feat/closed",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          checksState: "passing",
        },
        stack: null,
      },
    ],
  },
  // Read-only subagent with linked PR.
  subagent: {
    branch: "feat/pr-drawer",
    worktreePath: "/Users/secret/worktrees/subagent",
    lineage: { relationshipToParent: "subagent", parentThreadId: "main" },
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/panel",
        number: 42,
        url: "https://github.com/acme/panel/pull/42",
        source: "agent",
        linkedAt: at(-10),
        snapshot: {
          state: "open",
          title: "Add PR checks drawer and watch toggle",
          headBranch: "feat/pr-drawer",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at(-5),
          syncedAt: at(-2),
          checksState: "pending",
        },
        stack: null,
      },
    ],
  },
};

for (const [id, t] of Object.entries(threads)) threads[id] = { ...base, ...t, id, title: id };

const shell = () => ({
  threads: Object.values(threads).map((t) => structuredClone(t)),
  projects: [{ id: "proj-1", title: "Panel" }],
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
  if (!threads[id]) throw Error("Unhandled test URL: " + pathname);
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
function applyWatch(command) {
  if (seen.has(command.commandId)) return;
  seen.add(command.commandId);
  const t = threads[command.threadId];
  const now = new Date().toISOString();
  const pr = t.pullRequests?.find(
    (p) => p.number === command.number && p.repository === command.repository,
  );
  if (pr) {
    if (command.watching) {
      pr.watch = {
        startedAt: now,
        headSha: "abc123",
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: now,
        remarkIds: [],
        conflicting: false,
        wakes: 0,
        ...(command.until === "merged" ? { until: "merged" } : {}),
        ...(command.checksPending ? { checksPending: true } : {}),
      };
    } else {
      delete pr.watch;
    }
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

    if (packet.tag === "pullRequests.checks") {
      const { number } = packet.payload;
      if (number === 77) {
        return this.reply(packet, {
          _tag: "Failure",
          cause: [{ _tag: "Fail", error: { _tag: "MethodNotFound", cause: "Unknown method pullRequests.checks" } }],
        });
      }
      if (number === 99) {
        const checks = Array.from({ length: 130 }, (_, i) => ({
          name: `Matrix job ${i + 1}`,
          status: "success",
          description: "Passed in 12s",
          url: `https://github.com/acme/panel/actions/runs/${1000 + i}`,
          required: i === 0,
        }));
        return this.reply(packet, {
          _tag: "Success",
          value: { observedAt: Date.now(), state: "open", checks },
        });
      }
      if (number === 55) {
        return this.reply(packet, {
          _tag: "Success",
          value: {
            observedAt: Date.now(),
            state: "open",
            checks: [
              { name: "Build", status: "success", description: "All targets built", url: "https://github.com/acme/panel/runs/551", required: true },
            ],
          },
        });
      }
      return this.reply(packet, {
        _tag: "Success",
        value: {
          observedAt: Date.now(),
          state: "open",
          workflowApprovalsRequired: 1,
          checks: [
            { name: "Unit tests", status: "success", description: "68 passed", url: "https://github.com/acme/panel/runs/1", required: true },
            { name: "Lint", status: "failure", description: "2 warnings", url: "javascript:alert(1)", required: true },
            { name: "Deploy preview", status: "pending", description: "Building", url: "https://vercel.com/acme/123", required: false },
            { name: "Hidden", status: "pending", description: null, url: null, placeholder: true },
          ],
        },
      });
    }

    if (packet.tag === "pullRequests.detail") {
      return this.reply(packet, {
        _tag: "Success",
        value: {
          title: "Legacy PR enriched via detail",
          state: "open",
          isDraft: false,
          headBranch: "feat/legacy-link",
          baseBranch: "main",
          mergeability: "mergeable",
          rebaseRequired: false,
          additions: 44,
          deletions: 12,
          changedFiles: 3,
          reviewDecision: "review-required",
          url: "https://github.com/acme/panel/pull/55",
        },
      });
    }

    if (packet.tag === "orchestration.dispatchCommand") {
      const command = packet.payload;
      if (command.type !== "thread.pull-request.watch") return;
      if (command.threadId === "refused") {
        return this.reply(packet, {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "OrchestratorDispatchError",
                cause: "Thread refused cannot watch a closed pull request.",
              },
            },
          ],
        });
      }
      applyWatch(command);
      if (command.threadId === "dropped") return queueMicrotask(() => this.close());
      return this.reply(packet, { _tag: "Success", value: { sequence: 2 } });
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
