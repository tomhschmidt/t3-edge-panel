import { createHash } from "node:crypto";
import { pendingQuestions } from "./questions.mjs";
import { proposedPlan } from "./proposed-plan.mjs";
import { queuedReplies, withdrawnMessageIds } from "./queued.mjs";
import { currentPlan } from "./plan.mjs";
import { triageFields } from "./triage.mjs";
import { subagentNeedsApproval } from "./subagent-controls.mjs";
import { failureFields, limitNoticeItemIds } from "./limit-recovery.mjs";
import { threadChanges } from "./changes.mjs";
import { threadCheckpoints } from "./checkpoints.mjs";
import { threadGitSummary } from "./pull-requests.mjs";
import { backgroundLabel, detailWorkingStatus, shellWorkingStatus } from "./working-status.mjs";
import { contextUsageSummary, goalSummary } from "./context-usage.mjs";
// Protocol names, fields and default approval choices follow pingdotgg/t3code v0.1.13.
const inFlight = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
  "queued",
]);
// T3 0.1.13 rebuilds latestRun from shell fields in presentThreadShell
// (packages/client-runtime/src/state/models.ts:316) and calls a thread unread when
// that run completed after the read watermark (apps/web/src/components/Sidebar.logic.ts:783).
export function unseenCompletion(t) {
  if (!t.latestRunId) return false;
  const status = t.status === "idle" ? "completed" : t.status;
  if (status === "interrupted" || status === "cancelled") return false;
  const completedAt =
    t.latestRunCompletedAt === undefined
      ? ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(status)
        ? t.updatedAt
        : null
      : t.latestRunCompletedAt;
  const completed = Date.parse(completedAt ?? "");
  if (Number.isNaN(completed)) return false;
  // Never visited, or a server without visit tracking, is not unread.
  if (!t.lastVisitedAt) return false;
  const visited = Date.parse(t.lastVisitedAt);
  return Number.isNaN(visited) || completed > visited;
}
// Display-only summary of the shell's pending background work, worded like T3 0.1.13
// presentPendingBackgroundWork (packages/client-runtime/src/state/threadExecution.ts:810).
const backgroundKinds = {
  subagent: ["subagent", "subagents"],
  command: ["command", "commands"],
  monitor: ["monitor", "monitors"],
  background_task: ["background task", "background tasks"],
};
export function backgroundWork(tasks) {
  const list = Array.isArray(tasks) ? tasks.filter((task) => task && typeof task === "object") : [];
  if (!list.length) return null;
  const kindOf = (task) => (Object.hasOwn(backgroundKinds, task.kind) ? task.kind : "background_task");
  // Subagents and background tasks hold completion; commands and monitors only when awaited.
  const waiting = list.some(
    (task) => task.awaited === true || ["subagent", "background_task"].includes(kindOf(task)),
  );
  const order = Object.keys(backgroundKinds);
  const counts = new Map();
  for (const task of list) counts.set(kindOf(task), (counts.get(kindOf(task)) ?? 0) + 1);
  let title;
  if (list.length === 1) {
    const kind = kindOf(list[0]);
    // Shortened as T3 does: a command without its shell wrapper, a subagent by its display title.
    const label = backgroundLabel({ ...list[0], kind });
    title = label && label !== backgroundKinds[kind][0]
      ? (waiting ? "Waiting · " : "Running · ") + label
      : (waiting ? "Waiting on a " : "Running a ") + backgroundKinds[kind][0];
  } else {
    const groups = [...counts]
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([kind, count]) => count + " " + backgroundKinds[kind][count === 1 ? 0 : 1]);
    const joined = groups.length > 1 ? groups.slice(0, -1).join(", ") + " and " + groups.at(-1) : groups[0];
    title = (waiting ? "Waiting on " : "Running ") + joined;
  }
  return { count: list.length, waiting, title };
}
// Provider-native subagents (a provider's own task tool, mirrored as T3 child threads) never get
// runs, so their shell status stays idle; T3 keeps their live state on the parent instead.
// Mirrors T3 0.1.13:
// - background subagents are the parent's pendingBackgroundTasks entries of kind "subagent", keyed
//   by childThreadId (packages/shared/src/orchestrationV2PendingBackgroundWork.ts:261-330); T3
//   leaves that list empty while the parent's own run is active (:271-279);
// - the server settles a subagent only once its task is terminal (completed, failed, cancelled or
//   interrupted) and the parent holds its result, or once the parent is settled, archived or gone
//   (apps/server/src/orchestration-v2/ProjectionStore.ts:9064-9097), so an unsettled native child
//   of a running parent is the parent's foreground task;
// - a child with live state of its own (T3 delegate_task children have runs) counts as live
//   (isLiveSubagentShell, packages/contracts/src/orchestrationV2.ts:2523);
// - everything else is a finished agent, which T3 files under "Previous agents"
//   (apps/web/src/components/chat/ThreadRelationshipsControl.tsx:169,640-664).
export function subagentActive(t, parent) {
  if (!parent) return false;
  if (parent.pendingBackgroundTasks?.some((task) => task?.kind === "subagent" && task.childThreadId === t.id))
    return true;
  return (
    t.creationSource === "provider" &&
    t.settledOverride !== "settled" &&
    Boolean(parent.activeRunId || inFlight.has(parent.status) || inFlight.has(parent.activityRunStatus))
  );
}
export function normalizeModelOptions(raw) {
  const entries = Array.isArray(raw)
    ? raw.map((o) => (o && typeof o === "object" ? [o.id, o.value] : null)).filter(Boolean)
    : raw && typeof raw === "object"
      ? Object.entries(raw)
      : [];
  const seen = new Set();
  const list = [];
  for (const [id, value] of entries) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    if (typeof value !== "string" && typeof value !== "boolean") continue;
    seen.add(id);
    list.push({ id, value });
  }
  return list.sort((a, b) => a.id.localeCompare(b.id));
}
export function threadRow(t, env, projects) {
  const project = projects.get(t.projectId);
  const selected = t.modelSelection ?? {};
  const provider =
    selected.instanceId ?? selected.provider ?? t.providerInstanceId;
  const entry = env.providers?.get(provider);
  const model = selected.model;
  const cached = env.rows?.get(t.id);
  const sameProvider = cached && cached.provider === provider;
  const projectTitle =
    project?.title ||
    (cached?.projectId === t.projectId ? cached.project : null);
  // A proposed plan needs input only while the thread is still in plan mode
  // (client-runtime state/threadInbox.ts:238); active plans outlive replies that left plan mode.
  const own =
    t.pendingRuntimeRequest ||
    (t.hasActionableProposedPlan && (t.interactionMode ?? "plan") === "plan") ||
    // A subagent's approval raises its parent's hand too (subagent-controls.mjs).
    subagentNeedsApproval(t, env)
      ? "needs_input"
      : t.blockedOnThreadWait ||
          t.status === "waiting" ||
          t.pendingBackgroundTasks?.length ||
          t.pullRequests?.some((pr) => pr.watch)
        ? "waiting"
        : t.activeRunId ||
            inFlight.has(t.status) ||
            inFlight.has(t.activityRunStatus)
          ? "running"
          : "idle";
  const subagent = t.lineage?.relationshipToParent === "subagent";
  const state = subagent && own === "idle"
    ? subagentActive(t, env.shell?.get(t.lineage.parentThreadId)) ? "running" : "finished"
    : own;
  return {
    id: t.id,
    environmentId: env.id,
    title: t.title || "Untitled thread",
    project: projectTitle ?? null,
    projectId: t.projectId,
    projectIcon: project?.projectIcon ?? null,
    // Opaque revision for renderer-side deduplication. Repository paths stay in the backend.
    projectRevision: project?.updatedAt ?? null,
    state,
    updatedAt: t.updatedAt,
    pinned: Boolean(t.pinnedAt),
    pinnedAt: t.pinnedAt ?? null,
    pinOrderKey: t.pinOrderKey ?? null,
    readOnly: subagent,
    parentThreadId: t.lineage?.parentThreadId ?? null,
    provider,
    providerLabel:
      entry?.label ??
      (sameProvider ? cached.providerLabel : null) ??
      provider ??
      null,
    providerDriver:
      entry?.driver ?? (sameProvider ? cached.providerDriver : null) ?? null,
    modelId: model ?? null,
    modelLabel:
      entry?.models.get(model) ??
      (sameProvider && cached.modelId === model ? cached.modelLabel : null) ??
      model ??
      null,
    modelOptions: normalizeModelOptions(selected.options),
    runtimeMode: t.runtimeMode ?? null,
    interactionMode: t.interactionMode ?? "default",
    activeRunId: t.activeRunId,
    background: backgroundWork(t.pendingBackgroundTasks),
    // What the agent is doing and since when (working-status.mjs); the page ticks the time.
    working: shellWorkingStatus(t, own, state),
    // T3 shows Done only on a ready row: requests, work in progress and failures take precedence
    // (SidebarThreadRow.tsx:793-871; mobile thread-list-v2-items.tsx:881).
    unread:
      own === "idle" &&
      t.status !== "failed" &&
      !(t.pendingGuestMessageCount > 0) &&
      unseenCompletion(t),
    // Settle and snooze state (triage.mjs).
    ...triageFields(t),
    // Why the latest run stopped, and its usage-limit recovery (limit-recovery.mjs).
    ...failureFields(t),
    // Git branch, worktree indicator, linked pull requests and linked issues (pull-requests.mjs).
    ...threadGitSummary(t),
    // Goal tracking summary when a goal is active or recorded (context-usage.mjs).
    goal: goalSummary(t),
  };
}
const optionsDefault = [
  { decision: "accept", label: "Allow once" },
  { decision: "decline", label: "Deny" },
];
function displayText(value) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
const approvalKinds = new Set([
  "command",
  "file-read",
  "file-change",
  "permission",
  "mcp-elicitation",
]);
const validApprovalDecisions = new Set([
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
  "cancel",
]);
const fullAccessNotes = {
  ask_rule:
    "An approval rule in the agent's settings applies even with full access.",
  provider_check:
    "The provider requires this safety check even with full access.",
};
// T3 currently emits dynamic_tool; older projections used tool_call.
const activityNames = {
  command_execution: "Command",
  tool_call: "Tool call",
  dynamic_tool: "Tool call",
  file_change: "File change",
  file_search: "File search",
  web_search: "Web search",
  checkpoint: "Checkpoint",
  error: "Error",
};
const MAX_MESSAGE_ATTACHMENTS = 20;
const attachmentTypes = new Set(["image", "file"]);

