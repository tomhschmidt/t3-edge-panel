import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

// Queued replies follow pingdotgg/t3code v0.1.13:
// - The list matches getUserQueuedThreadRuns and deriveThreadQueueWorkflowState
//   (packages/client-runtime/src/state/threadWorkflows.ts): queued runs whose message is not an
//   automatic completion or notification, ordered by queuePosition, then ordinal.
// - queued-run.cancel and queued-run.edit take the queued run's id, not its message id
//   (packages/contracts/src/orchestrationV2.ts, queued-run.cancel / queued-run.edit).
// - Cancel marks the run cancelled before it starts and keeps its message; the web timeline
//   never shows that message because its queued_turn item stays pending.
// - Edit replaces the text of the same message and keeps its attachments when none are sent.
// - A guest's message can be removed but not rewritten.
// Queue controls follow the same release:
// - Resume queue (queue.resume) is offered while any queued run is held, as T3 mobile's queue sheet
//   shows "Queue paused" with "Resume queue" (apps/mobile/src/features/threads/ThreadQueueControl.tsx).
//   The server releases every held run; the next one starts once no run is active.
// - Send now follows QueuedRunsControl.tsx sendQueuedMessage: with no active run (canSendNow) it
//   dispatches queued-run.start for that run, which the server allows only while the thread is
//   stopped and which also releases the rest of the held queue. While a run is active and can be
//   steered (canPromoteToSteer), it dispatches queued-message.promote-to-steer into that run.
// - canSendNow, canPromoteToSteer and promoteSkipsCompaction match deriveThreadQueueWorkflowState
//   (packages/client-runtime/src/state/threadWorkflows.ts); a fresh-context message can only skip a
//   compaction, never steer.
// - Reorder dispatches queued-run.reorder ({ runId, beforeRunId }) where beforeRunId is another
//   user queued run id to move before, or null to move to the end of the queue.

function queuedRunsInOrder(p) {
  const automatic = new Set(
    (p.messages ?? [])
      .filter((m) => m.delegatedCompletion !== undefined || m.notification !== undefined)
      .map((m) => m.id),
  );
  return (p.runs ?? [])
    .filter((r) => r.status === "queued" && !automatic.has(r.userMessageId))
    .map((r, index) => ({ r, index }))
    .sort(
      (a, b) =>
        (a.r.queuePosition ?? a.r.ordinal ?? 0) - (b.r.queuePosition ?? b.r.ordinal ?? 0) ||
        (a.r.ordinal ?? 0) - (b.r.ordinal ?? 0) ||
        a.index - b.index,
    )
    .map(({ r }) => r);
}

function sender(m) {
  if (m?.context?.guest !== undefined) return "guest";
  if (m?.scheduledTaskId !== undefined) return "scheduled";
  if (m?.createdBy === "agent" || m?.senderThreadId !== undefined) return "agent";
  if (typeof m?.id === "string" && m.id.startsWith("edge-message-")) return "panel";
  return "user";
}

const activeStatuses = new Set(["preparing", "starting", "running", "waiting"]);

function activeRun(p) {
  return (p.runs ?? []).findLast((r) => activeStatuses.has(r.status)) ?? null;
}

// resolveThreadProviderSession in threadWorkflows.ts.
function providerSession(p, run) {
  const providerThreadId = run?.providerThreadId ?? p.thread?.activeProviderThreadId ?? null;
  const threads = p.providerThreads ?? [];
  const attached =
    (providerThreadId === null ? null : threads.find((t) => t.id === providerThreadId)) ??
    threads.find((t) => t.appThreadId === p.thread?.id && t.providerSessionId != null) ??
    null;
  const sessions = p.providerSessions ?? [];
  if (attached?.providerSessionId != null)
    return sessions.find((s) => s.id === attached.providerSessionId) ?? null;
  return sessions.findLast((s) => s.status !== "stopped" && s.status !== "error") ?? null;
}

