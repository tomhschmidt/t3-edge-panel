import { createHash } from "node:crypto";
import { ConnectionLost } from "./rpc.mjs";
// Proposed plans follow pingdotgg/t3code v0.1.13:
// - A plan is actionable while it is the thread's active proposed_plan artifact, the thread is in
//   plan mode and its latest run has settled (packages/client-runtime/src/state/threadInbox.ts:30,238;
//   apps/web/src/components/Sidebar.logic.ts:1337-1349; ProjectionStore.ts:2039-2041).
// - The thread detail always carries active plans with their full markdown
//   (apps/server/src/orchestration-v2/threadHistoryPaging.ts:746-759).
// - Implementing switches the thread to the default interaction mode before the turn, as the
//   composer does (apps/web/src/components/ChatView.tsx:2271-2285, useComposerSend.ts:1497-1506;
//   client-runtime operations/commands.ts:767-775), then dispatches the plan with the implementation
//   prefix (apps/web/src/proposedPlan.ts:78) and sourcePlanRef, which T3 validates and uses to mark
//   the plan completed (client-runtime operations/commands.ts:906-908; Orchestrator.ts:8042-8090).

export const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";
// Characters that draw as nothing, reorder text or break lines. Tab, line feed and CR are allowed.
const undrawn = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u;
const limits = { markdown: 60000, title: 200 };
const fallbackTitle = "Proposed plan";
const settling = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function headingText(line) {
  const heading = /^ {0,3}#{1,6}([ \t].*)?$/.exec(line);
  if (!heading) return null;
  return (heading[1] ?? "").replace(/[ \t]#+[ \t]*$/, "").trim();
}

// Like T3's proposedPlanTitle and stripDisplayedPlanMarkdown (packages/shared/src/proposedPlanText.ts):
// a leading title heading becomes the title, and a "Summary" heading right after it is dropped.
export function splitPlan(markdown) {
  const lines = markdown.replace(/^﻿/, "").trimEnd().split(/\r\n?|\n/);
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  const title = headingText(lines[start] ?? "");
  if (!title) return { title: null, body: lines.join("\n") };
  start++;
  while (lines[start]?.trim() === "") start++;
  if (headingText(lines[start] ?? "")?.toLowerCase() === "summary") {
    start++;
    while (lines[start]?.trim() === "") start++;
  }
  return { title, body: lines.slice(start).join("\n") };
}

function activePlan(p, id) {
  const threadId = p.thread?.id;
  return (p.plans ?? []).findLast(
    (plan) =>
      plan?.kind === "proposed_plan" &&
      plan.status === "active" &&
      (plan.threadId === undefined || plan.threadId === threadId) &&
      (id === undefined || plan.id === id),
  );
}
const settled = (p) =>
  !(p.runs ?? []).some((r) => settling.has(r.status)) &&
  !(p.runtimeRequests ?? []).some((r) => r.status === "pending");

function panelPlan(plan) {
  const markdown = typeof plan.markdown === "string" ? plan.markdown : "";
  const revision = hash([plan.id, markdown]);
  let detail = "";
  if (!markdown.trim() || plan.detailInTurnItem) detail = "Open Full workspace to read this plan.";
  else if (markdown.length > limits.markdown) detail = "This plan is too long for the panel. Read it in Full workspace.";
  else if (undrawn.test(markdown)) detail = "This plan has content the panel can’t show. Read it in Full workspace.";
  const { title, body } = detail ? { title: null, body: "" } : splitPlan(markdown);
  return {
    id: plan.id,
    title: title && title.length <= limits.title ? title : fallbackTitle,
    available: !detail,
    ...(detail ? { detail } : { markdown: body }),
    revision,
  };
}

// The thread's actionable proposed plan as the panel shows it, or null.
export function proposedPlan(p) {
  if (p?.thread?.interactionMode !== "plan" || !settled(p)) return null;
  const plan = activePlan(p);
  return plan ? panelPlan(plan) : null;
}

export function makePlanOperations({ scoped, connect, projection, authorizedThread }) {
  const messageFor = (p, messageId) => (p.messages ?? []).find((m) => m.id === messageId);
  async function implementPlan(a) {
    if (typeof a.planId !== "string" || !a.planId || a.planId.length > 512)
      throw new Error("Select a proposed plan.");
    const e = scoped(a);
    const sock = await connect(e);
    const snap = await projection(e, a.threadId);
    authorizedThread(e, a.threadId);
    const p = snap.projection;
    const plan = activePlan(p, a.planId);
    const id = hash([e.id, a.threadId, a.planId, a.expectedRevision]);
    const messageId = "edge-plan-message-" + id;
    // A retry after a dropped acknowledgement finds its own message and the plan completed.
    if (messageFor(p, messageId)) return { status: "confirmed" };
    if (!plan) throw new Error("This plan was implemented or replaced. Refresh the thread.");
    if (!settled(p)) throw new Error("The agent is still working on this thread. Try again when it finishes.");
    const shown = panelPlan(plan);
    if (typeof a.expectedRevision !== "string" || a.expectedRevision !== shown.revision)
      throw new Error("The plan changed. Review it again before implementing.");
    if (!shown.available) throw new Error(shown.detail);
    // Plan mode was left by this panel's earlier attempt, or elsewhere; the plan is still active.
    const commands = [];
    if (p.thread.interactionMode !== "default")
      commands.push({
        type: "thread.interaction-mode.set",
        commandId: "edge-plan-mode-" + id,
        threadId: a.threadId,
        interactionMode: "default",
      });
    commands.push({
      type: "message.dispatch",
      commandId: "edge-plan-" + id,
      threadId: a.threadId,
      messageId,
      createdBy: "user",
      creationSource: "web",
      text: PLAN_IMPLEMENTATION_PROMPT_PREFIX + plan.markdown,
      attachments: [],
      sourcePlanRef: { threadId: a.threadId, planId: plan.id },
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
    for (const command of commands) {
      try {
        await sock.call("orchestration.dispatchCommand", command);
      } catch (err) {
        if (!(err instanceof ConnectionLost)) throw err;
        // The command may have landed. Deterministic IDs make a retry safe either way.
        try {
          const after = await projection(e, a.threadId);
          if (messageFor(after.projection, messageId)) return { status: "confirmed" };
        } catch {}
        return { status: "unknown" };
      }
    }
    return { status: "confirmed" };
  }
  return { implementPlan };
}
