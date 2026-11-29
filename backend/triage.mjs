// Settle and snooze for top-level threads, as in T3 0.1.13.
// A thread is settled while settledOverride is "settled" (apps/web/src/components/Sidebar.tsx:705-708);
// it is snoozed until snoozedUntil unless it raised its hand meanwhile
// (packages/client-runtime/src/state/threadSettled.ts:96-167). Commands follow
// packages/contracts/src/orchestrationV2.ts:3415-3449.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

// threadSettled.ts:213: a wake so far out it never comes; the thread stays snoozed until woken by hand.
export const INDEFINITE_SNOOZE_UNTIL = "9999-12-31T23:59:59.000Z";

const time = (value) => (typeof value === "string" ? Date.parse(value) : Number.NaN);

// threadSettled.ts:120-130. The shell's runtime status is activityRunStatus ?? status (models.ts:283).
function failureEdgeAt(t) {
  const status = t.activityRunStatus ?? t.status;
  if (status !== "error" && status !== "failed") return undefined;
  // presentThreadShell dates a terminal run without latestRunCompletedAt by updatedAt (models.ts:323).
  if (t.latestRunId && t.status === "failed")
    return t.latestRunCompletedAt === undefined ? t.updatedAt ?? null : t.latestRunCompletedAt;
  return t.updatedAt ?? null;
}

// threadSettled.ts:96-118. Only a request for the user, a waiting guest message or a fresh failure
// ends a snooze early; completed runs never do. A pending subagent request is resolved in the UI,
// which holds the child rows.
export function raisedHandWhileSnoozed(t) {
  const request = t.pendingRuntimeRequest ?? null;
  if (request && request.kind !== "user_input") return true;
  if (request?.kind === "user_input") {
    // Snoozing an existing question means "ask me later"; only a newer question wakes it.
    const askedAt = time(request.createdAt);
    const snoozedAt = time(t.snoozedAt);
    if (Number.isNaN(snoozedAt) || Number.isNaN(askedAt) || askedAt > snoozedAt) return true;
  }
  if ((t.pendingGuestMessageCount ?? 0) > 0) return true;
  const failedAt = failureEdgeAt(t);
  return failedAt !== undefined &&
    (t.snoozedAt == null || (failedAt != null && time(failedAt) > time(t.snoozedAt)));
}

// threadSettled.ts:132-156 (canSnooze), worded like the server's rejections
// (apps/server/src/orchestration-v2/Orchestrator.ts:5076-5115).
function snoozeBlocked(t) {
  const request = t.pendingRuntimeRequest ?? null;
  if (request && request.kind !== "user_input") return "Answer the pending approval before snoozing.";
  if ((t.pendingGuestMessageCount ?? 0) > 0) return "A guest message is waiting. Review it before snoozing.";
  if (["preparing", "queued", "starting"].includes(t.activityRunStatus ?? t.status))
    return "A queued message is starting. Snooze after it starts.";
  return null;
}

// Row fields. The renderer decides with its own clock whether a snooze is still in effect.
export function triageFields(t) {
  const until = Number.isNaN(time(t.snoozedUntil)) ? null : t.snoozedUntil;
  return {
    settled: t.settledOverride === "settled",
    settledAt: t.settledOverride === "settled" ? t.settledAt ?? null : null,
    snoozedUntil: until,
    snoozeWoken: until ? raisedHandWhileSnoozed(t) : false,
    snoozeBlocked: snoozeBlocked(t),
    latestRunId: t.latestRunId ?? null,
  };
}

const latestRun = (runs) =>
  (runs ?? []).reduce(
    (latest, run) => (!latest || (run.ordinal ?? 0) >= (latest.ordinal ?? 0) ? run : latest),
    null,
  );

