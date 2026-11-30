// Read-only project file explorer (projects.listEntries / projects.readFile) and
// Git working-tree status & quick actions (vcs.refreshStatus / vcs.pull / git.runStackedAction),
// matching first-party T3 Code contracts while keeping raw host filesystem paths on the backend.
import { createHash, randomUUID } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";
import { safeWebUrl } from "./pull-requests.mjs";

export const workspaceToolsLimits = {
  pathMaxLength: 1024,
  entriesMax: 500,
  fileMaxBytes: 128 * 1024,
  fileMaxLines: 2000,
  gitFilesMax: 100,
  commitMessageMax: 4000,
  branchMax: 200,
  textMax: 300,
};

const STACKED_ACTIONS = new Set([
  "commit",
  "push",
  "create_pr",
  "commit_push",
  "commit_push_pr",
]);

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const WINDOWS_DRIVE = /^[a-zA-Z]:/;

function trimmed(value, max) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function nonNegInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function posInt(value) {
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

// Strict relative path validation: rejects NUL/control chars, backslashes, drive prefixes,
// leading slashes, empty segments, "." and ".." traversal segments.
export function validateDirectoryPath(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw !== "string")
    throw new Error("Directory path must be text.");
  if (raw.length > workspaceToolsLimits.pathMaxLength)
    throw new Error("Directory path is too long.");
  if (CONTROL_CHARS.test(raw) || raw.includes("\\") || WINDOWS_DRIVE.test(raw) || raw.startsWith("/"))
    throw new Error("Invalid directory path.");
  const stripped = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  if (!stripped) throw new Error("Invalid directory path.");
  const parts = stripped.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..")
      throw new Error("Invalid directory path.");
  }
  return parts.join("/");
}

export function validateRelativePath(raw) {
  if (typeof raw !== "string" || !raw)
    throw new Error("Select a file path.");
  if (raw.length > workspaceToolsLimits.pathMaxLength)
    throw new Error("File path is too long.");
  if (
    CONTROL_CHARS.test(raw) ||
    raw.includes("\\") ||
    WINDOWS_DRIVE.test(raw) ||
    raw.startsWith("/") ||
    raw.endsWith("/")
  )
    throw new Error("Invalid file path.");
  const parts = raw.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..")
      throw new Error("Invalid file path.");
  }
  return parts.join("/");
}

// Redact any raw workspace path or absolute host path before surfacing messages to the UI.
export function sanitizeMessage(raw, cwd = "") {
  if (typeof raw !== "string") return "";
  let text = raw.replace(CONTROL_CHARS, " ").trim();
  if (!text) return "";
  if (cwd) {
    text = text.split(cwd).join("<workspace>");
  }
  // Redact Unix and Windows absolute host paths so host usernames/directories never reach the page.
  text = text
    .replace(/(?:\/[A-Za-z0-9._~-]+){2,}\/?/g, "<path>")
    .replace(/[A-Za-z]:\\[^\s'"]+/g, "<path>");
  if (text.length > workspaceToolsLimits.textMax) {
    text = text.slice(0, workspaceToolsLimits.textMax - 1) + "…";
  }
  return text;
}

function normalizeEntryPath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const cleaned = rawPath.replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned.length > workspaceToolsLimits.pathMaxLength) return null;
  if (CONTROL_CHARS.test(cleaned) || cleaned.includes("\\") || WINDOWS_DRIVE.test(cleaned))
    return null;
  const parts = cleaned.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") return null;
  }
  return parts.join("/");
}

function boundTextContent(text) {
  const source = typeof text === "string" ? text : "";
  const lines = source.split("\n");
  let truncated = false;
  let keptLines = lines;
  if (lines.length > workspaceToolsLimits.fileMaxLines) {
    keptLines = lines.slice(0, workspaceToolsLimits.fileMaxLines);
    truncated = true;
  }
  let joined = keptLines.join("\n");
  if (Buffer.byteLength(joined, "utf8") > workspaceToolsLimits.fileMaxBytes) {
    // Slice cleanly on UTF-8 boundary.
    const buf = Buffer.from(joined, "utf8");
    let end = workspaceToolsLimits.fileMaxBytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
    joined = buf.subarray(0, end).toString("utf8");
    truncated = true;
  }
  return { contents: joined, truncated };
}