function sanitizeAttachmentName(raw, type) {
  const fallback = type === "image" ? "Image" : type === "file" ? "File" : "Attachment";
  if (typeof raw !== "string") return fallback;
  // Strip control characters and any directory components so local paths never reach the UI.
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .trim();
  if (!cleaned) return fallback;
  const base = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return base.slice(0, 255) || fallback;
}

export function normalizeAttachments(raw) {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const list = [];
  const seen = new Set();
  for (const item of raw) {
    if (list.length >= MAX_MESSAGE_ATTACHMENTS) break;
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || id.length > 256 || /[\x00-\x1f\x7f-\x9f/\\]/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const type = attachmentTypes.has(item.type) ? item.type : "other";
    const name = sanitizeAttachmentName(item.name, type);
    const mimeType = typeof item.mimeType === "string"
      ? item.mimeType.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim().slice(0, 100)
      : "";
    const sizeBytes = Number.isSafeInteger(item.sizeBytes) && item.sizeBytes >= 0 ? item.sizeBytes : null;
    list.push({ id, type, name, mimeType, sizeBytes });
  }
  return list.length ? list : undefined;
}

function activityMessage(item) {
  const subject = item.toolName || item.fileName || item.pattern ||
    item.patterns?.join(", ") ||
    (item.type === "command_execution" && typeof item.input === "string" && item.input.split("\n")[0]);
  const title = item.title?.trim() || subject || activityNames[item.type];
  const raw = [
    item.input, item.output, item.result, item.error, item.failure, item.fileName,
    item.diffStr, item.oldStr, item.newStr, item.changes, item.files, item.results,
  ].filter(value => value !== undefined && value !== null && value !== "").map(displayText);
  if (Number.isInteger(item.exitCode)) raw.push("Exit code " + item.exitCode);
  const reported = item.failure?.message ?? item.error ?? item.output ?? item.result ??
    (item.type === "command_execution" ? item.input : undefined);
  const summary = typeof reported === "string"
    ? reported.trim().split(/\r?\n/).find(Boolean)?.slice(0, 240) : undefined;
  const failed = item.type === "error" || item.outputIndicatesFailure === true ||
    (Number.isInteger(item.exitCode) && item.exitCode !== 0);
  // T3 shows +additions -deletions for a file change when either count is known, 0 for the other
  // (apps/web/src/components/chat/V2ItemInspector.tsx:348-352; contracts orchestrationV2.ts:1988-1989).
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const lineCounts = item.type === "file_change" &&
    (count(item.additions) !== undefined || count(item.deletions) !== undefined)
    ? { additions: count(item.additions) ?? 0, deletions: count(item.deletions) ?? 0 } : {};
  return {
    id: item.id, role: "tool", title, kind: item.type,
    runId: typeof item.runId === "string" && item.runId ? item.runId : null,
    text: raw.join("\n") || title, summary, ...lineCounts,
    ...(item.outputOmitted || item.type === "file_change" ? {
      loadDetail: true,
      detailRevision: item.updatedAt ?? item.completedAt ?? item.status ?? "",
    } : {}),
    createdAt: item.startedAt ?? item.updatedAt,
    status: failed ? "failed" : item.status,
  };
}
// T3 shows a thought with text as one muted line that expands to the full trace; an empty
// one is hidden (workEntryIsVisibleInGroup, MessagesTimeline.logic.ts:307).
function reasoningMessage(item) {
  return {
    id: item.id, role: "reasoning", text: item.text,
    runId: typeof item.runId === "string" && item.runId ? item.runId : null,
    streaming: item.streaming === true,
    createdAt: item.startedAt ?? item.updatedAt,
  };
}
// projectTurnItemForDetail bounds the command and dynamic-tool fields on T3's side.
// Keep its original strings (including trailing whitespace and truncation markers).
export function rawToolDetail(item, threadId, itemId) {
  if (!item || item.threadId !== threadId || item.id !== itemId)
    throw new Error("This tool activity is no longer available in this thread.");
  if (item.type === "command_execution" || item.type === "dynamic_tool") {
    if (item.output === undefined || item.output === null)
      throw new Error("T3 has not returned this tool’s output yet.");
    return {text: displayText(item.output)};
  }
  if (item.type === "file_change") {
    return {text: activityMessage(item).text};
  }
  throw new Error("This activity does not have on-demand tool output.");
}

