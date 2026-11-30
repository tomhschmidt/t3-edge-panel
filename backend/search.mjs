// Server-side full-text thread search (orchestration.searchThreads), in-thread find
// (orchestration.searchThread with local projection fallback), and older settled thread
// pagination (orchestration.getOlderSettledThreads), matching T3 Code orchestration protocol v2.
import { Rejected } from "./rpc.mjs";
import { detail, threadRow } from "./model.mjs";

const MAX_QUERY_LENGTH = 200;
const MIN_THREADS_QUERY_LENGTH = 2;
const DEFAULT_SEARCH_LIMIT = 25;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_OLDER_SETTLED_LIMIT = 25;
const MAX_OLDER_SETTLED_LIMIT = 50;
const MAX_SNIPPET_LENGTH = 240;
const MAX_THREAD_MATCHES = 200;
const MAX_FIND_HOPS = 12;
const MAX_DISCOVERED_SHELLS = 100;

function sanitizeText(raw, maxLen = MAX_SNIPPET_LENGTH) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function buildSnippet(text, offset, queryLen) {
  if (typeof text !== "string" || !text) return "";
  const windowBefore = 60;
  const windowAfter = 140;
  const start = Math.max(0, offset - windowBefore);
  const end = Math.min(text.length, offset + Math.max(queryLen, 1) + windowAfter);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return sanitizeText(prefix + text.slice(start, end) + suffix, MAX_SNIPPET_LENGTH);
}

function clampLimit(raw, fallback, max) {
  if (raw === undefined || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error("Limit must be a positive integer.");
  return Math.min(n, max);
}

function reasonText(err) {
  const reason = typeof err?.reason === "string" ? err.reason.trim() : "";
  return sanitizeText(reason || String(err?.message || ""), 240);
}

function isUnsupportedRpc(err) {
  const text = `${err?.reason ?? ""} ${err?.message ?? ""}`;
  return /unknown|not found|unsupported|unimplemented|no handler|method/i.test(text);
}

// Keep only display-safe older-settled pagination state from OrchestrationV2ShellSnapshot.
// Never retains filesystem paths or raw project workspace roots.
export function normalizeOlderSettled(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.before !== "string" || !raw.before.trim()) {
    return null;
  }
  const counts = Array.isArray(raw.counts) ? raw.counts : [];
  let totalCount = 0;
  for (const entry of counts) {
    if (entry && Number.isSafeInteger(entry.count) && entry.count > 0) {
      totalCount += entry.count;
    }
  }
  return {
    before: raw.before.trim(),
    totalCount,
  };
}

function latestRun(runs) {
  return (runs ?? []).reduce(
    (latest, run) => (!latest || (run.ordinal ?? 0) >= (latest.ordinal ?? 0) ? run : latest),
    null,
  );
}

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

function localThreadSearch(snap, shell, providers, query) {
  const info = detail(snap, { shell, providers });
  const needle = query.toLowerCase();
  const matches = [];
  let total = 0;
  for (const m of info.messages ?? []) {
    if (!m || m.id == null || typeof m.text !== "string" || !m.text) continue;
    // Match conversation messages (user, assistant, agent, system) like T3's ThreadFind.
    if (m.role === "tool" || m.role === "reasoning") continue;
    const hay = m.text.toLowerCase();
    let cursor = 0;
    let occurrence = 0;
    while (cursor <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, cursor);
      if (idx === -1) break;
      total += 1;
      if (matches.length < MAX_THREAD_MATCHES) {
        const entryId = String(m.id);
        matches.push({
          entryId,
          messageId: entryId,
          runId: typeof m.runId === "string" && m.runId ? m.runId : null,
          occurrence,
          snippet: buildSnippet(m.text, idx, needle.length),
        });
      }
      occurrence += 1;
      cursor = idx + needle.length;
    }
  }
  return { total, matches };
}

function normalizeFindEntry(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.entryId !== "string" || !entry.entryId) {
    return null;
  }
  const entryId = entry.entryId;
  const messageId = typeof entry.messageId === "string" && entry.messageId ? entry.messageId : entryId;
  const runId = typeof entry.runId === "string" && entry.runId ? entry.runId : null;
  const snippet = sanitizeText(entry.snippet ?? "", MAX_SNIPPET_LENGTH);
  return { entryId, messageId, runId, snippet };
}