function normalizeGitFileStatus(raw) {
  if (typeof raw !== "string") return "modified";
  const s = raw.trim().toLowerCase();
  if (!s) return "modified";
  if (s === "a" || s === "added" || s === "new") return "added";
  if (s === "d" || s === "deleted" || s === "removed") return "deleted";
  if (s === "r" || s === "renamed") return "renamed";
  if (s === "c" || s === "copied") return "copied";
  if (s === "?" || s === "??" || s === "untracked") return "untracked";
  if (s === "u" || s === "unmerged" || s === "conflicted") return "conflicted";
  if (s === "staged") return "staged";
  return "modified";
}

// Normalize T3's VcsRefreshStatusResult into display-safe fields. Never includes cwd or workingTree.rootPath.
export function normalizeGitStatus(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      isRepo: false,
      branch: null,
      upstream: null,
      hasUpstream: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      aheadCount: 0,
      behindCount: 0,
      hasChanges: false,
      changedFilesCount: 0,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      insertions: 0,
      deletions: 0,
      files: [],
      filesTruncated: false,
    };
  }
  const isRepo = Boolean(raw.isRepo);
  const branch = trimmed(raw.refName ?? raw.branch, workspaceToolsLimits.branchMax);
  const hasUpstream = Boolean(raw.hasUpstream || raw.upstream || raw.upstreamRef);
  const upstream = trimmed(raw.upstream ?? raw.upstreamRef, workspaceToolsLimits.branchMax);
  const hasPrimaryRemote = Boolean(raw.hasPrimaryRemote);
  const isDefaultRef = Boolean(raw.isDefaultRef);
  const aheadCount = nonNegInt(raw.aheadCount) ?? 0;
  const behindCount = nonNegInt(raw.behindCount) ?? 0;

  const rawFiles = Array.isArray(raw.workingTree?.files)
    ? raw.workingTree.files
    : Array.isArray(raw.files)
      ? raw.files
      : [];
  const validFiles = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== "object") continue;
    const path = normalizeEntryPath(item.path);
    if (!path) continue;
    const status = normalizeGitFileStatus(item.status);
    validFiles.push({
      path,
      status,
      additions: nonNegInt(item.additions ?? item.insertions) ?? 0,
      deletions: nonNegInt(item.deletions) ?? 0,
      ...(item.staged === true ? { staged: true } : {}),
      ...(item.unstaged === true ? { unstaged: true } : {}),
      ...(item.untracked === true ? { untracked: true } : {}),
    });
  }
  const boundedFiles = validFiles
    .slice(0, workspaceToolsLimits.gitFilesMax)
    .map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions }));
  const filesTruncated = validFiles.length > boundedFiles.length;
  const changedFilesCount = nonNegInt(raw.changedFilesCount) ?? validFiles.length;
  const stagedCount =
    nonNegInt(raw.stagedCount) ??
    validFiles.filter((f) => f.staged === true || f.status === "staged").length;
  const untrackedCount =
    nonNegInt(raw.untrackedCount) ??
    validFiles.filter((f) => f.untracked === true || f.status === "untracked").length;
  const unstagedCount =
    nonNegInt(raw.unstagedCount) ??
    validFiles.filter(
      (f) => f.unstaged === true || (!f.staged && f.status !== "staged" && f.status !== "untracked"),
    ).length;

  const insertions =
    nonNegInt(raw.workingTree?.insertions) ??
    validFiles.reduce((total, f) => total + f.additions, 0);
  const deletions =
    nonNegInt(raw.workingTree?.deletions) ??
    validFiles.reduce((total, f) => total + f.deletions, 0);
  const hasChanges = Boolean(
    raw.hasWorkingTreeChanges ?? raw.hasChanges ?? changedFilesCount > 0,
  );

  return {
    isRepo,
    branch,
    upstream,
    hasUpstream,
    hasPrimaryRemote,
    isDefaultRef,
    aheadCount,
    behindCount,
    hasChanges,
    changedFilesCount,
    stagedCount,
    unstagedCount,
    untrackedCount,
    insertions,
    deletions,
    files: boundedFiles,
    filesTruncated,
  };
}

