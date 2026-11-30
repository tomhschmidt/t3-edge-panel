// Context window usage and goal status summaries, aligned with T3 Code's
// ThreadTokenUsageSnapshot and OrchestrationV2ProviderGoal contracts.

const VALID_GOAL_STATUSES = new Set([
  "active",
  "paused",
  "blocked",
  "usage_limited",
  "budget_limited",
  "complete",
]);

const MAX_OBJECTIVE_CHARS = 500;
const MAX_LAST_CHECK_CHARS = 400;

function nonNegInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function posInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(value);
}

function cleanBoundedText(value, maxChars) {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars - 1).trimEnd() + "…" : cleaned;
}

function activeProviderThread(p) {
  if (!p || !Array.isArray(p.providerThreads) || !p.providerThreads.length) return null;
  const activeRun = p.runs?.findLast((r) =>
    ["preparing", "starting", "running", "waiting"].includes(r?.status),
  );
  const activeAttempt =
    activeRun && p.attempts?.findLast((a) => a?.runId === activeRun.id);
  const targetId = activeAttempt?.providerThreadId ?? p.thread?.activeProviderThreadId;
  if (targetId) {
    return p.providerThreads.find((t) => t?.id === targetId) ?? null;
  }
  return p.providerThreads.findLast((t) => t?.contextUsage != null) ?? p.providerThreads.at(-1) ?? null;
}

function latestTurnTokenUsage(p, providerThread) {
  if (!Array.isArray(p?.providerTurns) || !p.providerTurns.length) return null;
  let best = null;
  let bestTime = -Infinity;
  for (const turn of p.providerTurns) {
    const usage = turn?.tokenUsage;
    if (!usage || typeof usage !== "object") continue;
    if (providerThread && turn.providerThreadId && turn.providerThreadId !== providerThread.id) continue;
    const ts = Date.parse(usage.updatedAt ?? turn.updatedAt ?? turn.completedAt ?? "");
    const score = Number.isFinite(ts) ? ts : 0;
    if (best === null || score >= bestTime) {
      best = usage;
      bestTime = score;
    }
  }
  return best;
}

function latestCompactionAfterTokens(p, providerThread) {
  const items = p?.visibleTurnItems?.map((v) => v?.item).filter(Boolean) ?? p?.turnItems ?? [];
  if (!Array.isArray(items) || !items.length) return null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || item.type !== "compaction" || item.status !== "completed") continue;
    if (providerThread && item.providerThreadId && item.providerThreadId !== providerThread.id) continue;
    const after = nonNegInt(item.afterTokenCount);
    if (after === null) continue;
    const ts = Date.parse(item.completedAt ?? item.updatedAt ?? "");
    return { usedTokens: after, timestamp: Number.isFinite(ts) ? ts : null };
  }
  return null;
}

function normalizeUsageSnapshot(raw, fallbackMaxTokens = null) {
  if (!raw || typeof raw !== "object") return null;
  const usedTokens = nonNegInt(raw.usedTokens);
  if (usedTokens === null) return null;
  const maxTokens = posInt(raw.maxTokens) ?? posInt(fallbackMaxTokens);
  const percent =
    maxTokens !== null && maxTokens > 0
      ? Math.round(Math.max(0, Math.min(100, (usedTokens / maxTokens) * 100)))
      : null;
  return {
    usedTokens,
    maxTokens,
    percent,
    inputTokens: nonNegInt(raw.inputTokens),
    cachedInputTokens: nonNegInt(raw.cachedInputTokens),
    outputTokens: nonNegInt(raw.outputTokens),
    reasoningOutputTokens: nonNegInt(raw.reasoningOutputTokens),
    totalProcessedTokens: nonNegInt(raw.totalProcessedTokens),
    toolUses: nonNegInt(raw.toolUses),
  };
}

export function contextUsageSummary(projection) {
  if (!projection || typeof projection !== "object") return null;
  const providerThread = activeProviderThread(projection);
  const threadUsage =
    providerThread?.contextUsage && typeof providerThread.contextUsage === "object"
      ? providerThread.contextUsage
      : null;
  const turnUsage = latestTurnTokenUsage(projection, providerThread);
  const directUsage =
    projection.contextUsage && typeof projection.contextUsage === "object"
      ? projection.contextUsage
      : null;

  // Prefer the newest usage snapshot between providerThread.contextUsage and providerTurns[].tokenUsage;
  // when timestamps tie or are absent, prefer providerThread.contextUsage because it includes totals and toolUses.
  let chosen = null;
  let chosenTs = null;
  if (threadUsage && turnUsage) {
    const threadTs = Date.parse(providerThread.updatedAt ?? "");
    const turnTs = Date.parse(turnUsage.updatedAt ?? "");
    if (Number.isFinite(turnTs) && (!Number.isFinite(threadTs) || turnTs > threadTs)) {
      chosen = turnUsage;
      chosenTs = turnTs;
    } else {
      chosen = threadUsage;
      chosenTs = Number.isFinite(threadTs) ? threadTs : null;
    }
  } else if (threadUsage) {
    chosen = threadUsage;
    const ts = Date.parse(providerThread.updatedAt ?? "");
    chosenTs = Number.isFinite(ts) ? ts : null;
  } else if (turnUsage) {
    chosen = turnUsage;
    const ts = Date.parse(turnUsage.updatedAt ?? "");
    chosenTs = Number.isFinite(ts) ? ts : null;
  } else if (directUsage) {
    chosen = directUsage;
  }

  const compaction = latestCompactionAfterTokens(projection, providerThread);
  if (
    compaction &&
    (chosen === null ||
      (compaction.timestamp !== null &&
        chosenTs !== null &&
        compaction.timestamp > chosenTs))
  ) {
    return normalizeUsageSnapshot(
      { usedTokens: compaction.usedTokens },
      chosen?.maxTokens ?? threadUsage?.maxTokens ?? turnUsage?.maxTokens,
    );
  }

  return normalizeUsageSnapshot(
    chosen,
    threadUsage?.maxTokens ?? turnUsage?.maxTokens ?? directUsage?.maxTokens,
  );
}

export function goalSummary(thread) {
  const raw = thread?.goal;
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.status !== "string" || !VALID_GOAL_STATUSES.has(raw.status)) return null;
  const objective = cleanBoundedText(raw.objective, MAX_OBJECTIVE_CHARS);
  if (!objective) return null;
  return {
    objective,
    status: raw.status,
    tokensUsed: nonNegInt(raw.tokensUsed),
    tokenBudget: raw.tokenBudget == null ? null : nonNegInt(raw.tokenBudget),
    timeUsedSeconds: nonNegInt(raw.timeUsedSeconds),
    checks: nonNegInt(raw.checks),
    lastCheck: cleanBoundedText(raw.lastCheck, MAX_LAST_CHECK_CHARS),
  };
}