async function collectServerThreadMatches(sock, threadId, query) {
  const first = await sock.call("orchestration.searchThread", { threadId, query, index: 0 });
  if (!first || typeof first !== "object") {
    throw new Error("Incompatible T3 thread search response.");
  }
  const total = Number.isSafeInteger(first.totalMatches)
    ? first.totalMatches
    : Number.isSafeInteger(first.total)
      ? first.total
      : 0;
  if (total <= 0) return { total: 0, matches: [] };

  // Support servers that return a direct `matches` array or T3 Code's `navigation` window.
  if (Array.isArray(first.matches)) {
    const matches = [];
    for (const raw of first.matches) {
      if (matches.length >= MAX_THREAD_MATCHES) break;
      const base = normalizeFindEntry(raw);
      if (!base) continue;
      matches.push({
        ...base,
        occurrence: Number.isSafeInteger(raw.occurrence) && raw.occurrence >= 0 ? raw.occurrence : 0,
      });
    }
    return { total, matches };
  }

  const targetCount = Math.min(total, MAX_THREAD_MATCHES);
  const byStart = new Map();
  const absorb = (res) => {
    if (!Array.isArray(res?.navigation)) return 0;
    let added = 0;
    for (const nav of res.navigation) {
      const base = normalizeFindEntry(nav);
      if (!base) continue;
      const startIndex = Number.isSafeInteger(nav.startIndex) && nav.startIndex >= 0 ? nav.startIndex : null;
      const count = Number.isSafeInteger(nav.count) && nav.count > 0 ? nav.count : 0;
      if (startIndex === null || count <= 0) continue;
      if (!byStart.has(startIndex)) {
        byStart.set(startIndex, { ...base, startIndex, count });
        added += 1;
      }
    }
    return added;
  };

  absorb(first);

  if (byStart.size > 0) {
    const firstUncovered = () => {
      const sorted = [...byStart.values()].sort((a, b) => a.startIndex - b.startIndex);
      let cursor = 0;
      for (const item of sorted) {
        if (item.startIndex > cursor) return cursor;
        cursor = Math.max(cursor, item.startIndex + item.count);
        if (cursor >= targetCount) return null;
      }
      return cursor < targetCount ? cursor : null;
    };

    for (let hop = 1; hop < MAX_FIND_HOPS; hop++) {
      const nextIndex = firstUncovered();
      if (nextIndex === null) break;
      const page = await sock.call("orchestration.searchThread", {
        threadId,
        query,
        index: nextIndex,
      });
      if (absorb(page) === 0) break;
    }

    const sorted = [...byStart.values()].sort((a, b) => a.startIndex - b.startIndex);
    const matches = [];
    for (const item of sorted) {
      for (let occ = 0; occ < item.count; occ++) {
        if (matches.length >= MAX_THREAD_MATCHES) break;
        matches.push({
          entryId: item.entryId,
          messageId: item.messageId,
          runId: item.runId,
          occurrence: occ,
          snippet: item.snippet,
        });
      }
      if (matches.length >= MAX_THREAD_MATCHES) break;
    }
    return { total, matches };
  }

  // Minimal server returning only `match` without `navigation`.
  const matches = [];
  const pushMatch = (m) => {
    const base = normalizeFindEntry(m);
    if (!base) return;
    matches.push({
      ...base,
      occurrence: Number.isSafeInteger(m.occurrence) && m.occurrence >= 0 ? m.occurrence : 0,
    });
  };
  pushMatch(first.match);
  const stepCap = Math.min(total, MAX_FIND_HOPS);
  for (let idx = 1; idx < stepCap; idx++) {
    const next = await sock.call("orchestration.searchThread", { threadId, query, index: idx });
    pushMatch(next?.match);
  }
  return { total, matches };
}