// IDLE_COMPACTION_TEXT and isCompactionCommandMessage (packages/contracts/src/orchestrationV2.ts).
function isCompaction(m) {
  return m?.role === "user" && String(m.text ?? "").trim().toLowerCase() === "/compact" &&
    (m.attachments?.length ?? 0) === 0;
}

// isSlashCommand (packages/shared/src/composerTrigger.ts) that is not a /goal command.
function movesCommandFirst(m) {
  if (!m || (m.attachments?.length ?? 0) > 0) return false;
  const text = String(m.text ?? "").trim();
  return /^\/[\w:-]+(?:\s|$)/u.test(text) && !/^\/goal(?:\s|$)/u.test(text);
}

export function queueWorkflow(p) {
  const run = activeRun(p);
  const turns = providerSession(p, run)?.capabilities?.turns;
  const canSteer = turns !== undefined && Boolean(turns.supportsActiveSteering ||
    (turns.supportsInterrupt && turns.supportsSteeringByInterruptRestart));
  const promoteSkipsCompaction =
    isCompaction((p.messages ?? []).find((m) => m.id === run?.userMessageId));
  const steerableTurn = run?.status === "running" && run.activeAttemptId != null &&
    (p.providerTurns ?? []).some((t) => t.runAttemptId === run.activeAttemptId && t.status === "running");
  return {
    activeRunId: run?.id ?? null,
    held: (p.runs ?? []).some((r) => r.status === "queued" && r.queueHeld === true),
    canSendNow: run === null && p.thread?.archivedAt == null && p.thread?.deletedAt == null,
    canPromoteToSteer:
      promoteSkipsCompaction ||
      ((run?.status === "preparing" || run?.status === "starting") && (turns === undefined || canSteer)) ||
      (steerableTurn && canSteer),
    promoteSkipsCompaction,
  };
}

export function queuedReplies(p) {
  const flow = queueWorkflow(p);
  return queuedRunsInOrder(p).map((run, index, all) => {
    const m = (p.messages ?? []).find((v) => v.id === run.userMessageId);
    const from = sender(m);
    // Composer context references are rendered by T3's composer; edit those there.
    const contextual = (m?.context?.records?.length ?? 0) > 0;
    const canSend = flow.canSendNow ||
      (flow.canPromoteToSteer && (run.freshContext !== true || flow.promoteSkipsCompaction));
    // Which of T3's Send now tooltips applies (QueuedRunsControl.tsx).
    const sendMode = !canSend ? null
      : flow.canSendNow ? "start"
        : flow.promoteSkipsCompaction ? "skip-compaction"
          : movesCommandFirst(m) ? "command-first" : "steer";
    return {
      runId: run.id,
      messageId: run.userMessageId,
      text: m?.context?.guest?.text ?? m?.text ?? "Queued message",
      position: index + 1,
      total: all.length,
      from,
      attachments: m?.attachments?.length ?? 0,
      held: run.queueHeld === true,
      createdAt: m?.createdAt ?? run.requestedAt ?? null,
      editable: Boolean(m) && from !== "guest" && !contextual,
      sendMode,
      // The run a steer goes into; Send now is bound to it.
      targetRunId: flow.activeRunId,
    };
  });
}

// User messages hidden from the conversation: a cancelled run that never started and still
// owns its message. A message promoted to steer moves to the target run and stays visible.
export function withdrawnMessageIds(p) {
  const withdrawn = new Set();
  for (const run of p.runs ?? []) {
    if (run.status !== "cancelled" || run.startedAt) continue;
    const m = (p.messages ?? []).find((v) => v.id === run.userMessageId);
    if (m && m.runId === run.id && m.role === "user") withdrawn.add(m.id);
  }
  return withdrawn;
}

function runOutcome(p, runId) {
  const run = (p.runs ?? []).find((r) => r.id === runId);
  if (!run) return "missing";
  if (run.status === "queued") return "queued";
  if (run.status === "cancelled" && !run.startedAt) return "cancelled";
  return "started";
}

