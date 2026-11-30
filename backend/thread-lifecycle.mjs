// Thread organization and lifecycle operations matching T3 Code orchestration protocol v2:
// pinning (thread.pin / thread.unpin), renaming & title regeneration (thread.metadata.update),
// marking unread (thread.mark-unread), forking (thread.fork), and archiving / unarchiving
// (thread.archive / thread.unarchive / orchestration.getArchivedShellSnapshot).
import { createHash, randomUUID } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";
import { threadRow, unseenCompletion } from "./model.mjs";

const MAX_TITLE_LENGTH = 200;
const MAX_ARCHIVED_THREADS = 200;

const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function reasonText(err) {
  const reason = typeof err?.reason === "string" ? err.reason.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

const latestRun = (runs) =>
  (runs ?? []).reduce(
    (latest, run) => (!latest || (run.ordinal ?? 0) >= (latest.ordinal ?? 0) ? run : latest),
    null,
  );

// Build a shell-compatible entry from a thread projection when a newly forked or unarchived
// thread has not yet arrived on the shell WebSocket stream.
function shellFromProjection(proj) {
  const th = proj?.thread;
  if (!th) return null;
  const runs = proj.runs ?? [];
  const active = runs.findLast((r) =>
    ["preparing", "starting", "running", "waiting", "queued"].includes(r.status),
  );
  const latest = latestRun(runs);
  const pendingReq = (proj.runtimeRequests ?? []).find((r) => r.status === "pending") ?? null;
  return {
    ...th,
    latestRunId: latest?.id ?? null,
    latestRunRequestedAt: latest?.requestedAt ?? null,
    latestRunStartedAt: latest?.startedAt ?? null,
    latestRunCompletedAt: latest?.completedAt ?? null,
    activeRunId: active?.id ?? null,
    status: active?.status ?? (latest?.status === "completed" ? "idle" : latest?.status ?? "idle"),
    pendingRuntimeRequest: pendingReq
      ? { id: pendingReq.id, kind: pendingReq.kind, createdAt: pendingReq.createdAt }
      : null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
  };
}

export function makeThreadLifecycle({
  scoped,
  connect,
  projection,
  authorizedThread,
  applyThread,
  acceptArchived,
  changed,
  environments = new Map(),
  onMarkedUnread,
  removeThread,
}) {
  const inFlight = new Map();

  function track(flightKey, fn) {
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const op = fn();
    inFlight.set(flightKey, op);
    return op.finally(() => inFlight.delete(flightKey));
  }

  function insertProjectionThread(e, proj) {
    const th = proj?.thread;
    if (!th || th.deletedAt || th.archivedAt) return null;
    if (e.shell.has(th.id)) {
      applyThread(e, th.id, th);
    } else {
      const shell = shellFromProjection(proj);
      e.shell.set(th.id, shell);
      e.rows.set(th.id, threadRow(shell, e, e.projects));
      changed();
    }
    return e.rows.get(th.id) ?? null;
  }

  function removeActive(e, threadId) {
    if (removeThread) {
      removeThread(e, threadId);
      return;
    }
    e.shell.delete(threadId);
    e.rows.delete(threadId);
    changed();
  }

  async function tryProjection(e, threadId) {
    try {
      return (await projection(e, threadId)).projection;
    } catch {
      return null;
    }
  }

  function pin(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    if (typeof a.pinned !== "boolean") throw new Error("Choose whether to pin or unpin the thread.");
    const action = a.pinned ? "pin" : "unpin";
    return track(JSON.stringify([e.id, a.threadId, action]), async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const th = before.thread;
      const done = (thread) => (a.pinned ? thread?.pinnedAt != null : thread?.pinnedAt == null);
      const success = a.pinned ? "pinned" : "unpinned";
      if (done(th)) {
        applyThread(e, a.threadId, th);
        return { status: success };
      }
      const commandId =
        "edge-" +
        action +
        "-" +
        hash([e.id, a.threadId, action, th.pinnedAt ?? null, th.pinOrderKey ?? null]);
      const reread = async () => {
        const after = (await tryProjection(e, a.threadId))?.thread ?? null;
        if (done(after)) applyThread(e, a.threadId, after);
        return after;
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: a.pinned ? "thread.pin" : "thread.unpin",
          commandId,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        if (done(await reread())) return { status: success };
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          const failure = a.pinned ? "Failed to pin thread." : "Failed to unpin thread.";
          return { status: "rejected", error: failure + (reason ? " " + reason : "") };
        }
        return { status: "unknown" };
      }
      await reread();
      return { status: success };
    });
  }

  function rename(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    const regenerate = a.regenerate === true;
    if (regenerate && a.title !== undefined)
      throw new Error("Provide either a new title or title regeneration.");
    let title = null;
    if (!regenerate) {
      if (typeof a.title !== "string")
        throw new Error("Provide a new title or request title regeneration.");
      title = a.title.replace(/[\r\n]+/g, " ").trim();
      if (!title) throw new Error("Enter a thread title.");
      if (title.length > MAX_TITLE_LENGTH)
        throw new Error("Keep the thread title under " + MAX_TITLE_LENGTH + " characters.");
    }
    const flightKey = JSON.stringify([e.id, a.threadId, regenerate ? "regenerate" : "rename", title]);
    return track(flightKey, async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const th = before.thread;
      if (!regenerate && th.title === title) {
        applyThread(e, a.threadId, th);
        return { status: "renamed", title };
      }
      const commandId = regenerate
        ? "edge-regenerate-title-" +
          hash([e.id, a.threadId, th.title ?? "", th.titleRegeneration?.requestId ?? null, th.updatedAt ?? null])
        : "edge-rename-" + hash([e.id, a.threadId, title, th.title ?? ""]);
      const landed = (after) =>
        Boolean(after) &&
        (regenerate
          ? after.titleRegeneration?.requestId === commandId || after.title !== th.title
          : after.title === title);
      const reread = async () => {
        const after = (await tryProjection(e, a.threadId))?.thread ?? null;
        if (after) applyThread(e, a.threadId, after);
        return after;
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.metadata.update",
          commandId,
          threadId: a.threadId,
          ...(regenerate ? { regenerateTitle: true } : { title }),
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        const after = await reread();
        if (landed(after))
          return regenerate
            ? { status: "regenerating", title: after.title }
            : { status: "renamed", title: after.title };
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          const failure = regenerate ? "Failed to regenerate title." : "Failed to rename thread.";
          return { status: "rejected", error: failure + (reason ? " " + reason : "") };
        }
        return { status: "unknown" };
      }
      const after = await reread();
      return regenerate
        ? { status: "regenerating", title: after?.title ?? th.title }
        : { status: "renamed", title: after?.title ?? title };
    });
  }

  function markUnread(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    return track(JSON.stringify([e.id, a.threadId, "markUnread"]), async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const th = before.thread;
      const commandId =
        "edge-mark-unread-" + hash([e.id, a.threadId, th.lastVisitedAt ?? null, th.updatedAt ?? null]);
      const landed = (after) => {
        if (!after || after.lastVisitedAt == null) return false;
        if (after.lastVisitedAt !== th.lastVisitedAt) return true;
        const shell = e.shell.get(a.threadId);
        return Boolean(shell && unseenCompletion({ ...shell, lastVisitedAt: after.lastVisitedAt }));
      };
      const reread = async () => {
        const after = (await tryProjection(e, a.threadId))?.thread ?? null;
        if (landed(after)) {
          applyThread(e, a.threadId, after);
          onMarkedUnread?.(e, a.threadId);
        }
        return after;
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.mark-unread",
          commandId,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        if (landed(await reread())) return { status: "unread" };
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          return {
            status: "rejected",
            error: "Failed to mark thread unread." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown" };
      }
      await reread();
      onMarkedUnread?.(e, a.threadId);
      return { status: "unread" };
    });
  }

  function fork(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    if (a.clientId !== undefined && (typeof a.clientId !== "string" || !a.clientId.trim() || a.clientId.length > 200))
      throw new Error("Invalid fork identifier.");
    const clientId = a.clientId ? a.clientId.trim() : randomUUID();
    const digest = hash([e.id, a.threadId, clientId]);
    const targetThreadId = "edge-fork-" + digest;
    const commandId = "edge-fork-cmd-" + digest;
    const customTitle =
      typeof a.title === "string" && a.title.replace(/[\r\n]+/g, " ").trim()
        ? a.title.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_TITLE_LENGTH)
        : undefined;
    return track(JSON.stringify([e.id, a.threadId, "fork", clientId]), async () => {
      const sock = await connect(e);
      await projection(e, a.threadId);
      authorizedThread(e, a.threadId);
      const reconcile = async () => {
        const proj = await tryProjection(e, targetThreadId);
        const row = insertProjectionThread(e, proj);
        return row ? { status: "forked", threadId: targetThreadId, thread: row } : null;
      };
      const existing = await reconcile();
      if (existing) return existing;
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.fork",
          commandId,
          createdBy: "user",
          creationSource: "web",
          sourceThreadId: a.threadId,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          ...(customTitle ? { title: customTitle } : {}),
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        const recovered = await reconcile();
        if (recovered) return recovered;
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          return {
            status: "rejected",
            error: "Failed to fork thread." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown", threadId: targetThreadId };
      }
      return (await reconcile()) || { status: "unknown", threadId: targetThreadId };
    });
  }

  function archive(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    return track(JSON.stringify([e.id, a.threadId, "archive"]), async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const th = before.thread;
      if (th.archivedAt != null) {
        removeActive(e, a.threadId);
        return { status: "archived" };
      }
      const commandId = "edge-archive-" + hash([e.id, a.threadId, th.updatedAt ?? null]);
      const rereadArchived = async () => {
        const after = (await tryProjection(e, a.threadId))?.thread ?? null;
        if (after?.archivedAt != null) {
          removeActive(e, a.threadId);
          return true;
        }
        return false;
      };
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.archive",
          commandId,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        if (await rereadArchived()) return { status: "archived" };
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          return {
            status: "rejected",
            error: "Failed to archive thread." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown" };
      }
      await rereadArchived();
      removeActive(e, a.threadId);
      return { status: "archived" };
    });
  }

  function unarchive(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    return track(JSON.stringify([e.id, a.threadId, "unarchive"]), async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      const th = before?.thread;
      if (!th || th.deletedAt)
        throw new Error("Thread was deleted or is no longer available.");
      if (th.lineage?.relationshipToParent === "subagent")
        throw new Error("This subagent is read-only. Reply to its parent thread.");
      const reconcile = async () => {
        const proj = await tryProjection(e, a.threadId);
        if (!proj?.thread || proj.thread.deletedAt || proj.thread.archivedAt != null) return null;
        const row = insertProjectionThread(e, proj);
        return row ? { status: "unarchived", threadId: a.threadId, thread: row } : null;
      };
      if (th.archivedAt == null) {
        const row = insertProjectionThread(e, before);
        return { status: "unarchived", threadId: a.threadId, thread: row };
      }
      const commandId = "edge-unarchive-" + hash([e.id, a.threadId, th.archivedAt]);
      try {
        await sock.call("orchestration.dispatchCommand", {
          type: "thread.unarchive",
          commandId,
          threadId: a.threadId,
        });
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        const recovered = await reconcile();
        if (recovered) return recovered;
        if (err instanceof Rejected) {
          const reason = reasonText(err);
          return {
            status: "rejected",
            error: "Failed to unarchive thread." + (reason ? " " + reason : ""),
          };
        }
        return { status: "unknown", threadId: a.threadId };
      }
      return (await reconcile()) || { status: "unknown", threadId: a.threadId };
    });
  }

  async function archived(a = {}) {
    const targets = a.environmentId
      ? [scoped(a)]
      : [...environments.values()].filter((e) => e.online);
    const all = [];
    const errors = [];
    await Promise.all(
      targets.map(async (e) => {
        try {
          const sock = await connect(e);
          const snap = await sock.call("orchestration.getArchivedShellSnapshot", {});
          const rows = acceptArchived
            ? acceptArchived(e, snap)
            : normalizeArchived(e, snap);
          all.push(...rows);
        } catch (err) {
          errors.push({
            environmentId: e.id,
            name: e.name || e.id,
            error:
              err instanceof Rejected && reasonText(err)
                ? reasonText(err)
                : String(err?.message || "Could not load archived threads."),
          });
        }
      }),
    );
    all.sort((a, b) => {
      const aTime = Date.parse(a.archivedAt || a.updatedAt || "") || 0;
      const bTime = Date.parse(b.archivedAt || b.updatedAt || "") || 0;
      if (bTime !== aTime) return bTime - aTime;
      return String(a.id).localeCompare(String(b.id)) ||
        String(a.environmentId).localeCompare(String(b.environmentId));
    });
    return {
      threads: all.slice(0, MAX_ARCHIVED_THREADS),
      total: all.length,
      truncated: all.length > MAX_ARCHIVED_THREADS,
      errors,
    };
  }

  return {
    "thread.pin": pin,
    "thread.rename": rename,
    "thread.markUnread": markUnread,
    "thread.fork": fork,
    "thread.archive": archive,
    "thread.unarchive": unarchive,
    "threads.archived": archived,
  };
}

export function normalizeArchived(e, snap) {
  if (!snap || !Array.isArray(snap.threads))
    throw new Error("Incompatible T3 archived shell snapshot.");
  const projects = new Map(e.projects);
  for (const p of Array.isArray(snap.projects) ? snap.projects : [])
    if (p?.id) projects.set(p.id, p);
  return snap.threads
    .filter((t) => t && !t.deletedAt && t.archivedAt != null && t.lineage?.relationshipToParent !== "subagent")
    .map((t) => ({
      ...threadRow(t, e, projects),
      archivedAt: t.archivedAt ?? null,
    }));
}