export function makeSearchOperations({
  scoped,
  connect,
  projection,
  environments = new Map(),
  changed,
}) {
  // Remember raw shells discovered via search.threads (e.g. older settled threads) so opening
  // one in getThread promotes it cleanly into e.shell and e.rows without extra shell bloat.
  const discovered = new WeakMap();
  // Per-environment paging state keyed by scope ("*" or projectId). Reset when acceptShell updates e.olderSettled.
  const cursors = new WeakMap();

  function rememberShell(e, raw) {
    if (!raw?.id) return;
    let map = discovered.get(e);
    if (!map) {
      map = new Map();
      discovered.set(e, map);
    }
    if (map.has(raw.id)) map.delete(raw.id);
    map.set(raw.id, raw);
    while (map.size > MAX_DISCOVERED_SHELLS) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function resetEnvironment(e) {
    cursors.delete(e);
    discovered.delete(e);
  }

  function promoteThread(e, threadId, snap) {
    if (!e || !threadId || e.shell.has(threadId)) return e?.rows.get(threadId) ?? null;
    const th = snap?.projection?.thread;
    if (!th || th.deletedAt || th.archivedAt) return null;
    const cached = discovered.get(e)?.get(threadId);
    const merged = cached ? { ...cached, ...th } : shellFromProjection(snap.projection);
    if (!merged) return null;
    e.shell.set(threadId, merged);
    const row = threadRow(merged, e, e.projects);
    e.rows.set(threadId, row);
    changed?.();
    return row;
  }

  function envCursorState(e, scopeKey) {
    let byScope = cursors.get(e);
    if (!byScope) {
      byScope = new Map();
      cursors.set(e, byScope);
    }
    let state = byScope.get(scopeKey);
    if (!state && e.olderSettled?.before) {
      state = {
        settledAt: e.olderSettled.before,
        threadId: undefined,
        exhausted: (e.olderSettled.totalCount ?? 0) <= 0,
      };
      byScope.set(scopeKey, state);
    }
    return state ?? null;
  }

  async function searchThreads(a = {}) {
    const query = typeof a?.query === "string" ? a.query.trim() : "";
    if (query.length < MIN_THREADS_QUERY_LENGTH || query.length > MAX_QUERY_LENGTH) {
      throw new Error(
        `Enter ${MIN_THREADS_QUERY_LENGTH} to ${MAX_QUERY_LENGTH} characters to search threads.`,
      );
    }
    const limit = clampLimit(a.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
    const projectId =
      typeof a.projectId === "string" && a.projectId.trim() ? a.projectId.trim() : null;

    let targets;
    let partial = false;
    if (a.environmentId) {
      const e = scoped(a);
      if (!e.online) return { matches: [], partial: true };
      targets = [e];
    } else {
      const all = [...environments.values()];
      targets = all.filter((e) => e.online);
      if (targets.length < all.length) partial = true;
    }

    const combined = new Map();

    await Promise.all(
      targets.map(async (e) => {
        try {
          const sock = await connect(e);
          const v2Payload = {
            query,
            limit,
            ...(projectId ? { projectIds: [projectId] } : {}),
            ...(e.name ? { environmentLabel: e.name } : {}),
            ...(e.olderSettled?.before ? { olderSettledBefore: e.olderSettled.before } : {}),
          };
          let res;
          try {
            res = await sock.call("orchestration.searchThreads", v2Payload);
          } catch (err) {
            // Tolerate older servers that accept only { query, limit } or lack the method entirely.
            const hasExtra =
              v2Payload.projectIds !== undefined ||
              v2Payload.environmentLabel !== undefined ||
              v2Payload.olderSettledBefore !== undefined;
            if (err instanceof Rejected && hasExtra && !isUnsupportedRpc(err)) {
              res = await sock.call("orchestration.searchThreads", { query, limit });
            } else {
              throw err;
            }
          }

          const returnedRows = new Map();
          for (const raw of Array.isArray(res?.threads) ? res.threads : []) {
            if (!raw || typeof raw.id !== "string" || !raw.id || raw.deletedAt || raw.archivedAt) {
              continue;
            }
            if (!e.shell.has(raw.id)) rememberShell(e, raw);
            returnedRows.set(raw.id, e.rows.get(raw.id) ?? threadRow(raw, e, e.projects));
          }

          const seenInEnv = new Set();
          for (const m of Array.isArray(res?.matches) ? res.matches : []) {
            if (!m || typeof m.threadId !== "string" || !m.threadId) continue;
            const row = e.rows.get(m.threadId) ?? returnedRows.get(m.threadId) ?? null;
            const matchProjectId =
              (typeof m.projectId === "string" && m.projectId) || row?.projectId || null;
            if (projectId && matchProjectId !== projectId) continue;
            seenInEnv.add(m.threadId);
            const score = Number.isFinite(m.score)
              ? Number(m.score)
              : Number.isFinite(m.quality)
                ? Number(m.quality)
                : 0.5;
            const source =
              m.source === "user" || m.source === "assistant" || m.source === "title"
                ? m.source
                : "assistant";
            const messageCreatedAt =
              typeof m.messageCreatedAt === "string" && m.messageCreatedAt
                ? m.messageCreatedAt
                : null;
            const entry = {
              environmentId: e.id,
              environmentName: e.name || e.id,
              threadId: m.threadId,
              projectId: matchProjectId,
              title: row?.title || sanitizeText(m.title, 200) || "Untitled thread",
              project: row?.project ?? e.projects.get(matchProjectId)?.title ?? null,
              source,
              snippet: sanitizeText(m.snippet ?? "", MAX_SNIPPET_LENGTH),
              messageCreatedAt,
              messageId: typeof m.messageId === "string" && m.messageId ? m.messageId : null,
              score,
              thread: row,
            };
            const dedupeKey = JSON.stringify([e.id, m.threadId]);
            const prev = combined.get(dedupeKey);
            if (
              !prev ||
              entry.score > prev.score ||
              (entry.score === prev.score &&
                (Date.parse(entry.messageCreatedAt || "") || 0) >
                  (Date.parse(prev.messageCreatedAt || "") || 0))
            ) {
              combined.set(dedupeKey, entry);
            }
          }

          // Include older settled title matches returned in res.threads even without a message hit.
          for (const [threadId, row] of returnedRows) {
            if (seenInEnv.has(threadId) || e.rows.has(threadId)) continue;
            if (projectId && row.projectId !== projectId) continue;
            const dedupeKey = JSON.stringify([e.id, threadId]);
            if (combined.has(dedupeKey)) continue;
            combined.set(dedupeKey, {
              environmentId: e.id,
              environmentName: e.name || e.id,
              threadId,
              projectId: row.projectId ?? null,
              title: row.title || "Untitled thread",
              project: row.project ?? null,
              source: "title",
              snippet: "",
              messageCreatedAt: null,
              messageId: null,
              score: 0.9,
              thread: row,
            });
          }
        } catch {
          partial = true;
        }
      }),
    );

    const matches = [...combined.values()]
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const aTime = Date.parse(a.messageCreatedAt || a.thread?.updatedAt || "") || 0;
        const bTime = Date.parse(b.messageCreatedAt || b.thread?.updatedAt || "") || 0;
        if (bTime !== aTime) return bTime - aTime;
        return (
          String(a.threadId).localeCompare(String(b.threadId)) ||
          String(a.environmentId).localeCompare(String(b.environmentId))
        );
      })
      .slice(0, limit);

    return { matches, partial };
  }

  async function searchThread(a = {}) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a valid thread.");
    const query = typeof a?.query === "string" ? a.query.trim() : "";
    if (!query || query.length > MAX_QUERY_LENGTH) {
      throw new Error(`Enter 1 to ${MAX_QUERY_LENGTH} characters to find in this thread.`);
    }
    const sock = await connect(e);
    try {
      return await collectServerThreadMatches(sock, a.threadId, query);
    } catch (err) {
      // Fall back to local projection substring search when the server lacks orchestration.searchThread.
      if (typeof projection !== "function") throw err;
      const snap = await projection(e, a.threadId);
      return localThreadSearch(snap, e.shell?.get(a.threadId), e.providers, query);
    }
  }

  async function olderSettled(a = {}) {
    const limit = clampLimit(a.limit, DEFAULT_OLDER_SETTLED_LIMIT, MAX_OLDER_SETTLED_LIMIT);
    const projectId =
      typeof a.projectId === "string" && a.projectId.trim() ? a.projectId.trim() : null;
    const scopeKey = projectId ? "project:" + projectId : "*";

    const candidates = a.environmentId
      ? [scoped(a)]
      : [...environments.values()].filter((e) => e.online);

    const targets = candidates.filter((e) => {
      if (!e.online || !e.olderSettled?.before) return false;
      const c = envCursorState(e, scopeKey);
      return Boolean(c && !c.exhausted);
    });

    if (!targets.length) {
      const remaining = candidates.reduce(
        (sum, e) => sum + (e.online ? (e.olderSettled?.totalCount ?? 0) : 0),
        0,
      );
      return { loaded: 0, hasMore: false, remaining };
    }

    let loaded = 0;
    let anyChanged = false;
    let anyHasMore = false;
    const errors = [];

    await Promise.all(
      targets.map(async (e) => {
        const cursor = envCursorState(e, scopeKey);
        if (!cursor || cursor.exhausted) return;
        try {
          const sock = await connect(e);
          const before = {
            settledAt: cursor.settledAt,
            ...(cursor.threadId ? { threadId: cursor.threadId } : {}),
          };
          const res = await sock.call("orchestration.getOlderSettledThreads", {
            before,
            ...(projectId ? { projectIds: [projectId] } : {}),
            limit,
          });
          const threads = Array.isArray(res?.threads) ? res.threads : [];
          let addedForEnv = 0;
          for (const raw of threads) {
            if (!raw || typeof raw.id !== "string" || !raw.id || raw.deletedAt || raw.archivedAt) {
              continue;
            }
            if (!e.shell.has(raw.id)) {
              addedForEnv += 1;
              loaded += 1;
            }
            e.shell.set(raw.id, raw);
            e.rows.set(raw.id, threadRow(raw, e, e.projects));
            anyChanged = true;
          }

          const last = threads.at(-1);
          const reportedCounts = Array.isArray(res?.counts) && res.counts.length > 0
            ? res.counts.reduce(
                (sum, c) => sum + (Number.isSafeInteger(c?.count) && c.count > 0 ? c.count : 0),
                0,
              )
            : null;

          if (threads.length > 0 && last) {
            cursor.settledAt =
              typeof last.settledAt === "string" && last.settledAt
                ? last.settledAt
                : cursor.settledAt;
            cursor.threadId = last.id;
          }

          const exhaustedBySize = threads.length < limit;
          let nextTotal = e.olderSettled?.totalCount ?? 0;
          if (!projectId) {
            if (reportedCounts !== null) {
              nextTotal = reportedCounts;
            } else if (exhaustedBySize) {
              nextTotal = 0;
            } else {
              nextTotal = Math.max(0, nextTotal - Math.max(addedForEnv, threads.length));
            }
            e.olderSettled = {
              before: cursor.settledAt,
              totalCount: nextTotal,
            };
            cursor.exhausted = exhaustedBySize || nextTotal <= 0;
            if (!cursor.exhausted) anyHasMore = true;
            anyChanged = true;
          } else {
            nextTotal = Math.max(0, nextTotal - addedForEnv);
            e.olderSettled = {
              before: e.olderSettled.before,
              totalCount: nextTotal,
            };
            cursor.exhausted = exhaustedBySize || (reportedCounts !== null && reportedCounts <= 0);
            if (!cursor.exhausted) anyHasMore = true;
            if (addedForEnv > 0) anyChanged = true;
          }
        } catch (err) {
          errors.push(reasonText(err) || "Could not load older settled threads.");
        }
      }),
    );

    if (anyChanged) changed?.();
    if (errors.length === targets.length && loaded === 0) {
      throw new Error(errors[0]);
    }

    const remaining = candidates.reduce(
      (sum, e) => sum + (e.online ? (e.olderSettled?.totalCount ?? 0) : 0),
      0,
    );
    return {
      loaded,
      hasMore: anyHasMore || (!projectId && remaining > 0),
      remaining,
    };
  }

  return {
    "search.threads": searchThreads,
    "search.thread": searchThread,
    "threads.olderSettled": olderSettled,
    promoteThread,
    resetEnvironment,
  };
}
