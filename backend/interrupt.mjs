// Stop for the selected run. Matches T3 v0.1.13's mobile composer Stop
// (interruptThreadTurn with the run the user saw): one run.interrupt bound to
// that run, with holdQueue so queued replies wait instead of starting.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";
import { detail } from "./model.mjs";

const live = new Set(["preparing", "starting", "running", "waiting"]);

export function makeInterrupt({ scoped, connect, projection, authorizedThread }) {
  const inFlight = new Map();
  // "stopped": the run has ended as interrupted. "stopping": T3 accepted the
  // request and the provider is winding down. "ended": the run finished first.
  function outcome(snap, runId) {
    const run = snap.projection.runs?.find((r) => r.id === runId);
    if (!run || !live.has(run.status))
      return run?.status === "interrupted" ? "stopped" : "ended";
    return null;
  }
  return async function interrupt(a) {
    const e = scoped(a);
    if (typeof a.expectedRunId !== "string" || !a.expectedRunId)
      throw new Error("Select a running thread to stop.");
    const id = createHash("sha256")
      .update(JSON.stringify([e.id, a.threadId, a.expectedRunId, "interrupt"]))
      .digest("hex");
    if (inFlight.has(id)) return inFlight.get(id);
    const operation = (async () => {
      const sock = await connect(e);
      const snap = await projection(e, a.threadId);
      authorizedThread(e, a.threadId);
      const active = detail(snap).activeRunId;
      if (active !== a.expectedRunId) {
        // A retried Stop finds its run already interrupted.
        if (!active) return { status: outcome(snap, a.expectedRunId) ?? "ended" };
        return {
          status: "rejected",
          error: "A different run is active now. Review the thread before stopping it.",
        };
      }
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "run.interrupt",
          commandId: "edge-interrupt-" + id,
          threadId: a.threadId,
          runId: a.expectedRunId,
          holdQueue: true,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        // T3 rejects an interrupt for a run that ended in the meantime.
        let after;
        try {
          after = await projection(e, a.threadId);
        } catch {
          after = null;
        }
        const settled = after && outcome(after, a.expectedRunId);
        if (settled) return { status: settled };
        // Same wording as T3's composer when its interrupt fails.
        if (err instanceof Rejected)
          throw new Error("Failed to interrupt the current turn.");
        return { status: "unknown" };
      }
      try {
        const settled = outcome(await projection(e, a.threadId), a.expectedRunId);
        if (settled) return { status: settled };
      } catch {}
      return { status: "stopping" };
    })();
    inFlight.set(id, operation);
    try {
      return await operation;
    } finally {
      inFlight.delete(id);
    }
  };
}
