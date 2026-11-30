// Turn checkpoints & rollback parity with T3 Code orchestration protocol v2:
// - threadCheckpoints(projection) normalizes rollbackable ready thread checkpoints (excluding
//   tracked repository scopes and never exposing raw scope.cwd / repositoryPath filesystem paths).
// - checkpoint.rollback validates write access, active-run guard, and ready checkpoint state,
//   dispatches T3's checkpoint.rollback command with a deterministic commandId, and reconciles
//   against a fresh thread projection.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

export const CHECKPOINT_LIMIT = 50;
const MAX_PREVIEW_CHARS = 140;
const activeStatuses = new Set(["preparing", "starting", "running", "waiting"]);

const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const sum = (list, field) =>
  list.reduce(
    (total, item) =>
      total + (Number.isSafeInteger(item?.[field]) && item[field] >= 0 ? item[field] : 0),
    0,
  );

function fileTotals(checkpoint) {
  const files = Array.isArray(checkpoint?.files)
    ? checkpoint.files.filter((f) => f && typeof f.path === "string")
    : [];
  const total = checkpoint?.filesTotal;
  if (total && Number.isSafeInteger(total.count) && total.count >= 0) {
    return {
      count: total.count,
      additions: Number.isSafeInteger(total.additions) && total.additions >= 0 ? total.additions : 0,
      deletions: Number.isSafeInteger(total.deletions) && total.deletions >= 0 ? total.deletions : 0,
    };
  }
  return {
    count: files.length,
    additions: sum(files, "additions"),
    deletions: sum(files, "deletions"),
  };
}

function sanitizePreview(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_PREVIEW_CHARS) return cleaned;
  return cleaned.slice(0, MAX_PREVIEW_CHARS - 1).trimEnd() + "…";
}