const actions = {
  settle: {
    done: (th) => th.settledOverride === "settled",
    command: (a) => ({
      type: "thread.settle",
      ...(a.expectedLatestRunId ? { expectedLatestRunId: a.expectedLatestRunId } : {}),
    }),
    basis: (th) => [th.settledOverride ?? null, th.settledAt ?? null, th.unsettledAt ?? null],
    success: "settled",
    failure: "Failed to settle thread.",
  },
  unsettle: {
    done: (th) => th.settledOverride !== "settled",
    command: () => ({ type: "thread.unsettle", reason: "user" }),
    basis: (th) => [th.settledOverride ?? null, th.settledAt ?? null, th.unsettledAt ?? null],
    success: "unsettled",
    failure: "Failed to un-settle thread.",
  },
  snooze: {
    // Re-snoozing acknowledges a wake even at the same time (Orchestrator.ts:5198), so it always dispatches.
    done: null,
    landed: (th, a, before) =>
      time(th.snoozedUntil) === time(a.snoozedUntil) &&
      (th.snoozedAt ?? null) !== (before.snoozedAt ?? null),
    command: (a) => ({ type: "thread.snooze", snoozedUntil: a.snoozedUntil }),
    basis: (th) => [th.snoozedUntil ?? null, th.snoozedAt ?? null],
    success: "snoozed",
    failure: "Could not snooze thread.",
  },
  unsnooze: {
    done: (th) => th.snoozedUntil == null,
    command: () => ({ type: "thread.unsnooze", reason: "user" }),
    basis: (th) => [th.snoozedUntil ?? null, th.snoozedAt ?? null],
    success: "woken",
    failure: "Failed to wake thread.",
  },
};

// T3 names the thread by id in its reasons ("Thread <id> is still running. Stop it before settling.").
function reasonText(err) {
  const reason = typeof err.reason === "string" ? err.reason.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

export function makeTriage({ scoped, connect, projection, authorizedThread, applyThread }) {
  const inFlight = new Map();
  function run(action, a) {
    const spec = actions[action];
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    if (action === "snooze") {
      const until = time(a.snoozedUntil);
      if (Number.isNaN(until) || until <= Date.now() || until > time(INDEFINITE_SNOOZE_UNTIL))
        throw new Error("Choose a snooze time in the future.");
    }
    const target = action === "snooze" ? new Date(time(a.snoozedUntil)).toISOString() : null;
    const flightKey = JSON.stringify([e.id, a.threadId, action, target]);
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const operation = (async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const thread = before.thread;
      if (spec.done?.(thread)) {
        applyThread(e, a.threadId, thread);
        return { status: spec.success };
      }
      if (action === "settle" && a.expectedLatestRunId &&
          latestRun(before.runs)?.id !== a.expectedLatestRunId)
        return {
          status: "rejected",
          error: "The thread received another run. Review it before settling.",
        };
      // One command per thread, action, target time and the state it changes,
      // so a retry after a dropped connection is deduplicated by T3.
      const commandId = "edge-" + action + "-" + createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, action, target, spec.basis(thread)]))
        .digest("hex");
      const landed = (th) =>
        th && (spec.landed ? spec.landed(th, { snoozedUntil: target }, thread) : spec.done(th));
      const reread = async () => {
        try {
          const th = (await projection(e, a.threadId)).projection.thread;
          if (landed(th)) applyThread(e, a.threadId, th);
          return th;
        } catch {
          return null;
        }
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          ...spec.command({ ...a, snoozedUntil: target }),
          commandId,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        if (landed(await reread())) return { status: spec.success };
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          return { status: "rejected", error: spec.failure + (reason ? " " + reason : "") };
        }
        return { status: "unknown" };
      }
      await reread();
      return { status: spec.success };
    })();
    inFlight.set(flightKey, operation);
    return operation.finally(() => inFlight.delete(flightKey));
  }
  return {
    settle: (a) => run("settle", a),
    unsettle: (a) => run("unsettle", a),
    snooze: (a) => run("snooze", a),
    unsnooze: (a) => run("unsnooze", a),
  };
}