function normalizeStackedResult(raw, action, cwd) {
  if (!raw || typeof raw !== "object") {
    return { action, summary: "Git action completed." };
  }
  const commit = raw.commit && typeof raw.commit === "object"
    ? {
        status: trimmed(raw.commit.status, 60),
        commitSha: trimmed(raw.commit.commitSha, 64),
        subject: trimmed(raw.commit.subject, workspaceToolsLimits.textMax),
      }
    : null;
  const push = raw.push && typeof raw.push === "object"
    ? {
        status: trimmed(raw.push.status, 60),
        branch: trimmed(raw.push.branch, workspaceToolsLimits.branchMax),
        upstreamBranch: trimmed(raw.push.upstreamBranch, workspaceToolsLimits.branchMax),
        setUpstream: Boolean(raw.push.setUpstream),
      }
    : null;
  const pr = raw.pr && typeof raw.pr === "object"
    ? {
        status: trimmed(raw.pr.status, 60),
        url: safeWebUrl(raw.pr.url),
        number: posInt(raw.pr.number),
        baseBranch: trimmed(raw.pr.baseBranch, workspaceToolsLimits.branchMax),
        headBranch: trimmed(raw.pr.headBranch, workspaceToolsLimits.branchMax),
        title: trimmed(raw.pr.title, workspaceToolsLimits.textMax),
      }
    : null;
  const branch = raw.branch && typeof raw.branch === "object"
    ? {
        status: trimmed(raw.branch.status, 60),
        name: trimmed(raw.branch.name, workspaceToolsLimits.branchMax),
      }
    : null;
  const toastTitle = raw.toast?.title ? sanitizeMessage(raw.toast.title, cwd) : "";
  const toastDesc = raw.toast?.description ? sanitizeMessage(raw.toast.description, cwd) : "";
  const summaryParts = [toastTitle, toastDesc].filter(Boolean);
  let summary = summaryParts.join(" — ");
  if (!summary) {
    const bits = [];
    if (commit?.status === "created") bits.push("Committed" + (commit.subject ? ": " + commit.subject : ""));
    else if (commit?.status === "skipped_no_changes") bits.push("No changes to commit");
    if (push?.status === "pushed") bits.push("Pushed" + (push.branch ? " " + push.branch : ""));
    else if (push?.status === "skipped_up_to_date") bits.push("Already up to date");
    if (pr?.status === "created") bits.push("Created PR" + (pr.number ? " #" + pr.number : ""));
    else if (pr?.status === "opened_existing") bits.push("PR" + (pr.number ? " #" + pr.number : "") + " updated");
    summary = bits.join(". ") || "Git action completed.";
  }
  return {
    action: STACKED_ACTIONS.has(raw.action) ? raw.action : action,
    ...(branch ? { branch } : {}),
    ...(commit ? { commit } : {}),
    ...(push ? { push } : {}),
    ...(pr ? { pr } : {}),
    summary,
  };
}

const GIT_REASON_MESSAGES = {
  authentication_failed: "Git authentication failed on the host.",
  branch_already_exists: "That branch already exists.",
  branch_checked_out_in_worktree: "That branch is checked out in another worktree.",
  config_locked: "Git configuration is locked by another process.",
  host_key_unverified: "SSH host key verification failed.",
  not_a_repository: "This folder is not a Git repository.",
  push_rejected_by_remote: "Push was rejected by the remote.",
  push_rejected_non_fast_forward: "Push rejected (non-fast-forward). Pull latest changes first.",
  ref_name_conflict: "Git branch name conflict.",
  ref_not_found: "Git ref not found.",
  remote_unreachable: "Remote repository is unreachable.",
  tag_would_be_clobbered: "Tag would be overwritten.",
};

function formatGitError(err, cwd, fallback) {
  if (err?.reason && GIT_REASON_MESSAGES[err.reason]) {
    return GIT_REASON_MESSAGES[err.reason];
  }
  const detail = sanitizeMessage(err?.detail || err?.serverMessage || err?.reason || "", cwd);
  if (detail && !/^T3 declined /.test(detail)) return detail;
  return fallback;
}