function reasonText(raw) {
  const reason = typeof raw === "string" ? raw.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

export function threadCheckpoints(p) {
  const checkpoints = Array.isArray(p?.checkpoints)
    ? p.checkpoints.filter((c) => c && typeof c === "object")
    : [];
  const scopes = Array.isArray(p?.checkpointScopes)
    ? p.checkpointScopes.filter((s) => s && typeof s === "object" && typeof s.id === "string" && s.id)
    : [];
  const scopeById = new Map(scopes.map((s) => [s.id, s]));
  const repositoryScopes = new Set(
    scopes.filter((s) => typeof s.repositoryPath === "string").map((s) => s.id),
  );
  const runs = Array.isArray(p?.runs)
    ? p.runs.filter((r) => r && typeof r === "object")
    : [];
  const runById = new Map(runs.filter((r) => typeof r.id === "string").map((r) => [r.id, r]));
  const runByOrdinal = new Map(
    runs.filter((r) => Number.isSafeInteger(r.ordinal)).map((r) => [r.ordinal, r]),
  );
  const messages = Array.isArray(p?.messages)
    ? p.messages.filter((m) => m && typeof m === "object")
    : [];
  const messageById = new Map(
    messages.filter((m) => typeof m.id === "string").map((m) => [m.id, m]),
  );
  const userMessageByRunId = new Map();
  for (const m of messages) {
    if (m.role === "user" && typeof m.runId === "string" && m.runId && !userMessageByRunId.has(m.runId)) {
      userMessageByRunId.set(m.runId, m);
    }
  }

  // Tracked repository checkpoints contribute file counts to their run's thread checkpoint,
  // while never being exposed as standalone rollback targets (T3 rejects rolling back repo scopes).
  const repoTotalsByRun = new Map();
  for (const c of checkpoints) {
    if (!repositoryScopes.has(c.scopeId) || typeof c.runId !== "string" || !c.runId || c.status !== "ready")
      continue;
    const t = fileTotals(c);
    if (!t.count && !t.additions && !t.deletions) continue;
    const prev = repoTotalsByRun.get(c.runId) ?? { count: 0, additions: 0, deletions: 0 };
    prev.count += t.count;
    prev.additions += t.additions;
    prev.deletions += t.deletions;
    repoTotalsByRun.set(c.runId, prev);
  }

  const seenIds = new Set();
  const allItems = [];
  for (const c of checkpoints) {
    if (typeof c.id !== "string" || !c.id || seenIds.has(c.id)) continue;
    if (typeof c.scopeId !== "string" || !c.scopeId) continue;
    if (c.status !== "ready") continue;
    if (repositoryScopes.has(c.scopeId)) continue;
    if (scopes.length > 0 && !scopeById.has(c.scopeId)) continue;
    const turn = Number.isSafeInteger(c.appRunOrdinal) && c.appRunOrdinal >= 1 ? c.appRunOrdinal : null;
    if (turn === null) continue;
    const runId = typeof c.runId === "string" && c.runId ? c.runId : null;
    const run = (runId ? runById.get(runId) : null) ?? runByOrdinal.get(turn) ?? null;
    if (run && (run.status === "rolled_back" || run.status === "cancelled")) continue;

    seenIds.add(c.id);
    const baseTotals = fileTotals(c);
    const repoTotals = runId ? repoTotalsByRun.get(runId) : null;
    const fileCount = baseTotals.count + (repoTotals?.count ?? 0);
    const additions = baseTotals.additions + (repoTotals?.additions ?? 0);
    const deletions = baseTotals.deletions + (repoTotals?.deletions ?? 0);

    const userMsg =
      (run?.userMessageId ? messageById.get(run.userMessageId) : null) ??
      (runId ? userMessageByRunId.get(runId) : null) ??
      null;
    const preview = sanitizePreview(userMsg?.context?.guest?.text ?? userMsg?.text ?? "");

    allItems.push({
      id: c.id,
      scopeId: c.scopeId,
      runId,
      turn,
      status: "ready",
      capturedAt: typeof c.capturedAt === "string" && c.capturedAt ? c.capturedAt : null,
      fileCount,
      additions,
      deletions,
      preview,
    });
  }

  allItems.sort((a, b) => {
    if (b.turn !== a.turn) return b.turn - a.turn;
    const aMs = Date.parse(a.capturedAt ?? "") || 0;
    const bMs = Date.parse(b.capturedAt ?? "") || 0;
    if (bMs !== aMs) return bMs - aMs;
    return String(b.id).localeCompare(String(a.id));
  });

  const items = allItems.slice(0, CHECKPOINT_LIMIT);
  const hasActiveRun = runs.some((r) => activeStatuses.has(r.status));
  const unavailable = p?.thread?.deletedAt != null || p?.thread?.archivedAt != null;
  return {
    items,
    total: allItems.length,
    canRollback: items.length > 0 && !hasActiveRun && !unavailable,
    hasActiveRun,
  };
}

export function makeCheckpoints({ scoped, connect, projection, authorizedThread }) {
  const inFlight = new Map();

  function once(flightKey, fn) {
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const promise = fn().finally(() => inFlight.delete(flightKey));
    inFlight.set(flightKey, promise);
    return promise;
  }

  async function tryProjection(e, threadId) {
    try {
      return (await projection(e, threadId)).projection;
    } catch {
      return null;
    }
  }

  function validate(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a valid thread.");
    if (typeof a.scopeId !== "string" || !a.scopeId || a.scopeId.length > 512)
      throw new Error("Select a valid checkpoint scope.");
    if (typeof a.checkpointId !== "string" || !a.checkpointId || a.checkpointId.length > 512)
      throw new Error("Select a valid checkpoint.");
    return e;
  }

  async function rollback(a) {
    const e = validate(a);
    const restoreFiles = Boolean(a.restoreFiles);
    const flightKey = JSON.stringify([e.id, a.threadId, a.scopeId, a.checkpointId, restoreFiles]);
    return once(flightKey, async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);

      const runsBefore = Array.isArray(before.runs) ? before.runs : [];
      if (runsBefore.some((r) => activeStatuses.has(r?.status))) {
        return { status: "rejected", error: "Stop the active run before rolling back." };
      }

      const target = (before.checkpoints ?? []).find((c) => c?.id === a.checkpointId);
      if (!target) {
        return { status: "rejected", error: "This checkpoint is no longer available." };
      }
      if (target.scopeId !== a.scopeId) {
        return { status: "rejected", error: "Checkpoint scope does not match." };
      }
      const scopes = Array.isArray(before.checkpointScopes) ? before.checkpointScopes : [];
      const scope = scopes.find((s) => s?.id === target.scopeId);
      if (scopes.length > 0 && !scope) {
        return { status: "rejected", error: "Checkpoint scope was not found." };
      }
      if (typeof scope?.repositoryPath === "string") {
        return {
          status: "rejected",
          error: "Roll back to the thread checkpoint instead of a tracked repository checkpoint.",
        };
      }
      if (target.status !== "ready") {
        return {
          status: "rejected",
          error: `This checkpoint is ${target.status} and cannot be rolled back.`,
        };
      }
      const targetRun =
        runsBefore.find((r) => r?.id === target.runId) ??
        (Number.isSafeInteger(target.appRunOrdinal)
          ? runsBefore.find((r) => r?.ordinal === target.appRunOrdinal)
          : null);
      if (targetRun?.status === "rolled_back") {
        return { status: "rejected", error: "This turn was already rolled back." };
      }

      const targetTurn = Number.isSafeInteger(target.appRunOrdinal) ? target.appRunOrdinal : 0;
      const laterCheckpointsBefore = (before.checkpoints ?? [])
        .filter(
          (c) =>
            c?.scopeId === target.scopeId &&
            c?.status === "ready" &&
            Number.isSafeInteger(c?.appRunOrdinal) &&
            c.appRunOrdinal > targetTurn,
        )
        .map((c) => c.id)
        .sort();
      const laterActiveRuns = runsBefore.filter(
        (r) =>
          Number.isSafeInteger(r?.ordinal) &&
          r.ordinal > targetTurn &&
          r.status !== "rolled_back" &&
          r.status !== "cancelled",
      );
      // Conversation-only rollback to the latest turn with no later turns is already satisfied.
      if (!restoreFiles && laterCheckpointsBefore.length === 0 && laterActiveRuns.length === 0) {
        return { status: "rolled_back" };
      }
      const latestTurn = runsBefore.reduce(
        (max, r) => (Number.isSafeInteger(r?.ordinal) && r.ordinal > max ? r.ordinal : max),
        0,
      );

      const commandId =
        "edge-checkpoint-rollback-" +
        hash([
          e.id,
          a.threadId,
          a.scopeId,
          a.checkpointId,
          restoreFiles,
          before.thread?.rollbackRequestId ?? null,
          latestTurn,
          laterCheckpointsBefore,
        ]);

      const checkOutcome = (after) => {
        if (!after) return null;
        if (after.thread?.rollbackFailure?.requestId === commandId) {
          const msg = reasonText(after.thread.rollbackFailure.message);
          return {
            status: "rejected",
            error: msg || "Could not roll back to this checkpoint.",
          };
        }
        if (after.thread?.rollbackRequestId === commandId) {
          return { status: "rolled_back" };
        }
        if (laterCheckpointsBefore.length > 0) {
          const stillReady = new Set(
            (after.checkpoints ?? [])
              .filter((c) => c?.scopeId === target.scopeId && c?.status === "ready")
              .map((c) => c.id),
          );
          if (laterCheckpointsBefore.every((id) => !stillReady.has(id))) {
            return { status: "rolled_back" };
          }
        }
        return null;
      };

      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "checkpoint.rollback",
          commandId,
          threadId: a.threadId,
          scopeId: a.scopeId,
          checkpointId: a.checkpointId,
          restoreFiles,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost) && !(err instanceof Rejected)) throw err;
        const after = await tryProjection(e, a.threadId);
        const reconciled = checkOutcome(after);
        if (reconciled) return reconciled;
        if (err instanceof Rejected) {
          const reason = reasonText(err.reason);
          return {
            status: "rejected",
            error: "Could not roll back." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown" };
      }

      const after = await tryProjection(e, a.threadId);
      const reconciled = checkOutcome(after);
      if (reconciled) return reconciled;
      return { status: "rolled_back" };
    });
  }

  return { "checkpoint.rollback": rollback };
}
