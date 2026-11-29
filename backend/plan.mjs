// The agent's task list (todo_list plan artifact), following pingdotgg/t3code v0.1.13:
// contracts orchestrationV2.ts OrchestrationV2PlanStep / OrchestrationV2PlanArtifact,
// apps/web/src/session-logic.ts findLatestTaskList for which list is current, and
// apps/web/src/components/chat/ThreadDetailsTasks.tsx for counts and the current step.

// Characters that draw as nothing, reorder text or break lines. Tab and line feed are allowed.
const undrawn = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u;
export const planLimits = { steps: 40, text: 400, explanation: 1200 };
const statuses = new Set(["pending", "running", "completed"]);

// Long text is shortened by code point so a surrogate pair is never split.
function clip(value, max) {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : value;
}
function readable(value, max) {
  if (typeof value !== "string" || !value.trim()) return { text: null, unsupported: false };
  if (undrawn.test(value)) return { text: null, unsupported: true };
  return { text: clip(value.trim(), max), unsupported: false };
}

// T3 never closes a todo list when its run ends; the newest run's non-superseded list stays
// current. Snapshots do not load plans in run order, so the run ordinal decides, and a later
// entry wins a tie (session-logic.ts:244-260). An empty list shows nothing.
export function latestTaskList(p) {
  const ordinals = new Map((p.runs ?? []).map((r) => [r.id, r.ordinal]));
  let latest = null;
  for (const plan of p.plans ?? []) {
    if (plan?.kind !== "todo_list" || plan.status === "superseded" || !Array.isArray(plan.steps))
      continue;
    if (latest === null || (ordinals.get(plan.runId) ?? -1) >= (ordinals.get(latest.runId) ?? -1))
      latest = plan;
  }
  return latest === null || latest.steps.length === 0 ? null : latest;
}

export function currentPlan(p) {
  const plan = latestTaskList(p);
  if (!plan) return null;
  // The newest turn item for this plan carries its timestamps, and its explanation when a
  // bounded snapshot moved the detail there (threadHistoryPaging.ts:750-760).
  const item = [...(p.turnItems ?? []), ...(p.visibleTurnItems?.map((v) => v.item) ?? [])]
    .filter((i) => i?.type === "todo_list" && i.planId === plan.id)
    .sort((a, b) => String(a.updatedAt ?? "").localeCompare(String(b.updatedAt ?? "")))
    .at(-1);
  const completed = plan.steps.filter((s) => s?.status === "completed").length;
  const steps = plan.steps.slice(0, planLimits.steps).map((s, index) => {
    const known = statuses.has(s?.status);
    const { text } = readable(s?.text, planLimits.text);
    return {
      id: typeof s?.id === "string" ? s.id : "step-" + index,
      status: known ? s.status : "pending",
      ...(text && known ? { text } : { unsupported: true }),
      ...(known && Number.isFinite(s.durationMs) && s.durationMs >= 0 ? { durationMs: s.durationMs } : {}),
    };
  });
  const explanation = readable(plan.explanation ?? item?.explanation, planLimits.explanation);
  const run = (p.runs ?? []).find((r) => r.id === plan.runId);
  return {
    id: plan.id,
    runId: plan.runId ?? null,
    runActive: ["queued", "preparing", "starting", "running", "waiting"].includes(run?.status),
    total: plan.steps.length,
    completed,
    steps,
    hiddenSteps: plan.steps.length - steps.length,
    explanation: explanation.text,
    ...(explanation.unsupported ? { explanationUnsupported: true } : {}),
    updatedAt: item?.updatedAt ?? item?.startedAt ?? null,
  };
}
