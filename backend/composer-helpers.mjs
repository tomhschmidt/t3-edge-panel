// Prompt suggestions (orchestration.subscribePromptSuggestion) and composer
// slash commands & skills catalog (server.getConfig) following T3 Code 0.1.13.
const MAX_SUGGESTION_CHARS = 1000;
const MAX_ID_CHARS = 256;
const MAX_PROJECT_ID_CHARS = 512;
const MAX_NAME_CHARS = 120;
const MAX_DESC_CHARS = 240;
const MAX_HINT_CHARS = 120;
const MAX_COMMANDS = 100;
const MAX_SKILLS = 100;

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);

function boundText(value, max) {
  if (typeof value !== "string") return "";
  let text = value.trim();
  if (!text) return "";
  if (text.length > max) {
    let end = max;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    text = text.slice(0, end).trimEnd();
  }
  return text;
}

export function normalizePromptSuggestion(raw) {
  if (!raw || typeof raw !== "object") return null;
  const runId = boundText(raw.runId, MAX_ID_CHARS);
  const text = boundText(raw.text, MAX_SUGGESTION_CHARS);
  if (!runId || !text) return null;
  return { runId, text };
}

function sameSuggestion(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.runId === b.runId && a.text === b.text;
}

function cleanName(raw, stripPattern) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(stripPattern, "").trim();
  if (!cleaned || cleaned.length > MAX_NAME_CHARS) return "";
  if (/[\s\x00-\x1f\x7f]/.test(cleaned)) return "";
  return cleaned;
}

function resolveProvider(config, targetInstanceId) {
  const providers = Array.isArray(config?.providers) ? config.providers : [];
  if (targetInstanceId) {
    return (
      providers.find(
        (p) => p && (p.instanceId === targetInstanceId || p.provider === targetInstanceId),
      ) ?? null
    );
  }
  return providers.find((p) => p && p.enabled !== false) ?? providers[0] ?? null;
}

// Merges provider-level and matching workspaceSnapshot slash commands and skills,
// strips all raw filesystem paths (path, cwd), filters disabled/agent-only skills,
// and deduplicates cleanly by lowercased name.
export function extractComposerCatalog(config, { instanceId = null, cwd = null } = {}) {
  const provider = resolveProvider(config, instanceId);
  if (!provider) return { commands: [], skills: [] };

  const snapshot =
    cwd && Array.isArray(provider.workspaceSnapshots)
      ? provider.workspaceSnapshots.find((s) => s && s.cwd === cwd) ?? null
      : null;

  // Snapshot entries take precedence over provider-level entries for the same name.
  const rawSkills = [
    ...(Array.isArray(snapshot?.skills) ? snapshot.skills : []),
    ...(Array.isArray(provider.skills) ? provider.skills : []),
  ];
  const rawCommands = [
    ...(Array.isArray(snapshot?.slashCommands) ? snapshot.slashCommands : []),
    ...(Array.isArray(provider.slashCommands) ? provider.slashCommands : []),
  ];

  const mergedSkills = new Map();
  for (const item of rawSkills) {
    if (!item || typeof item !== "object") continue;
    const name = cleanName(item.name, /^[$\/]+/);
    if (!name) continue;
    const key = name.toLowerCase();
    if (mergedSkills.has(key)) continue;
    mergedSkills.set(key, { item, name });
  }

  const hiddenSkillNames = new Set();
  const includedSkillNames = new Set();
  const skills = [];
  for (const [key, { item, name }] of mergedSkills) {
    if (item.enabled === false || item.userInvocable === false) {
      if (item.userInvocable === false) hiddenSkillNames.add(key);
      continue;
    }
    includedSkillNames.add(key);
    if (skills.length >= MAX_SKILLS) continue;
    const displayName = boundText(item.displayName, MAX_NAME_CHARS) || null;
    const description =
      boundText(item.shortDescription, MAX_DESC_CHARS) ||
      boundText(item.description, MAX_DESC_CHARS) ||
      null;
    skills.push({
      name,
      displayName,
      description,
      userInvocationOnly: item.userInvocationOnly === true,
    });
  }

  const seenCommands = new Set();
  const commands = [];
  for (const item of rawCommands) {
    if (!item || typeof item !== "object") continue;
    const name = cleanName(item.name, /^\/+/);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seenCommands.has(key) || includedSkillNames.has(key) || hiddenSkillNames.has(key)) continue;
    seenCommands.add(key);
    if (commands.length >= MAX_COMMANDS) break;
    const description = boundText(item.description, MAX_DESC_CHARS) || null;
    const hint = boundText(item.input?.hint ?? item.hint, MAX_HINT_CHARS) || null;
    commands.push({ name, description, hint });
  }

  return { commands, skills };
}

function isWithdrawnQueuedRun(run) {
  return Boolean(run && run.status === "cancelled" && !run.startedAt);
}

