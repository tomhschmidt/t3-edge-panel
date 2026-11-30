// Git branch/worktree indicators, linked pull requests, live CI checks, PR watching,
// and linked issues, matching T3 Code's OrchestrationV2ThreadShell and PR RPCs.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

export const prLimits = {
  pullRequests: 20,
  issues: 20,
  checks: 100,
  branch: 200,
  title: 300,
  text: 240,
  key: 200,
};

const PR_STATES = new Set(["open", "closed", "merged"]);
const CHECKS_STATES = new Set(["passing", "failing", "pending"]);
const REVIEW_DECISIONS = new Set(["approved", "changes-requested", "review-required"]);
const MERGEABILITIES = new Set(["mergeable", "conflicting", "unknown"]);
const WATCH_UNTIL = new Set(["checks", "merged"]);
const CHECK_STATUSES = new Set([
  "pending",
  "action-required",
  "success",
  "failure",
  "skipped",
  "neutral",
  "cancelled",
]);

function trimmed(value, max) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function posInt(value) {
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function nonNegInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// Only allow http/https URLs without embedded credentials to leave the backend.
export function safeWebUrl(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 2048) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password)
    return null;
  return u.href;
}

function hostFromUrl(url) {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

function prIdentityKey(host, repository, number) {
  return `${String(host || "").toLowerCase()}\0${String(repository || "").toLowerCase()}\0${number}`;
}

function normalizeStack(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.layers)) return null;
  const layers = [];
  for (const layer of raw.layers) {
    if (!layer || typeof layer !== "object") continue;
    const number = posInt(layer.number);
    if (!number) continue;
    layers.push({
      number,
      headBranch: trimmed(layer.headBranch, prLimits.branch),
      state: PR_STATES.has(layer.state) ? layer.state : null,
    });
    if (layers.length >= prLimits.pullRequests) break;
  }
  if (!layers.length) return null;
  return {
    number: posInt(raw.number),
    base: trimmed(raw.base, prLimits.branch),
    url: safeWebUrl(raw.url),
    layers,
  };
}

function normalizePullRequest(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.source === "stack-dismissed") return null;
  const repository = trimmed(raw.repository, prLimits.key);
  const number = posInt(raw.number);
  if (!repository || !number) return null;
  const url = safeWebUrl(raw.url);
  const host = trimmed(raw.host, prLimits.key) ?? hostFromUrl(url);
  const snap = raw.snapshot && typeof raw.snapshot === "object" ? raw.snapshot : null;
  const state = PR_STATES.has(snap?.state)
    ? snap.state
    : PR_STATES.has(raw.state)
      ? raw.state
      : null;
  const checksState = CHECKS_STATES.has(snap?.checksState)
    ? snap.checksState
    : CHECKS_STATES.has(raw.checksState)
      ? raw.checksState
      : null;
  const reviewDecision = REVIEW_DECISIONS.has(snap?.reviewDecision)
    ? snap.reviewDecision
    : REVIEW_DECISIONS.has(raw.reviewDecision)
      ? raw.reviewDecision
      : null;
  const mergeability = MERGEABILITIES.has(snap?.mergeability)
    ? snap.mergeability
    : MERGEABILITIES.has(raw.mergeability)
      ? raw.mergeability
      : null;
  const watch = raw.watch && typeof raw.watch === "object" ? raw.watch : null;
  const watching = Boolean(watch);
  // T3 stores watch.until only when "merged"; absence on an active watch means "checks".
  const watchUntil = watching ? (watch.until === "merged" ? "merged" : "checks") : null;
  return {
    host,
    repository,
    number,
    url,
    title: trimmed(snap?.title ?? raw.title, prLimits.title),
    state,
    isDraft: Boolean(snap?.isDraft ?? raw.isDraft),
    headBranch: trimmed(snap?.headBranch ?? raw.headBranch, prLimits.branch),
    baseBranch: trimmed(snap?.baseBranch ?? raw.baseBranch, prLimits.branch),
    checksState,
    reviewDecision,
    mergeability,
    rebaseRequired: Boolean(snap?.rebaseRequired ?? raw.rebaseRequired),
    additions: nonNegInt(snap?.additions ?? raw.additions),
    deletions: nonNegInt(snap?.deletions ?? raw.deletions),
    changedFiles: nonNegInt(snap?.changedFiles ?? raw.changedFiles),
    watching,
    watchUntil,
    stack: normalizeStack(raw.stack),
  };
}