export function makeWorkspaceTools({ scoped, connect, projection, authorizedThread }) {
  const actionInFlight = new Map();

  async function resolveCwd(e, threadId) {
    const shell = e.shell.get(threadId);
    const row = e.rows.get(threadId);
    const shellWt = typeof shell?.worktreePath === "string" ? shell.worktreePath.trim() : "";
    if (shellWt) return { cwd: shellWt, projectId: shell?.projectId ?? row?.projectId ?? null };

    const shellProjectId = shell?.projectId ?? row?.projectId ?? null;
    const shellProject = shellProjectId ? e.projects.get(shellProjectId) : null;
    const shellRoot = typeof shellProject?.workspaceRoot === "string" ? shellProject.workspaceRoot.trim() : "";
    if (shellRoot) return { cwd: shellRoot, projectId: shellProjectId };

    // Fallback to thread projection if shell hasn't hydrated worktreePath/projectId yet.
    const snap = await projection(e, threadId);
    const thread = snap?.projection?.thread;
    const projWt = typeof thread?.worktreePath === "string" ? thread.worktreePath.trim() : "";
    if (projWt) return { cwd: projWt, projectId: thread?.projectId ?? shellProjectId };
    const projectId = thread?.projectId ?? shellProjectId;
    const project = projectId ? e.projects.get(projectId) : null;
    const root = typeof project?.workspaceRoot === "string" ? project.workspaceRoot.trim() : "";
    if (root) return { cwd: root, projectId };

    throw new Error("This thread has no workspace folder.");
  }

  async function list(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId))
      throw new Error("Select an available thread.");
    const directoryPath = validateDirectoryPath(a.directoryPath);
    const sock = await connect(e);
    const { cwd } = await resolveCwd(e, a.threadId);
    let raw;
    try {
      raw = await sock.call(
        "projects.listEntries",
        directoryPath ? { cwd, directoryPath } : { cwd },
        { timeoutMs: 20000 },
      );
    } catch (err) {
      if (err instanceof ConnectionLost)
        throw new Error("The connection to T3 was interrupted. Try again.");
      if (err instanceof Rejected) {
        if (err.failure === "workspace_root_not_found" || err.failure === "workspace_root_not_directory")
          throw new Error("Workspace folder is unavailable on the host.");
        throw new Error("Could not list project files.");
      }
      throw err;
    }
    const rawEntries = Array.isArray(raw?.entries) ? raw.entries : [];
    const normalized = [];
    for (const entry of rawEntries) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.kind !== "file" && entry.kind !== "directory") continue;
      const entryPath = normalizeEntryPath(entry.path);
      if (!entryPath) continue;
      const slash = entryPath.lastIndexOf("/");
      const name = slash >= 0 ? entryPath.slice(slash + 1) : entryPath;
      normalized.push({
        path: entryPath,
        name,
        kind: entry.kind,
        ...(entry.ignored ? { ignored: true } : {}),
      });
    }
    normalized.sort((x, y) => {
      if (x.kind !== y.kind) return x.kind === "directory" ? -1 : 1;
      const cmp = x.name.localeCompare(y.name, undefined, { sensitivity: "base", numeric: true });
      return cmp !== 0 ? cmp : x.path.localeCompare(y.path);
    });
    const bounded = normalized.slice(0, workspaceToolsLimits.entriesMax);
    return {
      directoryPath,
      entries: bounded,
      truncated: Boolean(raw?.truncated) || normalized.length > bounded.length,
    };
  }

  async function read(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId))
      throw new Error("Select an available thread.");
    const relativePath = validateRelativePath(a.relativePath);
    const sock = await connect(e);
    const { cwd } = await resolveCwd(e, a.threadId);
    let raw;
    try {
      raw = await sock.call(
        "projects.readFile",
        { cwd, relativePath, allowMissing: true },
        { timeoutMs: 20000 },
      );
    } catch (err) {
      if (err instanceof ConnectionLost)
        throw new Error("The connection to T3 was interrupted. Try again.");
      if (err instanceof Rejected) {
        const msg = `${err.failure || ""} ${err.serverMessage || ""} ${err.message || ""}`;
        if (err.failure === "binary_file" || /binary_file|binary file/i.test(msg)) {
          return {
            relativePath,
            contents: "",
            byteLength: 0,
            truncated: false,
            binary: true,
          };
        }
        if (err.failure === "path_not_file")
          throw new Error("Selected entry is not a readable file.");
        if (
          err.failure === "workspace_path_outside_root" ||
          err.failure === "resolved_path_outside_root"
        )
          throw new Error("File path must stay inside the project workspace.");
        throw new Error("Could not read file.");
      }
      throw err;
    }
    if (!raw || typeof raw !== "object")
      throw new Error("T3 returned an unexpected file response.");
    if (raw.exists === false)
      throw new Error("File not found in workspace.");
    const byteLength = nonNegInt(raw.byteLength) ?? Buffer.byteLength(String(raw.contents ?? ""), "utf8");
    const rawText = typeof raw.contents === "string" ? raw.contents : "";
    if (rawText.includes("\0")) {
      return {
        relativePath,
        contents: "",
        byteLength,
        truncated: false,
        binary: true,
      };
    }
    const { contents, truncated } = boundTextContent(rawText);
    return {
      relativePath,
      contents,
      byteLength,
      truncated: Boolean(raw.truncated) || truncated,
      binary: false,
    };
  }

  async function fetchGitStatus(sock, cwd) {
    const raw = await sock.call("vcs.refreshStatus", { cwd }, { timeoutMs: 25000 });
    return normalizeGitStatus(raw);
  }

  async function gitStatus(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId))
      throw new Error("Select an available thread.");
    const sock = await connect(e);
    const { cwd } = await resolveCwd(e, a.threadId);
    try {
      return await fetchGitStatus(sock, cwd);
    } catch (err) {
      if (err instanceof ConnectionLost)
        throw new Error("The connection to T3 was interrupted. Try again.");
      if (err instanceof Rejected) {
        if (err.reason === "not_a_repository") return normalizeGitStatus({ isRepo: false });
        throw new Error(formatGitError(err, cwd, "Could not read Git status."));
      }
      throw err;
    }
  }

  async function gitPull(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    authorizedThread(e, a.threadId);
    const sock = await connect(e);
    authorizedThread(e, a.threadId);
    const { cwd } = await resolveCwd(e, a.threadId);
    let raw;
    try {
      raw = await sock.call("vcs.pull", { cwd }, { timeoutMs: 60000 });
    } catch (err) {
      if (err instanceof ConnectionLost) {
        return {
          status: "rejected",
          error: "The connection to T3 was interrupted while pulling. Refresh status before retrying.",
        };
      }
      if (err instanceof Rejected) {
        return {
          status: "rejected",
          error: formatGitError(err, cwd, "Pull failed."),
        };
      }
      throw err;
    }
    let git = null;
    try {
      git = await fetchGitStatus(sock, cwd);
    } catch {}
    const refName = trimmed(raw?.refName, workspaceToolsLimits.branchMax);
    const upToDate = raw?.status === "skipped_up_to_date";
    const summary = upToDate
      ? "Already up to date."
      : "Pulled latest changes" + (refName ? " on " + refName : "") + ".";
    return {
      status: "pulled",
      pullStatus: upToDate ? "skipped_up_to_date" : "pulled",
      summary,
      git,
    };
  }

  function gitAction(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    authorizedThread(e, a.threadId);
    const action = typeof a.action === "string" ? a.action.trim() : "";
    if (!STACKED_ACTIONS.has(action))
      throw new Error("Choose a valid Git action.");
    let commitMessage = "";
    if (a.commitMessage !== undefined && a.commitMessage !== null) {
      if (typeof a.commitMessage !== "string")
        throw new Error("Commit message must be text.");
      commitMessage = a.commitMessage.trim();
      if (commitMessage.length > workspaceToolsLimits.commitMessageMax)
        throw new Error("Commit message is too long.");
    }
    const featureBranch = typeof a.featureBranch === "boolean" ? a.featureBranch : undefined;
    const clientKey =
      typeof a.clientId === "string" && a.clientId.trim()
        ? a.clientId.trim().slice(0, 128)
        : randomUUID();
    const actionId =
      "edge-git-" +
      createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, action, commitMessage, featureBranch ?? null, clientKey]))
        .digest("hex")
        .slice(0, 32);

    if (actionInFlight.has(actionId)) return actionInFlight.get(actionId);

    const operation = (async () => {
      const sock = await connect(e);
      authorizedThread(e, a.threadId);
      const { cwd, projectId } = await resolveCwd(e, a.threadId);
      const payload = {
        actionId,
        cwd,
        action,
        ...(commitMessage ? { commitMessage } : {}),
        ...(featureBranch !== undefined ? { featureBranch } : {}),
        threadId: a.threadId,
        ...(projectId ? { projectId } : {}),
      };
      let rawResult = null;
      try {
        const { value, chunks } = await sock.collect("git.runStackedAction", payload, {
          timeoutMs: 60000,
        });
        if (chunks.length) {
          const failed = chunks.find((ev) => ev?.kind === "action_failed");
          if (failed) {
            return {
              status: "rejected",
              error: sanitizeMessage(failed.message, cwd) || "Git action failed.",
            };
          }
          const finished = [...chunks].reverse().find((ev) => ev?.kind === "action_finished");
          rawResult = finished?.result ?? value ?? null;
        } else {
          rawResult = value ?? null;
        }
      } catch (err) {
        if (err instanceof ConnectionLost) {
          return {
            status: "rejected",
            error: "The connection to T3 was interrupted. Refresh Git status before retrying.",
          };
        }
        if (err instanceof Rejected) {
          return {
            status: "rejected",
            error: formatGitError(err, cwd, "Git action failed."),
          };
        }
        throw err;
      }
      let git = null;
      try {
        git = await fetchGitStatus(sock, cwd);
      } catch {}
      return {
        status: "ok",
        result: normalizeStackedResult(rawResult, action, cwd),
        git,
      };
    })();

    actionInFlight.set(actionId, operation);
    return operation.finally(() => actionInFlight.delete(actionId));
  }

  return { list, read, gitStatus, gitPull, gitAction };
}
