// Subagent approvals and Stop, as T3 0.1.13's own clients offer them.
//
// Approvals: a thread lists the pending approvals of the subagents below it, labelled with each
// subagent's title, and answers them with runtime-request.respond on the subagent's own thread
// (apps/web/src/components/chat/ChildThreadApprovals.tsx, apps/mobile/src/features/threads/
// ChildThreadApprovals.tsx; createChildThreadApprovalsAtom in packages/client-runtime/src/state/
// threadRequests.ts:627; childThreadInputsAtom and subagentRequest in state/threadShell.ts:115,517).
// Provider-native subagents ask on their parent's own thread, so only T3 delegate_task children
// with a live run raise one, and their ancestors show "needs input" like their own approvals do
// (resolveSidebarThreadStatus, apps/web/src/components/Sidebar.logic.ts:975).
//
// Stop: one running subagent, through its parent's subagent record, mirroring SubagentStopButton
// (apps/mobile/src/features/threads/SubagentStopButton.tsx), resolveSubagentStopTarget
// (threadAgentsPresentation.ts) and interruptThreadTurn with a subagentId (packages/client-runtime/
// src/operations/commands.ts:917).
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

const runLive = new Set(["preparing", "starting", "running", "waiting"]);
// isOrchestrationV2WorkActive (contracts orchestrationV2.ts), isActiveSubagentStatus.
const workActive = new Set(["pending", "running", "waiting"]);
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// isChildRunLive (threadShell.ts:51): an approval outlives its run only as a dead request.
function childRunLive(t) {
  return t.activityRunStatus !== undefined ? t.activityRunStatus !== null : runLive.has(t.status);
}
// A subagent whose live run waits on an approval (subagentRequest, threadShell.ts:115;
// hasPendingApprovals, client-runtime state/models.ts:364).
export function asksForApproval(t) {
  const kind = t?.pendingRuntimeRequest?.kind;
  return (
    t?.lineage?.relationshipToParent === "subagent" &&
    typeof kind === "string" && kind !== "user_input" && kind !== "auth_refresh" &&
    t.creationSource !== "provider" && childRunLive(t)
  );
}
// parentId and the threads above it through subagent links, nearest first (the flag walk in
// pendingSubagentRequestsByThread, threadShell.ts:160-180).
export function subagentLineage(shell, parentId) {
  const ids = [];
  const seen = new Set();
  for (let id = parentId; id && !seen.has(id); ) {
    seen.add(id);
    ids.push(id);
    const t = shell?.get(id);
    id = t?.lineage?.relationshipToParent === "subagent" ? t.lineage.parentThreadId : null;
  }
  return ids;
}
// Whether a subagent anywhere below t waits on an approval: its row needs input.
export function subagentNeedsApproval(t, env) {
  if (!env?.shell) return false;
  for (const child of env.shell.values())
    if (asksForApproval(child) && subagentLineage(env.shell, child.lineage.parentThreadId).includes(t.id))
      return true;
  return false;
}
// Asking subagents below threadId, breadth first like childThreadInputsAtom (threadShell.ts:545-570).
function askingSubagents(shell, threadId) {
  const children = new Map();
  for (const t of shell.values()) {
    const parent = t.lineage?.relationshipToParent === "subagent" ? t.lineage.parentThreadId : null;
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(t);
  }
  const asking = [];
  const seen = new Set([threadId]);
  const queue = [threadId];
  for (const id of queue)
    for (const child of children.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      queue.push(child.id);
      if (asksForApproval(child)) asking.push(child);
    }
  return asking;
}