function normalizePullRequests(t) {
  if (!t || typeof t !== "object") return [];
  const hasPrimary = Array.isArray(t.pullRequests) && t.pullRequests.length > 0;
  const rawList = hasPrimary
    ? t.pullRequests
    : [t.linkedPullRequest, t.branchPullRequest].filter(Boolean);
  const seen = new Set();
  const list = [];
  for (const raw of rawList) {
    const item = normalizePullRequest(raw);
    if (!item) continue;
    const key = prIdentityKey(item.host, item.repository, item.number);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(item);
    if (list.length >= prLimits.pullRequests) break;
  }
  return list;
}

function normalizeIssues(t) {
  if (!t || !Array.isArray(t.issues)) return [];
  const seen = new Set();
  const list = [];
  for (const raw of t.issues) {
    if (!raw || typeof raw !== "object") continue;
    const displayKey = trimmed(raw.displayKey ?? raw.key, 80);
    if (!displayKey) continue;
    const tracker = trimmed(raw.tracker, 40);
    const url = safeWebUrl(raw.url);
    const dedupe = `${(tracker ?? "").toLowerCase()}\0${displayKey.toLowerCase()}\0${url ?? ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    list.push({
      displayKey,
      title: trimmed(raw.title, prLimits.title),
      url,
      tracker,
    });
    if (list.length >= prLimits.issues) break;
  }
  return list;
}

// Display-safe git, pull request, and issue metadata for thread rows.
// Raw filesystem worktreePath is never exposed to the UI.
export function threadGitSummary(t) {
  const branch = trimmed(t?.branch, prLimits.branch);
  const isWorktree = Boolean(
    typeof t?.worktreePath === "string" ? t.worktreePath.trim() : t?.worktreePath,
  );
  return {
    branch,
    isWorktree,
    pullRequests: normalizePullRequests(t),
    issues: normalizeIssues(t),
  };
}

function findLinkedPullRequest(thread, query) {
  const list = normalizePullRequests(thread);
  const repoLower = query.repository.toLowerCase();
  const hostLower = query.host ? query.host.toLowerCase() : null;
  return (
    list.find(
      (pr) =>
        pr.number === query.number &&
        pr.repository.toLowerCase() === repoLower &&
        (!hostLower || !pr.host || pr.host.toLowerCase() === hostLower),
    ) ?? null
  );
}

function parsePullRequestArgs(a) {
  const repository = trimmed(a?.repository, prLimits.key);
  const number = posInt(a?.number);
  const host = trimmed(a?.host, prLimits.key);
  if (!repository || !number)
    throw new Error("Select a valid pull request.");
  return { host, repository, number };
}

function normalizeCheck(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = trimmed(raw.name, prLimits.text);
  if (!name) return null;
  const status = CHECK_STATUSES.has(raw.status) ? raw.status : "pending";
  return {
    name,
    status,
    conclusion: trimmed(raw.conclusion, 60),
    description: trimmed(raw.description, prLimits.text),
    url: safeWebUrl(raw.url),
    required: Boolean(raw.required),
    placeholder: Boolean(raw.placeholder),
  };
}

// Mirrors T3 server's check aggregation: failure/cancelled -> failing,
// pending/action-required -> pending, other non-placeholder -> passing.
function deriveChecksState(checks, fallback) {
  let failing = 0;
  let pending = 0;
  let passing = 0;
  for (const check of checks) {
    if (check.placeholder) continue;
    if (check.status === "failure" || check.status === "cancelled") failing++;
    else if (check.status === "pending" || check.status === "action-required") pending++;
    else passing++;
  }
  if (failing > 0) return "failing";
  if (pending > 0) return "pending";
  if (passing > 0) return "passing";
  return fallback ?? null;
}

function isUnsupportedChecksError(err) {
  if (!(err instanceof Rejected)) return false;
  const msg = String(err.message || "");
  const reason = String(err.reason || "");
  return /RpcNotFound|MethodNotFound|UnknownMethod|NotImplemented|Unsupported|PullRequestUnavailableError|not found|unknown method/i.test(
    msg + " " + reason,
  );
}

function reasonText(err) {
  const reason = typeof err?.reason === "string" ? err.reason.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

export function makePullRequestOperations({
  scoped,
  connect,
  projection,
  authorizedThread,
  applyThread,
}) {
  const watchInFlight = new Map();

  async function checks(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId))
      throw new Error("Select an available thread.");
    const query = parsePullRequestArgs(a);
    const shell = e.shell.get(a.threadId);
    const row = e.rows.get(a.threadId);
    const linked =
      (shell ? findLinkedPullRequest(shell, query) : null) ??
      (Array.isArray(row?.pullRequests)
        ? row.pullRequests.find(
            (pr) =>
              pr.number === query.number &&
              pr.repository.toLowerCase() === query.repository.toLowerCase() &&
              (!query.host || !pr.host || pr.host.toLowerCase() === query.host.toLowerCase()),
          ) ?? null
        : null);
    if (!linked)
      throw new Error("This pull request is not linked to the selected thread.");

    const projectId = shell?.projectId ?? row?.projectId;
    if (typeof projectId !== "string" || !projectId)
      throw new Error("This thread has no project for pull request checks.");

    const host = query.host ?? linked.host;
    const payload = {
      projectId,
      ...(host ? { host } : {}),
      repository: linked.repository,
      number: linked.number,
    };

    const sock = await connect(e);
    let rawResult;
    try {
      rawResult = await sock.call("pullRequests.checks", payload);
    } catch (err) {
      if (err instanceof ConnectionLost)
        throw new Error("The connection to T3 was interrupted. Try again.");
      if (isUnsupportedChecksError(err)) {
        return {
          supported: false,
          state: linked.state,
          checksState: linked.checksState,
          observedAt: null,
          workflowApprovalsRequired: 0,
          checks: [],
          totalChecks: 0,
          truncated: false,
          summary: null,
        };
      }
      if (err instanceof Rejected) {
        const reason = reasonText(err);
        throw new Error(reason || "Failed to load pull request checks.");
      }
      throw err;
    }

    // Legacy linkedPullRequest / branchPullRequest records lack a snapshot;
    // optionally read pullRequests.detail (best effort) when key metadata is absent.
    let summary = null;
    if (linked.title === null || linked.headBranch === null || linked.state === null) {
      try {
        const detail = await sock.call("pullRequests.detail", payload);
        if (detail && typeof detail === "object") {
          summary = {
            title: trimmed(detail.title, prLimits.title),
            state: PR_STATES.has(detail.state) ? detail.state : linked.state,
            isDraft: Boolean(detail.isDraft),
            headBranch: trimmed(detail.headBranch, prLimits.branch),
            baseBranch: trimmed(detail.baseBranch, prLimits.branch),
            mergeability: MERGEABILITIES.has(detail.mergeability) ? detail.mergeability : linked.mergeability,
            rebaseRequired: Boolean(detail.rebaseRequired),
            additions: nonNegInt(detail.additions),
            deletions: nonNegInt(detail.deletions),
            changedFiles: nonNegInt(detail.changedFiles),
            reviewDecision: REVIEW_DECISIONS.has(detail.reviewDecision)
              ? detail.reviewDecision
              : linked.reviewDecision,
            url: safeWebUrl(detail.url) ?? linked.url,
          };
        }
      } catch {
        // Detail enrichment is optional; checks still succeed without it.
      }
    }

    if (!rawResult || typeof rawResult !== "object") {
      return {
        supported: true,
        unavailable: true,
        state: summary?.state ?? linked.state,
        checksState: linked.checksState,
        observedAt: null,
        workflowApprovalsRequired: 0,
        checks: [],
        totalChecks: 0,
        truncated: false,
        summary,
      };
    }

    const rawChecks = Array.isArray(rawResult.checks) ? rawResult.checks : [];
    const normalized = [];
    let validCount = 0;
    for (const item of rawChecks) {
      const c = normalizeCheck(item);
      if (!c) continue;
      validCount++;
      if (normalized.length < prLimits.checks) normalized.push(c);
    }

    const state = PR_STATES.has(rawResult.state)
      ? rawResult.state
      : summary?.state ?? linked.state;

    return {
      supported: true,
      state,
      checksState: deriveChecksState(normalized, linked.checksState),
      observedAt:
        typeof rawResult.observedAt === "number" && Number.isFinite(rawResult.observedAt)
          ? rawResult.observedAt
          : null,
      workflowApprovalsRequired: nonNegInt(rawResult.workflowApprovalsRequired) ?? 0,
      checks: normalized,
      totalChecks: validCount,
      truncated: validCount > normalized.length,
      summary,
    };
  }

  function watch(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    const query = parsePullRequestArgs(a);
    if (typeof a.watching !== "boolean")
      throw new Error("Specify whether to watch or unwatch this pull request.");
    const until = a.until === undefined || a.until === null ? undefined : String(a.until);
    if (until !== undefined && !WATCH_UNTIL.has(until))
      throw new Error("Choose a valid pull request watch mode.");
    authorizedThread(e, a.threadId);

    const flightKey = JSON.stringify([
      e.id,
      a.threadId,
      (query.host ?? "").toLowerCase(),
      query.repository.toLowerCase(),
      query.number,
      a.watching,
      until ?? null,
    ]);
    if (watchInFlight.has(flightKey)) return watchInFlight.get(flightKey);

    const operation = (async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const thread = before.thread;
      const linked = findLinkedPullRequest(thread, query);
      if (!linked)
        throw new Error("This pull request is not linked to the selected thread.");
      const host = query.host ?? linked.host;
      if (!host)
        throw new Error("This pull request has no host to watch.");

      const alreadyMatches = a.watching
        ? linked.watching && (!until || linked.watchUntil === until)
        : !linked.watching;
      if (alreadyMatches) {
        applyThread(e, a.threadId, thread);
        return {
          status: "updated",
          watching: linked.watching,
          watchUntil: linked.watchUntil,
        };
      }

      const commandId =
        "edge-pr-watch-" +
        createHash("sha256")
          .update(
            JSON.stringify([
              e.id,
              a.threadId,
              host.toLowerCase(),
              linked.repository.toLowerCase(),
              linked.number,
              a.watching,
              until ?? null,
              linked.watching,
              linked.watchUntil,
            ]),
          )
          .digest("hex");

      const cmd = {
        type: "thread.pull-request.watch",
        commandId,
        threadId: a.threadId,
        host,
        repository: linked.repository,
        number: linked.number,
        watching: a.watching,
        ...(a.watching && until ? { until } : {}),
        ...(a.watching && linked.checksState === "pending" ? { checksPending: true } : {}),
        ...(a.watching && linked.url ? { link: { url: linked.url, source: "manual" } } : {}),
      };

      const checkLanded = (th) => {
        if (!th) return null;
        const pr = findLinkedPullRequest(th, {
          host,
          repository: linked.repository,
          number: linked.number,
        });
        if (!pr) return null;
        const ok = a.watching
          ? pr.watching && (!until || pr.watchUntil === until)
          : !pr.watching;
        return ok ? pr : null;
      };

      const reread = async () => {
        try {
          const th = (await projection(e, a.threadId)).projection.thread;
          const matched = checkLanded(th);
          if (matched) applyThread(e, a.threadId, th);
          return matched;
        } catch {
          return null;
        }
      };

      try {
        await sock.call("orchestration.dispatchCommand", cmd);
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        const reconciled = await reread();
        if (reconciled) {
          return {
            status: "updated",
            watching: reconciled.watching,
            watchUntil: reconciled.watchUntil,
          };
        }
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          const prefix = a.watching
            ? "Failed to watch pull request."
            : "Failed to unwatch pull request.";
          return { status: "rejected", error: prefix + (reason ? " " + reason : "") };
        }
        return { status: "unknown" };
      }

      const after = await reread();
      return {
        status: "updated",
        watching: after ? after.watching : a.watching,
        watchUntil: after ? after.watchUntil : a.watching ? (until ?? "checks") : null,
      };
    })();

    watchInFlight.set(flightKey, operation);
    return operation.finally(() => watchInFlight.delete(flightKey));
  }

  return { checks, watch };
}
