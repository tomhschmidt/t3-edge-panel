// T3 fixture for projects.listEntries, projects.readFile, vcs.refreshStatus, vcs.pull,
// git.runStackedAction (streaming progress events), and environment unpair cleanup.
import { appendFileSync } from "node:fs";
import path from "node:path";

const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const WORKTREE_CWD = "/Users/secret/private/worktrees/wt-1";
const REPO_CWD = "/Users/secret/private/repos/panel";
const NOGIT_CWD = "/Users/secret/private/notes/scratch";

const threads = {
  "wt-thread": {
    id: "wt-thread",
    projectId: "proj-1",
    title: "Worktree feature thread",
    status: "idle",
    latestRunId: "r1",
    updatedAt: at(-5),
    branch: "feat/workspace-tools",
    worktreePath: WORKTREE_CWD,
  },
  "root-thread": {
    id: "root-thread",
    projectId: "proj-1",
    title: "Main repo thread",
    status: "idle",
    latestRunId: "r2",
    updatedAt: at(-10),
    branch: "main",
    worktreePath: null,
  },
  "non-git": {
    id: "non-git",
    projectId: "proj-nogit",
    title: "Plain folder notes",
    status: "idle",
    latestRunId: "r3",
    updatedAt: at(-15),
    branch: null,
    worktreePath: null,
  },
  subagent: {
    id: "subagent",
    projectId: "proj-1",
    title: "Read-only subagent",
    status: "idle",
    latestRunId: "r4",
    updatedAt: at(-4),
    branch: "feat/workspace-tools",
    worktreePath: WORKTREE_CWD,
    lineage: { relationshipToParent: "subagent", parentThreadId: "wt-thread" },
  },
};

const projects = [
  { id: "proj-1", title: "Panel", workspaceRoot: REPO_CWD },
  { id: "proj-nogit", title: "Notes", workspaceRoot: NOGIT_CWD },
];

const gitState = {
  [WORKTREE_CWD]: {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feat/workspace-tools",
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: WORKTREE_CWD,
      files: [
        { path: "backend/workspace-tools.mjs", insertions: 120, deletions: 4 },
        { path: "ui/workspace-tools.js", insertions: 85, deletions: 0 },
      ],
      insertions: 205,
      deletions: 4,
    },
    hasUpstream: true,
    aheadCount: 1,
    behindCount: 2,
    pr: null,
  },
  [REPO_CWD]: {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: REPO_CWD,
      files: Array.from({ length: 120 }, (_, i) => ({
        path: `src/file-${String(i + 1).padStart(3, "0")}.js`,
        insertions: 2,
        deletions: 1,
      })),
      insertions: 240,
      deletions: 120,
    },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  },
  [NOGIT_CWD]: {
    isRepo: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: null,
    hasWorkingTreeChanges: false,
    workingTree: {
      rootPath: NOGIT_CWD,
      files: [],
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
  },
};

function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}

function envForUrl(url) {
  const u = new URL(url);
  return u.port === "3774" ? "secondary" : "test";
}