// resolveSubagentStopTarget (threadAgentsPresentation.ts): "agent", "workflow" or null.
export function subagentStopTarget(s) {
  if (!s || !workActive.has(s.status)) return null;
  if (s.workflow != null)
    return s.status === "running" && s.origin === "provider_native" && s.driver === "claudeAgent" &&
      Boolean(s.nativeTaskRef?.nativeId) ? "workflow" : null;
  if (s.origin === "app_owned" && s.childThreadId != null) return "agent";
  if (
    s.origin === "provider_native" && s.driver === "claudeAgent" && s.runId != null &&
    s.nativeTaskRef?.strength === "strong" && s.nativeTaskRef.nativeId != null
  )
    return "agent";
  return null;
}
// formatSubagentDisplayTitle (client-runtime state/subagentDisplay.ts:68).
function displayTitle(title) {
  const shown = title.replace(/^Subagent:\s*/i, "");
  const path = /^\/root\/(?:[^/]+\/)*([^/]+)\/?$/u.exec(shown);
  if (path === null) return shown;
  const name = path[1].replace(/[_\s]+/gu, " ").trim();
  return name.replace(/(^|\s)\S/gu, (letter) => letter.toUpperCase()) || shown;
}
// promptTitle (client-runtime state/subagentRuntime.ts:189).
function promptTitle(prompt) {
  if (prompt.length <= 80) return prompt;
  let end = 77;
  const previous = prompt.charCodeAt(end - 1), next = prompt.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return prompt.slice(0, end) + "...";
}
// The name SubagentStopButton confirms: a workflow's name, else the agent row's title.
export function subagentLabel(s) {
  if (typeof s.workflow?.name === "string") return s.workflow.name;
  const title = s.title?.trim();
  if (title) return displayTitle(title);
  const prompt = typeof s.prompt === "string" ? s.prompt.trim() : "";
  return prompt ? promptTitle(prompt) : "Subagent";
}
// A record that is no longer running: "stopped" when a stop ended it, else "ended".
function outcome(record) {
  if (!record) return "ended";
  if (workActive.has(record.status)) return null;
  return ["interrupted", "cancelled"].includes(record.status) ? "stopped" : "ended";
}

