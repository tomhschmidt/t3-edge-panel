import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { Socket, request, Rejected, ConnectionLost } from "./rpc.mjs";
import { detail, rawToolDetail, threadRow, unseenCompletion } from "./model.mjs";
import { makeCreationOperations } from "./creation.mjs";
import { makeQuestionOperations } from "./questions.mjs";
import { makePlanOperations } from "./proposed-plan.mjs";
import { makeQueuedOperations } from "./queued.mjs";
import { makeVoiceOperations } from "./speech.mjs";
import { makeInterrupt } from "./interrupt.mjs";
import { makeTriage } from "./triage.mjs";
import { makeThreadLifecycle, normalizeArchived } from "./thread-lifecycle.mjs";
import { makeLimitRecovery } from "./limit-recovery.mjs";
import { makeThreadSettings } from "./thread-settings.mjs";
import { makeCommandOutput } from "./command-output.mjs";
import { makeSubagentControls, subagentLineage } from "./subagent-controls.mjs";
import { makeChanges } from "./changes.mjs";
import { makeCheckpoints } from "./checkpoints.mjs";
import { makePullRequestOperations } from "./pull-requests.mjs";
import { makeAttachments } from "./attachments.mjs";
import { makeComposerHelpers } from "./composer-helpers.mjs";
import { makeWorkspaceTools } from "./workspace-tools.mjs";
import { makeSearchOperations, normalizeOlderSettled } from "./search.mjs";
import { providerCatalog, projectIcon } from "./identity.mjs";

import { createUsageLimits, resolveHostUsage, serverUsageReadings } from "./usage-limits.mjs";
import { readCodexLimits } from "./usage-codex.mjs";
import { readClaudeLimits } from "./usage-claude.mjs";
import { readGeminiLimits } from "./usage-gemini.mjs";

const usageLimits = createUsageLimits({
  codex: readCodexLimits, claude: readClaudeLimits, gemini: readGeminiLimits,
}, changed);
// The MacBook's own T3 server, as for dictation (speech.mjs).
const localOrigin = "http://127.0.0.1:3773";

const base =
  process.env.T3_EDGE_DATA_DIR ||
  path.join(os.homedir(), "Library/Application Support/T3 Edge Panel");
const registry = path.join(base, "environments.json");
const envs = new Map(),
  keyRequests = new Map(),
  sends = new Map();
let selected = null,
  selectionGeneration = 0,
  initialized = false,
  saving = Promise.resolve(),
  pendingChange = false;
