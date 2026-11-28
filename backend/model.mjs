// Protocol names, fields and default approval choices follow pingdotgg/t3code v0.1.13.
const inFlight = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
  "queued",
]);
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
  const state =
    t.pendingRuntimeRequest || t.hasActionableProposedPlan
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
    readOnly: t.lineage?.relationshipToParent === "subagent",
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
    activeRunId: t.activeRunId,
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
const fullAccessNotes = {
  ask_rule:
    "An approval rule in the agent's settings applies even with full access.",
  provider_check:
    "The provider requires this safety check even with full access.",
};
export function detail(snapshot) {
  const p = snapshot.projection;
  const messages = (p.messages ?? []).map((m) => ({
    id: m.id,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
    streaming: m.streaming,
  }));
  const items = p.visibleTurnItems?.map((v) => v.item) ?? p.turnItems ?? [];
  const byRequest = new Map(
    [...(p.turnItems ?? []), ...items]
      .filter((i) => i.type === "approval_request")
      .map((i) => [i.requestId, i]),
  );
  for (const i of items) {
    if (
      ![
        "command_execution",
        "tool_call",
        "file_change",
        "checkpoint",
        "error",
      ].includes(i.type)
    )
      continue;
    const title = i.title ?? i.toolName ?? i.type.replaceAll("_", " ");
    const body = [
      i.input,
      i.output,
      i.result,
      i.error,
      i.fileName,
      i.diffStr,
      i.changes,
      i.files,
    ]
      .filter(Boolean)
      .map(displayText)
      .join("\n");
    messages.push({
      id: i.id,
      role: "tool",
      text: body ? title + "\n" + body : title,
      createdAt: i.startedAt ?? i.updatedAt,
      status: i.status,
    });
  }
  messages.sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  const approvals = (p.runtimeRequests ?? [])
    .filter((r) => r.status === "pending")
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
      // requests. Only expose one-time decisions for fully readable actions here.
      const editable =
        approvalKinds.has(r.kind) &&
        i?.requestKind === r.kind &&
        r.responseCapability?.type === "live" &&
        Boolean(prompt) &&
        (!i.fullAccessOverride ||
          Object.hasOwn(fullAccessNotes, i.fullAccessOverride)) &&
        !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(
          requestDetails,
        );
      const options = editable
        ? (i.options ?? optionsDefault).filter((o) =>
            ["accept", "decline"].includes(o.decision),
          )
        : [];
      return {
        id: r.id,
        title: i?.title ?? r.kind.replaceAll("_", " "),
        detail: requestDetails || "Inspect the request in Full workspace.",
        options: options.map((o) => ({ id: o.decision, label: o.label })),
        kind: r.kind,
      };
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
  return {
    messages,
    approvals,
    canSteer: Boolean(
      activeRun && session?.capabilities?.turns?.supportsActiveSteering,
    ),
    activeRunId: activeRun?.id ?? null,
  };
}
