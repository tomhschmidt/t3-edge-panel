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

export function queuedReplies(p) {
  return queuedRunsInOrder(p).map((run, index, all) => {
    const m = (p.messages ?? []).find((v) => v.id === run.userMessageId);
    const from = sender(m);
    // Composer context references are rendered by T3's composer; edit those there.
    const contextual = (m?.context?.records?.length ?? 0) > 0;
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

  return { "queued.cancel": cancel, "queued.edit": edit };
}