export function makeSubagentControls({ scoped, connect, projection, authorizedThread, detail }) {
  const inFlight = new Map();
  // Parent projections read for a subagent's Stop offer, while the parent's shell is unchanged.
  const parents = new Map();

  async function childApprovals(e, threadId) {
    const lists = await Promise.all(
      askingSubagents(e.shell, threadId).map(async (child) => {
        try {
          const from = e.rows.get(child.id)?.title || child.title || "Subagent";
          return detail(await projection(e, child.id)).approvals.map((request) => ({
            ...request, threadId: child.id, from,
          }));
        } catch {
          // An unreadable child leaves its own view to report the error.
          return [];
        }
      }),
    );
    return lists.flat();
  }
  async function subagents(e, parentId, fresh = false) {
    const parent = e.shell.get(parentId);
    const cacheKey = JSON.stringify([e.id, parentId]);
    const cached = parents.get(cacheKey);
    if (!fresh && cached && parent && cached.updatedAt === parent.updatedAt && Date.now() - cached.at < 5000)
      return cached.subagents;
    const list = (await projection(e, parentId)).projection.subagents ?? [];
    parents.delete(cacheKey);
    parents.set(cacheKey, { updatedAt: parent?.updatedAt, at: Date.now(), subagents: list });
    if (parents.size > 4) parents.delete(parents.keys().next().value);
    return list;
  }
  // A live subagent's Stop, offered only when T3 can stop its task (resolveSubagentStopTarget).
  async function stopOffer(e, row) {
    if (!row?.readOnly || !row.parentThreadId || !["running", "waiting", "needs_input"].includes(row.state))
      return null;
    if (!e.shell.has(row.parentThreadId)) return null;
    const record = (await subagents(e, row.parentThreadId)).find((s) => s.childThreadId === row.id);
    const kind = subagentStopTarget(record);
    return kind ? { subagentId: record.id, kind, label: subagentLabel(record) } : null;
  }
  // The selected thread's detail, with its subagents' approvals and, for a subagent, its Stop.
  async function withSubagents(e, threadId, info) {
    const [approvals, stop] = await Promise.all([
      childApprovals(e, threadId),
      stopOffer(e, e.rows.get(threadId)).catch(() => null),
    ]);
    return {
      ...info,
      approvals: [...info.approvals, ...approvals],
      ...(stop ? { subagentStop: stop } : {}),
    };
  }
  // Subagents stay read-only, except for a decision on their own pending approval. The page
  // names the thread it answered from; the fresh projection must still place the subagent
  // under it. approve() then checks that the request is still pending on that subagent.
  function authorizeApproval(e, a, snap) {
    const row = e.rows.get(a.threadId);
    if (!row?.readOnly || typeof a.parentThreadId !== "string" || !a.parentThreadId)
      return authorizedThread(e, a.threadId);
    if (!e.rows.has(a.parentThreadId))
      throw new Error("Thread is archived, deleted or no longer available.");
    const lineage = snap.projection.thread?.lineage;
    if (
      lineage?.relationshipToParent !== "subagent" ||
      !subagentLineage(e.shell, lineage.parentThreadId).includes(a.parentThreadId)
    )
      throw new Error("This subagent no longer belongs to that thread. Refresh the thread.");
    return row;
  }

  // interruptThreadTurn with a subagentId (commands.ts:917-944), or stopWorkflow.
  async function send(sock, e, parentId, record, kind, id) {
    if (kind === "workflow")
      return sock.call("orchestration.stopWorkflow", { threadId: parentId, subagentId: record.id });
    const stopTask = {
      type: "subagent.stop",
      commandId: "edge-subagent-stop-" + id,
      threadId: parentId,
      runId: record.runId,
      subagentId: record.id,
    };
    if (record.origin !== "app_owned") return sock.call("orchestration.dispatchCommand", stopTask);
    // The parent ends the task even when its child lost track of it. Older servers reject this
    // for app-owned tasks, so the child stop below still runs.
    if (record.runId != null)
      await sock.call("orchestration.dispatchCommand", stopTask).catch(() => {});
    const child = record.childThreadId;
    const config = await sock.call("server.getConfig", {});
    if (config?.environment?.capabilities?.threadStop === true)
      return sock.call("orchestration.dispatchCommand", {
        type: "thread.stop", commandId: "edge-thread-stop-" + id, threadId: child,
      });
    const run = ((await projection(e, child)).projection.runs ?? []).findLast((r) => runLive.has(r.status));
    if (!run) return;
    // The same command as Stop agent on that thread (interrupt.mjs).
    return sock.call("orchestration.dispatchCommand", {
      type: "run.interrupt",
      commandId: "edge-interrupt-" + hash([e.id, child, run.id, "interrupt"]),
      threadId: child,
      runId: run.id,
      holdQueue: true,
    });
  }
  async function stop(a) {
    const e = scoped(a);
    if (typeof a.subagentId !== "string" || !a.subagentId)
      throw new Error("Select a running subagent to stop.");
    const id = hash([e.id, a.threadId, a.subagentId, "subagent-stop"]);
    if (inFlight.has(id)) return inFlight.get(id);
    const operation = (async () => {
      const sock = await connect(e);
      const row = e.rows.get(a.threadId);
      if (!row) throw new Error("Thread is archived, deleted or no longer available.");
      if (!row.readOnly || !row.parentThreadId) throw new Error("Select a running subagent to stop.");
      const parentId = row.parentThreadId;
      if (!e.rows.has(parentId)) throw new Error("Thread is archived, deleted or no longer available.");
      const read = async () =>
        (await subagents(e, parentId, true)).find((s) => s.childThreadId === a.threadId) ?? null;
      const record = await read();
      if (record && record.id !== a.subagentId)
        return { status: "rejected", error: "This agent changed. Review it before stopping it." };
      // Refuse a subagent that is no longer running.
      const ended = outcome(record);
      if (ended) return { status: ended };
      const kind = subagentStopTarget(record);
      const failed = kind === "workflow" ? "Could not stop workflow." : "Could not stop agent.";
      if (!kind) throw new Error(failed + " Stop it in Full workspace.");
      try {
        await send(sock, e, parentId, record, kind, id);
      } catch (err) {
        if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
        // T3 refuses a stop for a task that ended in the meantime.
        let after;
        try {
          after = await read();
        } catch {
          after = undefined;
        }
        const settled = after !== undefined && outcome(after);
        if (settled) return { status: settled };
        if (err instanceof Rejected) throw new Error(failed);
        return { status: "unknown" };
      }
      try {
        const settled = outcome(await read());
        if (settled) return { status: settled };
      } catch {}
      return { status: "stopping" };
    })();
    inFlight.set(id, operation);
    try {
      return await operation;
    } finally {
      inFlight.delete(id);
    }
  }

  return { withSubagents, authorizeApproval, stop };
}