function suggestionMatchesThread(suggestion, e, threadId, snap) {
  if (!suggestion) return false;
  if (e.rows?.get(threadId)?.readOnly) return false;
  const p = snap?.projection;
  const projThread = p?.thread;
  const shellThread = e.shell?.get(threadId);
  if (projThread?.deletedAt || projThread?.archivedAt) return false;

  // Never show a suggestion while any run is active/in-flight.
  if (projThread?.activeRunId || shellThread?.activeRunId) return false;
  const runs = Array.isArray(p?.runs) ? p.runs : null;
  if (runs?.some((r) => r && ACTIVE_RUN_STATUSES.has(r.status))) return false;
  if (
    ACTIVE_RUN_STATUSES.has(shellThread?.status) ||
    ACTIVE_RUN_STATUSES.has(shellThread?.activityRunStatus)
  ) {
    return false;
  }

  const latestRunId = projThread?.latestRunId ?? shellThread?.latestRunId ?? null;
  if (runs?.length) {
    const latest = [...runs].reverse().find((r) => r && !isWithdrawnQueuedRun(r));
    if (!latest) return false;
    if (latest.id !== suggestion.runId) return false;
    if (latest.status && latest.status !== "completed") return false;
    if (
      latestRunId &&
      latestRunId !== latest.id &&
      !runs.some((r) => r && r.id === latestRunId && isWithdrawnQueuedRun(r))
    ) {
      return false;
    }
    return true;
  }

  if (latestRunId && latestRunId !== suggestion.runId) return false;
  return true;
}

export function makeComposerHelpers({ scoped, connect, projection, changed }) {
  function clearSuggestion(e) {
    const prev = e?.promptSuggestion;
    if (!prev) return;
    e.promptSuggestion = null;
    try {
      prev.stop?.();
    } catch {}
  }

  function watchSuggestion(e, sock, threadId) {
    if (!e || !sock || !threadId) return;
    if (e.rows?.get(threadId)?.readOnly) {
      clearSuggestion(e);
      return;
    }
    // Keep an existing subscription (or known unsupported state) for the same socket & thread.
    if (e.promptSuggestion?.sock === sock && e.promptSuggestion?.threadId === threadId) return;
    clearSuggestion(e);
    const state = { threadId, sock, stop: null, value: null };
    e.promptSuggestion = state;
    try {
      state.stop = sock.listen(
        "orchestration.subscribePromptSuggestion",
        { threadId },
        (raw) => {
          if (e.promptSuggestion !== state || e.socket !== sock) return;
          const next = normalizePromptSuggestion(raw);
          if (sameSuggestion(state.value, next)) return;
          state.value = next;
          changed();
        },
        () => {
          // Older T3 servers that lack subscribePromptSuggestion, or ended streams, fail silently.
          if (e.promptSuggestion !== state) return;
          state.stop = null;
          if (state.value !== null) {
            state.value = null;
            changed();
          }
        },
      );
    } catch {
      if (e.promptSuggestion === state) state.stop = null;
    }
  }

  function currentSuggestion(e, threadId, snap = null) {
    const state = e?.promptSuggestion;
    if (!state || state.threadId !== threadId || !state.value) return null;
    if (!suggestionMatchesThread(state.value, e, threadId, snap)) return null;
    return { runId: state.value.runId, text: state.value.text };
  }

  async function commands(a) {
    const e = scoped(a);
    if (
      a.projectId !== undefined &&
      (typeof a.projectId !== "string" || !a.projectId || a.projectId.length > MAX_PROJECT_ID_CHARS)
    ) {
      throw new Error("Select a valid project.");
    }
    if (
      a.instanceId !== undefined &&
      (typeof a.instanceId !== "string" || !a.instanceId || a.instanceId.length > MAX_ID_CHARS)
    ) {
      throw new Error("Select a valid provider.");
    }
    const sock = await connect(e);
    if (a.threadId !== undefined && !e.rows.has(a.threadId)) {
      throw new Error("Thread is archived, deleted or no longer available.");
    }
    const [config, snap] = await Promise.all([
      sock.call("server.getConfig", {}),
      a.threadId !== undefined ? projection(e, a.threadId).catch(() => null) : Promise.resolve(null),
    ]);
    const thread = snap?.projection?.thread ?? (a.threadId ? e.shell.get(a.threadId) : null);
    if (a.threadId !== undefined && (thread?.deletedAt || thread?.archivedAt)) {
      throw new Error("Thread is archived, deleted or no longer available.");
    }
    const instanceId =
      a.instanceId ??
      thread?.modelSelection?.instanceId ??
      thread?.modelSelection?.provider ??
      thread?.providerInstanceId ??
      null;
    const projectId = a.projectId ?? thread?.projectId ?? null;
    const project = projectId ? e.projects.get(projectId) : null;
    const cwd = thread?.worktreePath || project?.workspaceRoot || null;
    return extractComposerCatalog(config, { instanceId, cwd });
  }

  return { watchSuggestion, clearSuggestion, currentSuggestion, commands };
}