globalThis.fetch = async (url) => {
  const envId = envForUrl(url);
  const pathname = new URL(url).pathname;
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: envId, orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture-" + envId });
  if (pathname === "/api/orchestration/shell") {
    if (envId === "secondary") {
      return Response.json({ threads: [], projects: [], snapshotSequence: 1 });
    }
    return Response.json({
      threads: Object.values(threads).map((t) => structuredClone(t)),
      projects: structuredClone(projects),
      snapshotSequence: 1,
    });
  }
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

globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor(url) {
    super();
    this.envId = envForUrl(url);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(packet, exit) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit }) }),
      ),
    );
  }
  chunk(packet, values) {
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ _tag: "Chunk", requestId: packet.id, values }) }),
      ),
    );
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ envId: this.envId, method: packet.tag, payload: packet.payload });

    if (packet.tag === "projects.listEntries") {
      const { directoryPath } = packet.payload;
      if (directoryPath === "backend") {
        return this.reply(packet, {
          _tag: "Success",
          value: {
            entries: [
              { path: "backend/rpc.mjs", kind: "file" },
              { path: "backend/tests", kind: "directory" },
              { path: "backend/backend.mjs", kind: "file" },
            ],
            truncated: false,
          },
        });
      }
      return this.reply(packet, {
        _tag: "Success",
        value: {
          entries: [
            { path: "README.md", kind: "file" },
            { path: "ui", kind: "directory" },
            { path: "backend", kind: "directory" },
            { path: "dist", kind: "directory", ignored: true },
            { path: "package.json", kind: "file" },
          ],
          truncated: false,
        },
      });
    }

    if (packet.tag === "projects.readFile") {
      const { cwd, relativePath } = packet.payload;
      if (relativePath === "assets/logo.png") {
        return this.reply(packet, {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "ProjectReadFileError",
                cwd,
                relativePath,
                failure: "binary_file",
                message: `Cannot read binary file '${relativePath}' in '${cwd}'.`,
              },
            },
          ],
        });
      }
      if (relativePath === "missing.txt") {
        return this.reply(packet, {
          _tag: "Success",
          value: {
            relativePath,
            contents: "",
            byteLength: 0,
            truncated: false,
            exists: false,
          },
        });
      }
      if (relativePath === "logs/huge.txt") {
        const huge = Array.from({ length: 2400 }, (_, i) => `line-${i + 1}: payload data`).join("\n");
        return this.reply(packet, {
          _tag: "Success",
          value: {
            relativePath,
            contents: huge,
            byteLength: Buffer.byteLength(huge, "utf8"),
            truncated: false,
            exists: true,
          },
        });
      }
      const contents = `// ${relativePath}\nexport const ok = true;\n`;
      return this.reply(packet, {
        _tag: "Success",
        value: {
          relativePath,
          contents,
          byteLength: Buffer.byteLength(contents, "utf8"),
          truncated: false,
          exists: true,
        },
      });
    }

    if (packet.tag === "vcs.refreshStatus") {
      const state = gitState[packet.payload.cwd] ?? gitState[NOGIT_CWD];
      return this.reply(packet, {
        _tag: "Success",
        value: structuredClone(state),
      });
    }

    if (packet.tag === "vcs.pull") {
      const { cwd } = packet.payload;
      if (cwd === REPO_CWD) {
        return this.reply(packet, {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: {
                _tag: "GitCommandError",
                operation: "pull",
                command: "git pull",
                cwd,
                reason: "remote_unreachable",
                detail: `fatal: unable to access ${cwd}`,
              },
            },
          ],
        });
      }
      const st = gitState[cwd];
      if (st) st.behindCount = 0;
      return this.reply(packet, {
        _tag: "Success",
        value: {
          status: "pulled",
          refName: st?.refName || "feat/workspace-tools",
          upstreamRef: "origin/" + (st?.refName || "feat/workspace-tools"),
        },
      });
    }

    if (packet.tag === "git.runStackedAction") {
      const { actionId, cwd, action, commitMessage } = packet.payload;
      if (commitMessage === "TRIGGER_FAIL") {
        this.chunk(packet, [
          { actionId, cwd, action, kind: "action_started", phases: ["commit"] },
          {
            actionId,
            cwd,
            action,
            kind: "action_failed",
            phase: "commit",
            message: `Pre-commit hook failed inside ${cwd}/scripts/lint.sh`,
          },
        ]);
        return this.reply(packet, { _tag: "Success", value: undefined });
      }
      const st = gitState[cwd];
      if (st && (action === "commit" || action === "commit_push" || action === "commit_push_pr")) {
        st.hasWorkingTreeChanges = false;
        st.workingTree.files = [];
        st.workingTree.insertions = 0;
        st.workingTree.deletions = 0;
        st.aheadCount = action === "commit" ? st.aheadCount + 1 : 0;
      } else if (st && action === "push") {
        st.aheadCount = 0;
      }
      const result = {
        action,
        branch: { status: "skipped_not_requested" },
        commit:
          action === "push" || action === "create_pr"
            ? { status: "skipped_not_requested" }
            : { status: "created", commitSha: "abc1234", subject: commitMessage || "Auto commit" },
        push:
          action === "commit"
            ? { status: "skipped_not_requested" }
            : { status: "pushed", branch: st?.refName || "feat/workspace-tools", upstreamBranch: "origin/feat/workspace-tools" },
        pr:
          action === "commit_push_pr" || action === "create_pr"
            ? {
                status: "created",
                url: "https://github.com/acme/panel/pull/108",
                number: 108,
                baseBranch: "main",
                headBranch: "feat/workspace-tools",
                title: commitMessage || "Workspace tools",
              }
            : { status: "skipped_not_requested" },
        toast: {
          title: action === "commit_push_pr" ? "Created PR #108" : "Git action succeeded",
          description: commitMessage || "Updated remote branch",
          cta: { kind: "none" },
        },
      };
      this.chunk(packet, [
        { actionId, cwd, action, kind: "action_started", phases: ["commit", "push"] },
        { actionId, cwd, action, kind: "phase_started", phase: "commit", label: "Committing" },
        { actionId, cwd, action, kind: "action_finished", result },
      ]);
      return this.reply(packet, { _tag: "Success", value: undefined });
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    record({ envId: this.envId, event: "socket.close" });
    this.dispatchEvent(new Event("close"));
  }
};
