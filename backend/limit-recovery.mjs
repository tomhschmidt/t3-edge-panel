// Usage-limit recovery and run failures, as in T3 0.1.13.
// The shell reports why the latest run stopped in lastError, lastErrorClass, lastErrorCode and
// usageLimitResetAt, and the recovery chosen for it in limitRecovery
// (packages/contracts/src/orchestrationV2.ts:451-473, 2462-2491). A thread is usage-limited while
// its runtime status is "failed" with lastErrorClass "usage_limit"
// (packages/client-runtime/src/state/models.ts:276-297; apps/mobile/src/features/threads/threadListV2.ts:297).
// Recovery changes are thread.metadata.update with a limitRecovery update
// (orchestrationV2.ts:3501-3518; packages/client-runtime/src/operations/commands.ts:727-745), checked
// here the way T3's server checks them (apps/server/src/orchestration-v2/Orchestrator.ts:5005-5042).
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

// packages/shared/src/usageLimits.ts:107-110. Older servers report these ChatGPT limits as provider errors.
const chatGptCodes = {
  subscription_sharing_usage_limit_exceeded: "usage",
  subscription_sharing_workplace_individual_usage_limit_exceeded: "workspace",
};

const time = (value) => (typeof value === "string" ? Date.parse(value) : Number.NaN);
const words = (value, max) => (typeof value === "string" && value.trim() ? value.slice(0, max) : null);

function recoveryOf(value) {
  if (!value || typeof value !== "object" || typeof value.runId !== "string" || Number.isNaN(time(value.resetAt)))
    return null;
  return { runId: value.runId, resetAt: value.resetAt, autoResume: value.autoResume === true, snooze: value.snooze === true };
}

// hasUnseenRunFailure (packages/client-runtime/src/state/threadSettled.ts:491-503) over the latest run
// presentThreadShell rebuilds from the shell (models.ts:316-331). A runtime failure without a failed
// run has nothing to date it, so it stays (threadListV2.ts:348-356).
function unseenFailure(t) {
  if (t.status !== "failed" || !t.lastVisitedAt) return true;
  const completedAt = t.latestRunCompletedAt === undefined ? t.updatedAt : t.latestRunCompletedAt;
  const failedAt = time(completedAt ?? t.latestRunStartedAt ?? t.latestRunRequestedAt ?? "");
  const visitedAt = time(t.lastVisitedAt);
  return Number.isNaN(failedAt) || Number.isNaN(visitedAt) || failedAt > visitedAt;
}

// Row fields. The renderer decides which notice shows (ui/limit-recovery.js).
export function failureFields(t) {
  // shellRuntime has no runtime without a run (models.ts:276-280); its status is activityRunStatus ?? status.
  if (!t.latestRunId) return { failure: null };
  const failed = (t.activityRunStatus ?? t.status) === "failed";
  const error = words(t.lastError, 2000);
  if (!failed && !error) return { failure: null };
  const errorClass = typeof t.lastErrorClass === "string" ? t.lastErrorClass : null;
  const errorCode = typeof t.lastErrorCode === "string" ? t.lastErrorCode : null;
  const resetAt = Number.isNaN(time(t.usageLimitResetAt)) ? null : t.usageLimitResetAt;
  return {
    failure: {
      failed,
      limited: failed && errorClass === "usage_limit",
      chatGpt: Object.hasOwn(chatGptCodes, errorCode) ? chatGptCodes[errorCode] : null,
      error,
      errorClass,
      runId: t.latestRunId,
      resetAt,
      // The card offers recovery only for a reset after the run stopped (UsageLimitRecoveryCard.tsx:37-40).
      stoppedAt: t.latestRunCompletedAt ?? t.updatedAt ?? null,
      recovery: recoveryOf(t.limitRecovery),
      // T3 refuses recovery changes while a request is pending (UsageLimitRecoveryBanner.tsx:55).
      requestPending: Boolean(t.pendingRuntimeRequest),
      unseen: failed && unseenFailure(t),
    },
  };
}

// latestExecutedRun, latestRootProviderFailureItem and usageLimitBlockedRun
// (packages/shared/src/orchestrationV2ThreadError.ts:21-115), without the session error, as the
// server's own recovery check passes none (Orchestrator.ts:5011).
function runEnd(run) {
  const end = time(run.completedAt ?? "");
  return Number.isNaN(end) ? Number.POSITIVE_INFINITY : end;
}
function latestExecutedRun(runs) {
  let latest = null;
  for (const run of runs ?? []) {
    if (!run || run.status === "queued" || (run.status === "cancelled" && !run.startedAt)) continue;
    if (!latest || runEnd(run) > runEnd(latest) || (runEnd(run) === runEnd(latest) && run.ordinal > latest.ordinal))
      latest = run;
  }
  return latest;
}
function rootFailureItem(run, turnItems) {
  if (run?.status !== "failed") return null;
  let latest = null;
  for (const item of turnItems ?? []) {
    if (item?.type !== "error" || item.status !== "failed" || item.runId !== run.id || item.nodeId !== run.rootNodeId)
      continue;
    const at = time(item.updatedAt), was = latest && time(latest.updatedAt);
    if (!latest || at > was || (at === was && (item.ordinal > latest.ordinal || (item.ordinal === latest.ordinal && item.id > latest.id))))
      latest = item;
  }
  return latest;
}
export function usageLimitStop(p) {
  const run = latestExecutedRun(p?.runs);
  const failure = rootFailureItem(run, p?.turnItems)?.failure;
  return failure?.class === "usage_limit" ? { run, failure } : null;
}