const outcomeErrors = {
  started: "This reply already started, so it can no longer be changed.",
  missing: "This queued reply is no longer in the thread.",
  cancelled: "This reply was already removed from the queue.",
};

export function makeQueuedOperations({ scoped, connect, projection, authorizedThread }) {
  const inFlight = new Map();
  function once(id, run) {
    if (inFlight.has(id)) return inFlight.get(id);
    const promise = run().finally(() => inFlight.delete(id));
    inFlight.set(id, promise);
    return promise;
  }
  function validate(a) {
    if (typeof a.runId !== "string" || !a.runId || a.runId.length > 512)
      throw new Error("Select a queued reply.");
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a valid thread.");
    return e;
  }
  async function current(e, a) {
    const snap = await projection(e, a.threadId);
    authorizedThread(e, a.threadId);
    const p = snap.projection;
    return { p, item: queuedReplies(p).find((v) => v.runId === a.runId) };
  }
  async function reconcile(e, a, check) {
    try {
      return check(await current(e, a));
    } catch {
      return null;
    }
  }

  async function cancel(a) {
    const e = validate(a);
    const hash = createHash("sha256")
      .update(JSON.stringify([e.id, a.threadId, a.runId]))
      .digest("hex");
    return once("cancel:" + hash, async () => {
      const sock = await connect(e);
      const { p, item } = await current(e, a);
      if (!item) {
        const outcome = runOutcome(p, a.runId);
        return outcome === "cancelled"
          ? { status: "cancelled" }
          : { status: outcome === "queued" ? "missing" : outcome, error: outcomeErrors[outcome] ?? outcomeErrors.missing };
      }
      if (a.messageId !== undefined && a.messageId !== item.messageId)
        throw new Error("This queued reply changed. Review the thread again.");
      const settled = ({ p }) => {
        const outcome = runOutcome(p, a.runId);
        if (outcome === "queued") return null;
        return outcome === "cancelled"
          ? { status: "cancelled" }
          : { status: outcome, error: outcomeErrors[outcome] };
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "queued-run.cancel",
          commandId: "edge-queue-cancel-" + hash,
          threadId: a.threadId,
          runId: a.runId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await reconcile(e, a, settled);
        if (after) return after;
        if (err instanceof Rejected) throw err;
        return { status: "unknown" };
      }
      return (await reconcile(e, a, settled)) ?? { status: "accepted" };
    });
  }

  async function edit(a) {
    const e = validate(a);
    if (typeof a.text !== "string" || !a.text.trim())
      throw new Error("A queued reply can't be empty. Remove it from the queue instead.");
    if (typeof a.editId !== "string" || !a.editId || a.editId.length > 256)
      throw new Error("An edit identifier is required.");
    // One edit session and text map to one command, so a retried save is a T3 receipt replay.
    const hash = createHash("sha256")
      .update(JSON.stringify([e.id, a.threadId, a.runId, a.editId, a.text]))
      .digest("hex");
    return once("edit:" + hash, async () => {
      const sock = await connect(e);
      const { p, item } = await current(e, a);
      if (!item) {
        const outcome = runOutcome(p, a.runId);
        return { status: outcome === "queued" ? "missing" : outcome, error: outcomeErrors[outcome] ?? outcomeErrors.missing };
      }
      if (item.text === a.text) return { status: "saved" };
      if (!item.editable)
        throw new Error("Edit this queued reply in Full workspace.");
      if (typeof a.baseText === "string" && a.baseText !== item.text)
        return {
          status: "changed",
          text: item.text,
          error: "This queued reply changed elsewhere. Review the latest text before saving.",
        };
      const settled = ({ p, item }) => {
        if (item?.text === a.text) return { status: "saved" };
        const outcome = runOutcome(p, a.runId);
        return outcome === "queued" ? null : { status: outcome, error: outcomeErrors[outcome] };
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "queued-run.edit",
          commandId: "edge-queue-edit-" + hash,
          threadId: a.threadId,
          runId: a.runId,
          text: a.text,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await reconcile(e, a, settled);
        if (after) return after;
        if (err instanceof Rejected) throw err;
        return { status: "unknown" };
      }
      return (await reconcile(e, a, settled)) ?? { status: "accepted" };
    });
  }

  // Resume queue: T3 releases every held run with queue.resume. Only offered while one is held.
  async function resume(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a valid thread.");
    const heldIds = (p) => (p.runs ?? [])
      .filter((r) => r.status === "queued" && r.queueHeld === true).map((r) => r.id).sort();
    return once("resume:" + JSON.stringify([e.id, a.threadId]), async () => {
      const sock = await connect(e);
      const { p } = await current(e, a);
      const held = heldIds(p);
      // Already released, by a retried tap or another client: the queue is running either way.
      if (!held.length) return { status: "resumed" };
      // One hold maps to one command: the same held runs after the same last started run.
      // A later Stop holds the queue after a different run, so its resume is a new command.
      const lastStarted = (p.runs ?? []).filter((r) => r.startedAt)
        .sort((x, y) => (x.ordinal ?? 0) - (y.ordinal ?? 0)).at(-1)?.id ?? null;
      const hash = createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, "resume", lastStarted, held]))
        .digest("hex");
      const settled = ({ p }) => (heldIds(p).length ? null : { status: "resumed" });
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "queue.resume",
          commandId: "edge-queue-resume-" + hash,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await reconcile(e, a, settled);
        if (after) return after;
        // Same title as T3 mobile's alert, with the server's reason (for example a usage limit).
        if (err instanceof Rejected)
          throw new Error("Could not resume queue." + (err.reason ? " " + err.reason : ""));
        return { status: "unknown" };
      }
      return (await reconcile(e, a, settled)) ?? { status: "accepted" };
    });
  }

  // Where a queued run went after Send now. A steered message moves to the target run, so its
  // own run is cancelled without starting while the message lives on.
  function sendOutcome(p, runId) {
    const run = (p.runs ?? []).find((r) => r.id === runId);
    if (!run) return "missing";
    if (run.status === "queued") return run.steerWhenReadyRunId ? "waiting" : "queued";
    if (run.status === "cancelled" && !run.startedAt) {
      const m = (p.messages ?? []).find((v) => v.id === run.userMessageId);
      return m && m.runId && m.runId !== run.id ? "steered" : "cancelled";
    }
    return "started";
  }

  // Send now, bound to the active run the user saw (expectedRunId, or null when none was active).
  async function sendNow(a) {
    const e = validate(a);
    const expected = a.expectedRunId ?? null;
    if (expected !== null && (typeof expected !== "string" || expected.length > 512))
      throw new Error("Select a valid run.");
    const key = createHash("sha256")
      .update(JSON.stringify([e.id, a.threadId, a.runId, expected]))
      .digest("hex");
    return once("send:" + key, async () => {
      const sock = await connect(e);
      const { p, item } = await current(e, a);
      if (!item) {
        const outcome = sendOutcome(p, a.runId);
        if (outcome === "steered") return { status: "steered" };
        if (outcome === "started") return { status: "started", error: "This reply already started." };
        return { status: outcome === "cancelled" ? "cancelled" : "missing",
          error: outcomeErrors[outcome] ?? outcomeErrors.missing };
      }
      if (a.messageId !== undefined && a.messageId !== item.messageId)
        throw new Error("This queued reply changed. Review the thread again.");
      if (item.targetRunId !== expected)
        return { status: "changed", error: "The thread changed. Review the queue before sending." };
      if (!item.sendMode)
        return { status: "unavailable", error: "This reply can’t be sent now. It stays queued." };
      const cmd = item.sendMode === "start"
        ? { type: "queued-run.start", runId: a.runId }
        : { type: "queued-message.promote-to-steer", queuedRunId: a.runId, targetRunId: expected };
      const hash = createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, a.runId, cmd.type, expected]))
        .digest("hex");
      const settled = ({ p }) => {
        const outcome = sendOutcome(p, a.runId);
        if (outcome === "queued") return null;
        if (outcome === "started") return { status: "sent" };
        if (outcome === "steered" || outcome === "waiting") return { status: outcome };
        return { status: outcome, error: outcomeErrors[outcome] };
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          ...cmd,
          commandId: "edge-queue-send-" + hash,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await reconcile(e, a, settled);
        if (after) return after;
        // T3's web and mobile queue use this title when Send now fails.
        if (err instanceof Rejected)
          throw new Error("Could not send queued message." + (err.reason ? " " + err.reason : ""));
        return { status: "unknown" };
      }
      return (await reconcile(e, a, settled)) ?? { status: "accepted" };
    });
  }

  // Reorder moves a queued user reply before another queued run, or to the end (beforeRunId: null).
  async function reorder(a) {
    const e = validate(a);
    const beforeRunId = a.beforeRunId ?? null;
    if (beforeRunId !== null && (typeof beforeRunId !== "string" || !beforeRunId || beforeRunId.length > 512))
      throw new Error("Select a valid target queue position.");
    if (beforeRunId === a.runId)
      return { status: "rejected", error: "Choose a different position in the queue." };
    const flightKey = "reorder:" + createHash("sha256")
      .update(JSON.stringify([e.id, a.threadId, a.runId, beforeRunId]))
      .digest("hex");
    return once(flightKey, async () => {
      const sock = await connect(e);
      const { p, item } = await current(e, a);
      const list = queuedReplies(p);
      if (!item) {
        const outcome = runOutcome(p, a.runId);
        if (outcome === "started")
          return { status: "already_started", error: outcomeErrors.started };
        return {
          status: "rejected",
          error: outcomeErrors[outcome] ?? outcomeErrors.missing,
        };
      }
      if (beforeRunId !== null && !list.some((q) => q.runId === beforeRunId)) {
        return { status: "rejected", error: "The target queued reply is no longer in the queue." };
      }
      const order = list.map((q) => q.runId);
      const without = order.filter((id) => id !== a.runId);
      const insertAt = beforeRunId === null ? without.length : without.indexOf(beforeRunId);
      const expectedOrder = [...without.slice(0, insertAt), a.runId, ...without.slice(insertAt)];
      if (JSON.stringify(order) === JSON.stringify(expectedOrder)) {
        return { status: "reordered", queued: list };
      }
      const hash = createHash("sha256")
        .update(JSON.stringify([e.id, a.threadId, a.runId, beforeRunId, order]))
        .digest("hex");
      const settled = ({ p: after }) => {
        const outcome = runOutcome(after, a.runId);
        if (outcome === "started")
          return { status: "already_started", error: outcomeErrors.started };
        if (outcome !== "queued")
          return { status: "rejected", error: outcomeErrors[outcome] ?? outcomeErrors.missing };
        const afterQueued = queuedReplies(after);
        const afterOrder = afterQueued.map((q) => q.runId);
        const idx = afterOrder.indexOf(a.runId);
        if (idx === -1) return null;
        const placed = beforeRunId === null
          ? idx === afterOrder.length - 1
          : afterOrder[idx + 1] === beforeRunId;
        return placed ? { status: "reordered", queued: afterQueued } : null;
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "queued-run.reorder",
          commandId: "edge-queue-reorder-" + hash,
          threadId: a.threadId,
          runId: a.runId,
          beforeRunId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await reconcile(e, a, settled);
        if (after) return after;
        if (err instanceof Rejected) {
          const reason = typeof err.reason === "string" ? err.reason.trim().slice(0, 300) : "";
          return {
            status: "rejected",
            error: "Could not reorder queue." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown" };
      }
      const after = await reconcile(e, a, ({ p: next }) => {
        const res = settled({ p: next });
        return res ?? { status: "reordered", queued: queuedReplies(next) };
      });
      return after ?? { status: "reordered", queued: list };
    });
  }

  return {
    "queued.cancel": cancel,
    "queued.edit": edit,
    "queued.resume": resume,
    "queued.sendNow": sendNow,
    "queued.reorder": reorder,
  };
}