export function detail(snapshot, context = {}) {
  const p = snapshot.projection;
  const queued = queuedReplies(p);
  const queuedIds = new Set(queued.map((q) => q.messageId));
  const withdrawn = withdrawnMessageIds(p);
  const messages = (p.messages ?? []).filter((m) => !withdrawn.has(m.id)).map((m) => {
    const attachments = normalizeAttachments(m.attachments);
    return {
      id: m.id,
      role: m.role,
      text: m.text,
      runId: typeof m.runId === "string" && m.runId ? m.runId : null,
      createdAt: m.createdAt,
      streaming: m.streaming,
      ...(attachments ? { attachments } : {}),
      ...(queuedIds.has(m.id) ? { queued: true } : {}),
    };
  });
  const items = p.visibleTurnItems?.map((v) => v.item) ?? p.turnItems ?? [];
  const byRequest = new Map(
    [...(p.turnItems ?? []), ...items]
      .filter((i) => i.type === "approval_request")
      .map((i) => [i.requestId, i]),
  );
  const limitNotices = limitNoticeItemIds(p);
  for (const item of items) {
    if (Object.hasOwn(activityNames, item.type) && !limitNotices.has(item.id)) messages.push(activityMessage(item));
    else if (item.type === "reasoning" && typeof item.text === "string" && item.text.trim())
      messages.push(reasoningMessage(item));
  }
  messages.sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  // A thought that anything came after is done, even if T3 has not closed it yet
  // (settleSupersededReasoning, MessagesTimeline.logic.ts:1431).
  for (const [index, m] of messages.entries())
    if (m.role === "reasoning" && m.streaming && index < messages.length - 1) m.streaming = false;
  // Agent questions are answered separately; see questions.mjs.
  const approvals = (p.runtimeRequests ?? [])
    .filter((r) => r.status === "pending" && r.kind !== "user_input")
    .map((r) => {
      const i = byRequest.get(r.id);
      const prompt = i?.prompt?.trim();
      const requestDetails = [
        prompt,
        i?.appName && "App: " + i.appName,
        i?.reason,
        i?.fullAccessOverride &&
          (fullAccessNotes[i.fullAccessOverride] ||
            "Full access override: " + i.fullAccessOverride),
        i?.pushHooks && displayText(i.pushHooks),
        ...(i?.options ?? [])
          .filter((o) => o.warning)
          .map((o) => o.label + ": " + o.warning),
      ]
        .filter(Boolean)
        .join("\n");
      // T3's full workspace renders named control characters and specialized
      // requests. Only expose decisions for fully readable actions here.
      const optionLabels = (i?.options ?? [])
        .map((o) => (typeof o?.label === "string" ? o.label : ""))
        .join("\n");
      const editable =
        approvalKinds.has(r.kind) &&
        i?.requestKind === r.kind &&
        r.responseCapability?.type === "live" &&
        Boolean(prompt) &&
        (!i.fullAccessOverride ||
          Object.hasOwn(fullAccessNotes, i.fullAccessOverride)) &&
        !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(
          requestDetails + "\n" + optionLabels,
        );
      const options = editable
        ? (i.options ?? optionsDefault).filter(
            (o) =>
              o &&
              typeof o === "object" &&
              validApprovalDecisions.has(o.decision) &&
              typeof o.label === "string" &&
              o.label.trim(),
          )
        : [];
      const request = {
        id: r.id,
        title: i?.title ?? r.kind.replaceAll("_", " "),
        detail: requestDetails || "Inspect the request in Full workspace.",
        options: options.map((o) => ({
          id: o.decision,
          label: o.label.trim(),
          ...(typeof o.warning === "string" && o.warning.trim()
            ? { warning: o.warning.trim() }
            : {}),
        })),
        kind: r.kind,
      };
      const revision = createHash("sha256").update(JSON.stringify(request)).digest("hex");
      return {...request, revision};
    });
  const activeRun = p.runs?.findLast((r) =>
    ["preparing", "starting", "running", "waiting"].includes(r.status),
  );
  const activeAttempt =
    activeRun && p.attempts?.findLast((a) => a.runId === activeRun.id);
  const providerThread = p.providerThreads?.find(
    (t) =>
      t.id ===
      (activeAttempt?.providerThreadId ?? p.thread?.activeProviderThreadId),
  );
  const session =
    providerThread?.providerSessionId &&
    p.providerSessions?.find((s) => s.id === providerThread.providerSessionId);
  const goalSource =
    p.thread?.goal !== undefined
      ? p.thread
      : providerThread && providerThread.goal !== undefined
        ? providerThread
        : context.shell;
  return {
    messages,
    approvals,
    questions: pendingQuestions(p),
    proposedPlan: proposedPlan(p),
    canSteer: Boolean(
      activeRun && session?.capabilities?.turns?.supportsActiveSteering,
    ),
    activeRunId: activeRun?.id ?? null,
    queued,
    plan: currentPlan(p),
    changes: threadChanges(p),
    checkpoints: threadCheckpoints(p),
    // The thread view's phrase; the shell adds what only it knows (working-status.mjs).
    working: detailWorkingStatus(p, context.shell, context.providers),
    // Active context window usage and goal status (context-usage.mjs).
    contextUsage: contextUsageSummary(p),
    goal: goalSummary(goalSource),
  };
}