// While the recovery card shows, T3 hides the timeline rows that repeat the pause: the run's
// usage-limit failures (deriveUsageLimitNoticeRows, client-runtime state/threadExecution.ts:600-628).
export function limitNoticeItemIds(p) {
  const stop = usageLimitStop(p);
  const ids = new Set();
  if (!stop) return ids;
  for (const item of p.turnItems ?? [])
    if (item?.type === "error" && item.status === "failed" && item.runId === stop.run.id &&
        item.nodeId === stop.run.rootNodeId && item.failure?.class === "usage_limit")
      ids.add(item.id);
  return ids;
}

const matches = (r, a) => Boolean(r) && r.runId === a.runId && r.resetAt === a.resetAt;
// The update already holds: the server keeps a recovery for the same run and reset (Orchestrator.ts:5294-5310).
function holds(thread, a, update) {
  const r = matches(thread.limitRecovery, a) ? thread.limitRecovery : null;
  const resume = update.autoResume === undefined || (r?.autoResume === true) === update.autoResume;
  const snooze = update.snooze === undefined ||
    (update.snooze
      ? r?.snooze === true && time(thread.snoozedUntil) === time(a.resetAt)
      : r?.snooze !== true);
  return resume && snooze;
}
function landed(thread, a, update) {
  const r = thread?.limitRecovery;
  return matches(r, a) &&
    (update.autoResume === undefined || r.autoResume === update.autoResume) &&
    (update.snooze === undefined || r.snooze === update.snooze);
}

// The server words its refusals; the panel checks the same conditions first so a stale card
// never dispatches (Orchestrator.ts:5014-5041).
function refusal(p, a, update) {
  const thread = p.thread;
  const resetMs = time(a.resetAt);
  if (update.snooze === true && resetMs <= Date.now())
    return "The reset time has passed. Retry the thread manually.";
  const stop = usageLimitStop(p);
  if (!stop) return "This thread is no longer stopped on a usage limit.";
  if (thread.settledOverride === "settled") return "The thread is settled. Un-settle it to resume at the reset.";
  if (stop.run.id !== a.runId || stop.failure.resetAt !== a.resetAt ||
      resetMs <= time(stop.run.completedAt ?? stop.run.requestedAt ?? ""))
    return "The provider limit changed before recovery could be configured.";
  if ((p.runtimeRequests ?? []).some((r) => r?.status === "pending"))
    return "Answer the pending request before changing limit recovery.";
  return null;
}

function reasonText(err) {
  const reason = typeof err.reason === "string" ? err.reason.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

export function makeLimitRecovery({ scoped, connect, projection, authorizedThread, applyThread }) {
  const inFlight = new Map();
  return function set(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    if (typeof a.runId !== "string" || !a.runId || typeof a.resetAt !== "string" || Number.isNaN(time(a.resetAt)))
      throw new Error("Select a thread stopped on a usage limit.");
    // OrchestrationV2LimitRecoveryUpdate: autoResume, snooze or both (orchestrationV2.ts:460-472).
    const update = {};
    for (const field of ["autoResume", "snooze"]) {
      if (a[field] === undefined) continue;
      if (typeof a[field] !== "boolean") throw new Error("Choose a limit recovery change.");
      update[field] = a[field];
    }
    if (!Object.keys(update).length) throw new Error("Choose a limit recovery change.");
    const target = { runId: a.runId, resetAt: a.resetAt };
    const flightKey = JSON.stringify([e.id, a.threadId, target, update]);
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const operation = (async () => {
      const sock = await connect(e);
      const p = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const thread = p.thread;
      if (holds(thread, target, update)) {
        applyThread(e, a.threadId, thread);
        return { status: "updated" };
      }
      const refused = refusal(p, target, update);
      if (refused) return { status: "rejected", error: refused };
      const r = thread.limitRecovery ?? null;
      // One command per change and the recovery it replaces, so toggling back and forth dispatches
      // each time while a retry after a dropped connection is deduplicated by T3.
      const commandId = "edge-limit-recovery-" + createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, target, update,
          [r?.requestId ?? null, r?.autoResume ?? null, r?.snooze ?? null, thread.snoozedUntil ?? null]]))
        .digest("hex");
      const reread = async () => {
        try {
          const th = (await projection(e, a.threadId)).projection.thread;
          if (landed(th, target, update)) applyThread(e, a.threadId, th);
          return th;
        } catch {
          return null;
        }
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.metadata.update",
          commandId,
          threadId: a.threadId,
          limitRecovery: { ...target, ...update },
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        if (landed(await reread(), target, update)) return { status: "updated" };
        // Mobile shows the server's reason, else its own (UsageLimitRecoveryCard.tsx:115-118).
        if (err instanceof Rejected)
          return { status: "rejected", error: reasonText(err) || "Could not change limit recovery." };
        return { status: "unknown" };
      }
      await reread();
      return { status: "updated" };
    })();
    inFlight.set(flightKey, operation);
    return operation.finally(() => inFlight.delete(flightKey));
  };
}