const now = () => new Date().toISOString();
const output = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const creation = makeCreationOperations({base, scoped, connect, projection, changed});
const questions = makeQuestionOperations({scoped, connect, projection, authorizedThread});
const plans = makePlanOperations({scoped, connect, projection, authorizedThread});
const queuedReplies = makeQueuedOperations({scoped, connect, projection, authorizedThread});
const commandOutput = makeCommandOutput({scoped, connect, output});
const subagents = makeSubagentControls({scoped, connect, projection, authorizedThread, detail});
const threadChanges = makeChanges({scoped, connect});
const checkpoints = makeCheckpoints({scoped, connect, projection, authorizedThread});
const composerHelpers = makeComposerHelpers({scoped, connect, projection, changed});
const search = makeSearchOperations({ scoped, connect, projection, environments: envs, changed });
const voice = makeVoiceOperations({
  environments: envs,
  connect,
  getCookie,
  output,
});
function changed() {
  if (pendingChange) return;
  pendingChange = true;
  setTimeout(() => {
    pendingChange = false;
    output({ event: "changed" });
  }, 180).unref();
}
function credential(action, key, value) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      keyRequests.delete(id);
      reject(new Error("Panel Keychain request timed out."));
    }, 15000);
    keyRequests.set(id, (msg) => {
      clearTimeout(timer);
      msg.error
        ? reject(new Error("Unable to access the panel Keychain."))
        : resolve(msg.value ?? null);
    });
    output({
      event: "credential",
      id,
      action,
      key,
      ...(value !== undefined ? { value } : {}),
    });
  });
}
function safeOrigin(raw) {
  const u = new URL(raw);
  if (
    u.username ||
    u.password ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw new Error("Use an HTTPS T3 address or a local loopback address.");
  return u.origin;
}
const tokenKey = (id) => "browser-session:" + id;
function environment(host) {
  return {
    ...host,
    rows: new Map((host.threads ?? []).map((t) => [t.id, t])),
    projects: new Map(),
    providers: new Map(),
    favicons: new Map(),
    shell: new Map(),
    online: false,
    socket: null,
    standby: null,
    refresh: null,
    retryAt: 0,
    unsubscribe: null,
    streamedThread: null,
    streamSeq: 0,
    cookie: null,
    usage: null,
    promptSuggestion: null,
    olderSettled: null,
  };
}
function store() {
  const records = [...envs.values()].map((e) => ({
    id: e.id,
    origin: e.origin,
    name: e.name,
    asOf: e.asOf,
    threads: [...e.rows.values()],
  }));
  const data = JSON.stringify(records);
  saving = saving
    .catch(() => {})
    .then(async () => {
      await mkdir(base, { recursive: true, mode: 0o700 });
      const tmp = registry + "." + randomUUID();
      await writeFile(tmp, data, { mode: 0o600, flag: "wx" });
      await rename(tmp, registry);
    });
  return saving;
}
async function getCookie(env) {
  if (env.cookie) return env.cookie;
  const raw = await credential("get", tokenKey(env.id));
  if (!raw) throw new Error("Pair this environment to authorize the panel.");
  const c = JSON.parse(raw);
  // Credentials are usable only on the origin from which they were issued.
  if (c.origin !== env.origin || !c.value || !c.name)
    throw new Error("Re-pair the changed environment address.");
  return (env.cookie = c);
}
async function json(e, path, opts = {}) {
  return (
    await request(e.origin, path, { ...opts, cookie: await getCookie(e) })
  ).json();
}
function acceptShell(e, snap) {
  if (!Array.isArray(snap.threads) || !Array.isArray(snap.projects))
    throw new Error("Incompatible T3 shell snapshot.");
  e.projects = new Map(snap.projects.map((p) => [p.id, p]));
  e.shell = new Map(
    snap.threads
      .filter((t) => !t.deletedAt && !t.archivedAt)
      .map((t) => [t.id, t]),
  );
  e.rows = new Map(
    [...e.shell].map(([id, t]) => [id, threadRow(t, e, e.projects)]),
  );
  e.olderSettled = normalizeOlderSettled(snap.olderSettled);
  search?.resetEnvironment(e);
  e.streamSeq = snap.snapshotSequence;
  e.asOf = now();
  e.error = null;
  e.online = true;
}
async function refreshShell(e) {
  if (e.refresh) return e.refresh;
  e.refresh = (async () => {
    const descriptor = await request(e.origin, "/.well-known/t3/environment", {
      timeout: 6000,
    }).then((r) => r.json());
    if (
      descriptor.environmentId !== e.id ||
      descriptor.orchestrationProtocolVersion !== 2
    )
      throw new Error(
        "The server identity or protocol changed; confirm the environment in T3.",
      );
    acceptShell(e, await json(e, "/api/orchestration/shell"));
    await store();
  })().finally(() => {
    e.refresh = null;
  });
  return e.refresh;
}
// A subagent's state reads its parent's shell (model.mjs subagentActive), so a parent's update
// re-derives its children's rows.
function refreshChildren(e, parentId) {
  for (const [id, t] of e.shell)
    if (t.lineage?.parentThreadId === parentId && t.lineage.relationshipToParent === "subagent")
      e.rows.set(id, threadRow(t, e, e.projects));
}
// A subagent's approval raises the hands of the threads above it (subagent-controls.mjs).
function refreshAncestors(e, parentId) {
  for (const id of subagentLineage(e.shell, parentId))
    if (e.shell.has(id)) e.rows.set(id, threadRow(e.shell.get(id), e, e.projects));
}
function onShell(e, ev) {
  if (ev.kind === "synchronized") return;
  if (ev.kind === "snapshot-required") {
    e.socket?.socket.close();
    return;
  }
  if (ev.kind === "snapshot") {
    // T3 sends a second snapshot with repository identities only. Its empty
    // thread arrays are intentional and never replace the authoritative shell.
    if (ev.resolvedRepositoryIdentityRoots !== undefined) {
      for (const project of ev.snapshot.projects)
        e.projects.set(project.id, project);
      for (const [id, t] of e.shell)
        e.rows.set(id, threadRow(t, e, e.projects));
      changed();
      return;
    }
    acceptShell(e, ev.snapshot);
  } else if (ev.kind === "thread.updated") {
    const t = ev.thread;
    if (ev.location === "active" && !t.archivedAt && !t.deletedAt) {
      e.shell.set(t.id, t);
      e.rows.set(t.id, threadRow(t, e, e.projects));
      refreshChildren(e, t.id);
      refreshAncestors(e, t.lineage?.parentThreadId);
      if (viewing?.env === e && viewing.threadId === t.id) evaluateVisit(viewing);
    } else {
      e.shell.delete(t.id);
      e.rows.delete(t.id);
      if (selected?.env === e && selected.id === t.id) composerHelpers.clearSuggestion(e);
      refreshChildren(e, t.id);
      refreshAncestors(e, t.lineage?.parentThreadId);
    }
  } else if (ev.kind === "thread.removed" && ev.location === "active") {
    const parentId = e.shell.get(ev.threadId)?.lineage?.parentThreadId;
    e.shell.delete(ev.threadId);
    e.rows.delete(ev.threadId);
    if (selected?.env === e && selected.id === ev.threadId) composerHelpers.clearSuggestion(e);
    refreshChildren(e, ev.threadId);
    refreshAncestors(e, parentId);
  } else if (ev.kind === "project.updated") {
    e.favicons.delete(ev.project.id);
    e.projects.set(ev.project.id, ev.project);
    for (const [id, t] of e.shell)
      if (t.projectId === ev.project.id)
        e.rows.set(id, threadRow(t, e, e.projects));
  } else if (ev.kind === "project.removed") {
    e.favicons.delete(ev.projectId);
    e.projects.delete(ev.projectId);
  } else return;
  e.asOf = now();
  e.streamSeq = ev.sequence ?? e.streamSeq;
  if (!e.cacheTimer)
    e.cacheTimer = setTimeout(() => {
      e.cacheTimer = null;
      void store().catch(() => {});
    }, 1800);
  changed();
}
function setOffline(e, err) {
  e.online = false;
  e.error = err?.message?.startsWith("T3 returned HTTP 401")
    ? "Pair again to renew access."
    : /^(Pair |The server identity|Re-pair the changed)/.test(
          err?.message ?? "",
        )
      ? err.message
      : "Environment unreachable. Last known threads are shown.";
  e.retryAt = Date.now() + 5000;
  changed();
}
async function connect(e) {
  if (e.socket?.socket.readyState === 1) return e.socket;
  if (e.standby) return e.standby;
  e.standby = (async () => {
    await refreshShell(e);
    if (envs.get(e.id) !== e) throw new Error("Environment was removed.");
    const sock = await Socket.connect(e, (closed) => {
      if (e.socket !== closed) return;
      e.socket = null;
      e.streamedThread = null;
      e.usage = null;
      e.commandOutputStreaming = undefined;
      e.unsubscribe = null;
      composerHelpers.clearSuggestion(e);
      if (envs.get(e.id) !== e) return;
      setOffline(e);
      ensureLater(e);
    });
    if (envs.get(e.id) !== e) {
      sock.socket.close();
      throw new Error("Environment was removed.");
    }
    e.socket = sock;
    // Catalog hydration is independent of shell readiness. Only labels and the
    // provider driver are retained; machine configuration stays in this process.
    void sock
      .call("server.getConfig", {})
      .then((config) => {
        if (e.socket !== sock) return;
        e.providers = providerCatalog(config);
        e.commandOutputStreaming = config?.environment?.capabilities?.commandOutputStreaming === true;
        for (const [id, t] of e.shell)
          e.rows.set(id, threadRow(t, e, e.projects));
        changed();
        return store();
      })
      .catch(() => {});
    watchUsage(e, sock);
    sock.listen(
      "orchestration.subscribeShell",
      { afterSequence: e.streamSeq, httpSnapshotFallback: true },
      (ev) => onShell(e, ev),
      () => sock.socket.close(),
    );
    e.retryAt = 0;
    changed();
    return sock;
  })()
    .catch((err) => {
      if (envs.get(e.id) === e) setOffline(e, err);
      throw err;
    })
    .finally(() => {
      e.standby = null;
    });
  return e.standby;
}
// Provider usage limits as the host's T3 server reports them, through the
// stream upstream web uses. Only display-safe readings are kept, in memory.
function watchUsage(e, sock) {
  const accept = (providers) => {
    if (e.socket !== sock) return;
    const next = serverUsageReadings(providers);
    if (JSON.stringify(next) === JSON.stringify(e.usage)) return;
    e.usage = next;
    changed();
  };
  sock.listen(
    "subscribeServerConfig",
    // Deltas omit unchanged model, command and skill lists, never usageLimits.
    { providerStatusDeltas: true },
    (ev) => {
      if (ev?.type === "snapshot") accept(ev.config?.providers);
      else if (ev?.type === "providerStatuses" || ev?.type === "providerStatusDeltas")
        accept(ev.payload?.providers);
    },
    // A server that ends or declines the stream leaves this Mac's readers in place.
    () => {
      if (e.socket !== sock || !e.usage) return;
      e.usage = null;
      changed();
    },
  );
}
function ensureLater(e) {
  if (!e.online && !e.standby && Date.now() >= e.retryAt)
    void connect(e).catch(() => {});
}
const initializedPromise = (async () => {
  let rows;
  try {
    rows = JSON.parse(await readFile(registry, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT")
      throw new Error("Could not read the panel environment registry.");
    rows = [];
  }
  for (const r of rows) envs.set(r.id, environment(r));
  initialized = true;
})();
function scoped(a) {
  const e = envs.get(a.environmentId);
  if (!e) throw new Error("Select a paired environment.");
  if (
    a.threadId !== undefined &&
    (!a.threadId || typeof a.threadId !== "string")
  )
    throw new Error("Select a valid thread.");
  return e;
}
function state() {
  for (const e of envs.values()) ensureLater(e);
  return {
    environments: [...envs.values()].map(
      ({ id, name, online, asOf, error, olderSettled }) => ({
        id,
        name,
        online,
        asOf,
        error,
        olderSettledCount: online ? (olderSettled?.totalCount ?? 0) : 0,
      }),
    ),
    threads: [...envs.values()]
      .flatMap((e) => [...e.rows.values()])
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
  };
}
async function pair(a) {
  let raw = new URL(String(a.url).trim());
  if (/^t3code(?:-[a-z]+)?:$/.test(raw.protocol) && raw.host === "pair") {
    const nested = raw.searchParams.get("pairingUrl");
    if (!nested) throw new Error("Incomplete T3 pairing link.");
    raw = new URL(nested);
  }
  const hosted =
    raw.hostname === "app.t3.codes" && raw.searchParams.get("host");
  const origin = safeOrigin(hosted || raw.href);
  const token =
    a.token ||
    new URLSearchParams(raw.hash.slice(1)).get("token") ||
    raw.searchParams.get("token");
  if (!token)
    throw new Error("Enter a T3 pairing token or its full pairing link.");
  const d = await request(origin, "/.well-known/t3/environment").then((r) =>
    r.json(),
  );
  if (!d.environmentId || d.orchestrationProtocolVersion !== 2)
    throw new Error(
      "Requires a T3 server compatible with orchestration protocol 2.",
    );
  const res = await request(origin, "/api/auth/browser-session", {
    body: { credential: token },
  });
  const header = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("t3_session"));
  const m = header?.match(/^([^=;]+)=([^;]+)/);
  if (!m || !/(?:^|;)\s*HttpOnly(?:;|$)/i.test(header))
    throw new Error("T3 did not issue its own session cookie.");
  const cookie = {
    name: m[1],
    value: m[2],
    path: "/",
    secure: origin.startsWith("https:"),
    httpOnly: true,
    origin,
  };
  await credential("set", tokenKey(d.environmentId), JSON.stringify(cookie));
  const old = envs.get(d.environmentId);
  if (old?.socket) {
    composerHelpers.clearSuggestion(old);
    old.socket.socket.close();
    old.socket = null;
  }
  const e = environment({
    id: d.environmentId,
    name: d.label,
    origin,
    asOf: old?.asOf,
    threads: old ? [...old.rows.values()] : [],
  });
  e.cookie = cookie;
  envs.set(e.id, e);
  await store();
  await connect(e);
  return { id: e.id, name: e.name, online: true };
}
async function unpair(a) {
  const e = scoped(a);
  if (e.cacheTimer) {
    clearTimeout(e.cacheTimer);
    e.cacheTimer = null;
  }
  if (selected?.env === e) {
    try {
      e.unsubscribe?.();
    } catch {}
    e.unsubscribe = null;
    selected = null;
  }
  if (viewing?.env === e) {
    clearTimeout(viewing.timer);
    viewing = null;
  }
  composerHelpers.clearSuggestion(e);
  search?.resetEnvironment(e);
  envs.delete(e.id);
  e.online = false;
  e.cookie = null;
  e.usage = null;
  const sock = e.socket;
  e.socket = null;
  if (sock) {
    try {
      sock.socket.close();
    } catch {}
  }
  threadChanges.clear();
  try {
    await credential("delete", tokenKey(e.id));
  } catch {}
  await store();
  changed();
  return { ok: true };
}
async function projection(e, id) {
  const snap = await json(
    e,
    "/api/orchestration/threads/" + encodeURIComponent(id),
  );
  if (snap.projection?.thread?.id !== id)
    throw new Error("T3 returned an unexpected thread.");
  return snap;
}
async function getThread(a) {
  const e = scoped(a);
  const generation = ++selectionGeneration;
  const sock = await connect(e);
  const snap = await projection(e, a.threadId);
  if (!e.shell.has(a.threadId)) search.promoteThread(e, a.threadId, snap);
  if (
    generation === selectionGeneration &&
    (selected?.env !== e || selected.id !== a.threadId || !e.unsubscribe)
  ) {
    if (selected) {
      selected.env.unsubscribe?.();
      selected.env.unsubscribe = null;
      composerHelpers.clearSuggestion(selected.env);
    }
    const current = { env: e, id: a.threadId };
    selected = current;
    commandOutput.retain(e, a.threadId);
    if (!e.rows.get(a.threadId)?.readOnly) {
      composerHelpers.watchSuggestion(e, sock, a.threadId);
    } else {
      composerHelpers.clearSuggestion(e);
    }
    e.unsubscribe = sock.listen(
      "orchestration.subscribeThread",
      { threadId: a.threadId, afterSequence: snap.snapshotSequence },
      (event) => {
        if (
          event.kind !== "synchronized" &&
          selected?.env === e &&
          selected.id === a.threadId
        )
          changed();
      },
      () => {
        if (selected === current) e.unsubscribe = null;
      },
    );
  }
  const info = await subagents.withSubagents(e, a.threadId, detail(snap, { shell: e.shell?.get(a.threadId), providers: e.providers }));
  const row = e.rows.get(a.threadId);
  if (row) row.canSteer = info.canSteer;
  const promptSuggestion = composerHelpers.currentSuggestion(e, a.threadId, snap);
  return {
    ...info,
    ...(promptSuggestion ? { promptSuggestion } : {}),
    thread: row,
  };
}
function authorizedThread(e, id) {
  const row = e.rows.get(id);
  if (!row)
    throw new Error("Thread is archived, deleted or no longer available.");
  if (row.readOnly)
    throw new Error("This subagent is read-only. Reply to its parent thread.");
  return row;
}
async function send(a) {
  if (
    typeof a.clientId !== "string" ||
    !a.clientId ||
    typeof a.text !== "string" ||
    !a.text.trim()
  )
    throw new Error("A reply and draft identifier are required.");
  const e = scoped(a);
  const id = createHash("sha256")
    .update(JSON.stringify([e.id, a.threadId, a.clientId]))
    .digest("hex");
  const mid = "edge-message-" + id;
  // An interrupted acknowledgement may be retried after app relaunch with the same command/message IDs.
  const sent = sends.get(id);
  if (sent) {
    if (sent.text !== a.text)
      throw new Error("Draft ID was reused with different text.");
    return sent.promise;
  }
  const operation = (async () => {
    const sock = await connect(e);
    const snap = await projection(e, a.threadId);
    authorizedThread(e, a.threadId);
    const existing = snap.projection.messages.find((m) => m.id === mid);
    if (existing) {
      if (existing.text !== a.text)
        throw new Error("Draft ID already belongs to a different message.");
      return { id: mid, status: statusForMessage(snap.projection, existing) };
    }
    const info = detail(snap);
    if (a.mode === "steer") {
      if (!a.expectedRunId || a.expectedRunId !== info.activeRunId)
        return {
          id: mid,
          status: "rejected",
          error:
            "The selected run changed or ended. Review the current thread before steering.",
        };
      if (!info.canSteer)
        return {
          id: mid,
          status: "rejected",
          error: "This run does not currently support steering.",
        };
    }
    const queued = a.mode !== "steer" && Boolean(info.activeRunId);
    const dispatchMode =
      a.mode === "steer"
        ? { type: "steer_active", targetRunId: a.expectedRunId }
        : { type: queued ? "queue_after_active" : "start_immediately" };
    const cmd = {
      type: "message.dispatch",
      commandId: "edge-command-" + id,
      threadId: a.threadId,
      messageId: mid,
      createdBy: "user",
      creationSource: "web",
      text: a.text,
      attachments: [],
      dispatchMode,
      // A deliveryIntent of "steer" instructs T3 to retarget the newest run.
      // Omitting it binds this command to the confirmed targetRunId.
      ...(queued ? { explicitQueue: true } : {}),
    };
    try {
      await sock.call("orchestration.dispatchCommand", cmd);
    } catch (err) {
      if (!(err instanceof ConnectionLost)) throw err;
      try {
        const after = await projection(e, a.threadId),
          msg = after.projection.messages.find((m) => m.id === mid);
        if (msg)
          return { id: mid, status: statusForMessage(after.projection, msg) };
      } catch {}
      return { id: mid, status: "unknown" };
    }
    try {
      const after = await projection(e, a.threadId);
      const saved = after.projection.messages.find((m) => m.id === mid);
      if (saved)
        return { id: mid, status: statusForMessage(after.projection, saved) };
    } catch {}
    return { id: mid, status: "accepted" };
  })();
  sends.set(id, { text: a.text, promise: operation });
  try {
    return await operation;
  } finally {
    sends.delete(id);
  }
}
function statusForMessage(p, m) {
  const run = p.runs?.find((r) => r.id === m.runId || r.userMessageId === m.id);
  if (!run?.status) return "accepted";
  // Removed from the queue before it started (queued-run.cancel); it was never delivered.
  if (run.status === "cancelled" && !run.startedAt && m.runId === run.id) return "withdrawn";
  return run.status === "queued" ? "queued" : "sent";
}
async function approve(a) {
  const e = scoped(a),
    sock = await connect(e);
  const snap = await projection(e, a.threadId);
  subagents.authorizeApproval(e, a, snap);
  const entry = detail(snap).approvals.find((v) => v.id === a.requestId);
  if (!entry)
    throw new Error(
      "This request was answered or expired. Refresh the thread.",
    );
  if (a.expectedRevision !== undefined && a.expectedRevision !== entry.revision)
    throw new Error("The request changed. Review its latest details before deciding.");
  if (!entry.options.some((v) => v.id === a.decision))
    throw new Error(
      "This decision is unavailable; inspect the request in Full workspace.",
    );
  let feedback = "";
  if (a.feedback !== undefined && a.feedback !== null) {
    if (typeof a.feedback !== "string")
      throw new Error("Approval feedback must be text.");
    feedback = a.feedback.trim();
    if (feedback.length > 2000)
      throw new Error("Approval feedback must be 2000 characters or fewer.");
  }
  const hashInput = feedback
    ? [e.id, a.threadId, a.requestId, a.decision, feedback]
    : [e.id, a.threadId, a.requestId, a.decision];
  const id = createHash("sha256")
    .update(JSON.stringify(hashInput))
    .digest("hex");
  await sock.call("orchestration.dispatchCommand", {
    type: "runtime-request.respond",
    commandId: "edge-decision-" + id,
    threadId: a.threadId,
    requestId: a.requestId,
    decision: a.decision,
    ...(feedback ? { feedback } : {}),
  });
  return { ok: true };
}
// Read receipts follow T3 0.1.13's thread visit tracker
// (packages/client-runtime/src/state/threadVisits.ts): the watermark is the shell's
// updatedAt, an open is sent once per selection, and later activity on the viewed
// thread is visited at most every 10 s unless a run completed unseen.
const VISIT_THROTTLE_MS = Number(process.env.T3_EDGE_VISIT_THROTTLE_MS) || 10_000;
let viewing = null;
function visitCommandId(e, threadId, visitedAt, openId) {
  return "edge-visit-" + createHash("sha256")
    .update(JSON.stringify([e.id, threadId, visitedAt, openId ?? null]))
    .digest("hex");
}
function acceptVisit(e, threadId, visitedAt) {
  const t = e.shell.get(threadId);
  if (!t || (t.lastVisitedAt && Date.parse(t.lastVisitedAt) >= Date.parse(visitedAt))) return;
  // The shell stream echoes the receipt; apply it now so the row clears without waiting.
  const next = { ...t, lastVisitedAt: visitedAt };
  e.shell.set(threadId, next);
  e.rows.set(threadId, threadRow(next, e, e.projects));
  changed();
}
function evaluateVisit(v) {
  clearTimeout(v.timer);
  v.timer = null;
  if (viewing !== v) return "skipped";
  // The settled dispatch re-evaluates, carrying any open that arrived meanwhile.
  if (v.inFlight) return "pending";
  const { env: e, threadId } = v;
  const t = e.shell.get(threadId);
  const sock = e.socket;
  if (!t || !e.online || sock?.socket.readyState !== 1) return "skipped";
  // Servers without visit tracking omit lastVisitedAt; T3 keeps a local watermark there instead.
  if (t.lastVisitedAt === undefined) return "unsupported";
  const visitedAt = t.updatedAt;
  const updated = Date.parse(visitedAt);
  if (Number.isNaN(updated)) return "skipped";
  const opened = v.openId !== null;
  const visited = t.lastVisitedAt ? Date.parse(t.lastVisitedAt) : NaN;
  if (!opened) {
    if (!Number.isNaN(visited) && visited >= updated) return "current";
    if (v.sent !== null && Date.parse(v.sent) >= updated) return "current";
    const elapsed = Date.now() - v.lastAt;
    if (!unseenCompletion(t) && elapsed < VISIT_THROTTLE_MS) {
      v.timer = setTimeout(() => evaluateVisit(v), VISIT_THROTTLE_MS - elapsed);
      v.timer.unref?.();
      return "scheduled";
    }
  }
  const openId = v.openId;
  v.openId = null;
  v.inFlight = true;
  v.lastAt = Date.now();
  sock
    .call("orchestration.dispatchCommand", {
      type: "thread.visit",
      // Retrying one watermark (or one open) replays the same receipt instead of a second visit.
      commandId: visitCommandId(e, threadId, visitedAt, openId),
      threadId,
      visitedAt,
      ...(opened ? { opened: true } : {}),
    })
    .then(
      () => {
        v.sent = visitedAt;
        acceptVisit(e, threadId, visitedAt);
      },
      () => {
        // Read state is best effort. Keep the open so it rides on the next visit.
        if (opened && v.openId === null) v.openId = openId;
      },
    )
    .finally(() => {
      v.inFlight = false;
      if (viewing === v && (v.openId !== null || e.shell.get(threadId)?.updatedAt !== visitedAt))
        evaluateVisit(v);
    });
  return "sent";
}
// Never awaited by thread selection and never surfaced as an error to the reader.
function visit(a) {
  if (a.viewing === false) {
    if (viewing) clearTimeout(viewing.timer);
    viewing = null;
    return { status: "stopped" };
  }
  const e = scoped(a);
  if (!a.threadId) throw new Error("Select a valid thread.");
  if (viewing?.env !== e || viewing.threadId !== a.threadId) {
    if (viewing) clearTimeout(viewing.timer);
    viewing = { env: e, threadId: a.threadId, openId: null, sent: null, lastAt: 0, timer: null, inFlight: false };
  }
  if (a.opened === true)
    viewing.openId = typeof a.openId === "string" && a.openId && a.openId.length <= 128
      ? a.openId : randomUUID();
  return { status: evaluateVisit(viewing) };
}
const interrupt = makeInterrupt({ scoped, connect, projection, authorizedThread });
// Apply lifecycle, triage, settings, git, PR and metadata fields from a fresh projection; the shell stream echoes them later.
function applyThread(e, threadId, thread) {
  const t = e.shell.get(threadId);
  if (!t || !thread || Date.parse(thread.updatedAt) < Date.parse(t.updatedAt)) return;
  const next = { ...t };
  for (const field of [
    "title",
    "settledOverride",
    "settledAt",
    "unsettledAt",
    "snoozedUntil",
    "snoozedAt",
    "pinnedAt",
    "pinOrderKey",
    "lastVisitedAt",
    "titleRegeneration",
    "limitRecovery",
    "modelSelection",
    "providerInstanceId",
    "runtimeMode",
    "interactionMode",
    "branch",
    "worktreePath",
    "pullRequests",
    "linkedPullRequest",
    "branchPullRequest",
    "issues",
    "goal",
    "updatedAt",
  ])
    if (thread[field] !== undefined) next[field] = thread[field];
  e.shell.set(threadId, next);
  e.rows.set(threadId, threadRow(next, e, e.projects));
  changed();
}
function acceptArchived(e, snap) {
  return normalizeArchived(e, snap);
}
function onMarkedUnread(e, threadId) {
  if (viewing?.env === e && viewing.threadId === threadId) {
    clearTimeout(viewing.timer);
    viewing.timer = null;
    viewing.openId = null;
    const updatedAt = e.shell.get(threadId)?.updatedAt;
    if (updatedAt) viewing.sent = updatedAt;
  }
}
function removeThread(e, threadId) {
  const parentId = e.shell.get(threadId)?.lineage?.parentThreadId;
  e.shell.delete(threadId);
  e.rows.delete(threadId);
  if (selected?.env === e && selected.id === threadId) composerHelpers.clearSuggestion(e);
  refreshChildren(e, threadId);
  refreshAncestors(e, parentId);
  changed();
}
const triage = makeTriage({ scoped, connect, projection, authorizedThread, applyThread });
const threadLifecycle = makeThreadLifecycle({
  scoped,
  connect,
  projection,
  authorizedThread,
  applyThread,
  acceptArchived,
  changed,
  environments: envs,
  onMarkedUnread,
  removeThread,
});
const limitRecovery = makeLimitRecovery({ scoped, connect, projection, authorizedThread, applyThread });
const threadSettings = makeThreadSettings({ scoped, connect, projection, authorizedThread, applyThread });
const pullRequests = makePullRequestOperations({ scoped, connect, projection, authorizedThread, applyThread });
const attachments = makeAttachments({ scoped, connect, projection, getCookie });
const workspaceTools = makeWorkspaceTools({ scoped, connect, projection, authorizedThread });
async function operation(op, a) {
  await initializedPromise;
  switch (op) {
    case "creationOptions":
    case "launchThread":
      return creation[op](a);
    case "voice.start":
    case "voice.audio":
    case "voice.stop":
    case "voice.cancel":
      return voice(op, a);
    case "snapshot":
    case "init":
      if (a.waitForConnections === true) {
        let timer;
        try {
          await Promise.race([
            Promise.allSettled([...envs.values()].map(connect)),
            new Promise((resolve) => {
              timer = setTimeout(resolve, 10000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      return a.includeUsageLimits === true ? { ...state(), usageLimits: resolveHostUsage({
        local: usageLimits(), environments: envs.values(), localOrigin,
      }) } : state();
    case "pair":
      return pair(a);
    case "unpair":
      return unpair(a);
    case "thread":
      return getThread(a);
    case "toolDetail": {
      const e = scoped(a);
      if (!a.threadId || !e.rows.has(a.threadId) ||
          typeof a.itemId !== "string" || !a.itemId || a.itemId.length > 1024)
        throw new Error("Select an available thread and tool item.");
      const socket = await connect(e);
      const {item} = await socket.call("orchestration.getTurnItem", {
        threadId: a.threadId, itemId: a.itemId,
      });
      return rawToolDetail(item, a.threadId, a.itemId);
    }
    case "commandOutput.start":
      return commandOutput.start(a);
    case "commandOutput.stop":
      return commandOutput.stop(a);
    case "changes":
      return threadChanges.changes(a);
    case "pr.checks":
      return pullRequests.checks(a);
    case "pr.watch":
      return pullRequests.watch(a);
    case "attachment.image":
      return attachments.image(a);
    case "composer.commands":
      return composerHelpers.commands(a);
    case "files.list":
      return workspaceTools.list(a);
    case "files.read":
      return workspaceTools.read(a);
    case "git.status":
      return workspaceTools.gitStatus(a);
    case "git.pull":
      return workspaceTools.gitPull(a);
    case "git.action":
      return workspaceTools.gitAction(a);
    case "search.threads":
    case "search.thread":
    case "threads.olderSettled":
      return search[op](a);
    case "projectIcon": {
      const e = scoped(a);
      if (
        typeof a.projectId !== "string" ||
        !a.projectId ||
        a.projectId.length > 512
      )
        throw new Error("Select a valid project.");
      return projectIcon(e, await connect(e), a.projectId);
    }
    case "send":
      return send(a);
    case "queued.cancel":
    case "queued.edit":
    case "queued.resume":
    case "queued.sendNow":
    case "queued.reorder":
      return queuedReplies[op](a);
    case "checkpoint.rollback":
      return checkpoints[op](a);
    case "approval":
      return approve(a);
    case "visit":
      return visit(a);
    case "interrupt":
      return interrupt(a);
    case "stopSubagent":
      return subagents.stop(a);
    case "triage.settle":
    case "triage.unsettle":
    case "triage.snooze":
    case "triage.unsnooze":
      return triage[op.slice("triage.".length)](a);
    case "thread.pin":
    case "thread.rename":
    case "thread.markUnread":
    case "thread.fork":
    case "thread.archive":
    case "thread.unarchive":
    case "threads.archived":
      return threadLifecycle[op](a);
    case "limitRecovery.set":
      return limitRecovery(a);
    case "threadSettings.options":
      return threadSettings.options(a);
    case "threadSettings.update":
      return threadSettings.update(a);
    case "answerQuestion":
    case "dismissQuestion":
      return questions[op](a);
    case "implementPlan":
      return plans.implementPlan(a);
    case "workspace": {
      const e = scoped(a);
      await connect(e);
      return {
        environmentId: e.id,
        url: new URL(
          a.threadId
            ? "/" +
              encodeURIComponent(e.id) +
              "/" +
              encodeURIComponent(a.threadId)
            : "/",
          e.origin,
        ).href,
        origin: e.origin,
        cookie: await getCookie(e),
      };
    }
    default:
      throw new Error("Unsupported panel operation.");
  }
}
const tick = setInterval(() => {
  if (initialized) for (const e of envs.values()) ensureLater(e);
}, 5000);
tick.unref();
const input = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});
input.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.credentialResult) {
    const cb = keyRequests.get(msg.credentialResult);
    keyRequests.delete(msg.credentialResult);
    cb?.(msg);
    return;
  }
  if (msg.id === undefined || typeof msg.op !== "string") return;
  void operation(msg.op, msg.args ?? {}).then(
    (result) => output({ id: msg.id, result }),
    (err) => {
      const message =
        err instanceof Rejected || !(err instanceof TypeError)
          ? String(err.message || "Operation failed.")
          : "Could not reach T3.";
      output({ id: msg.id, error: message });
    },
  );
});
input.on("close", () => process.exit(0));
