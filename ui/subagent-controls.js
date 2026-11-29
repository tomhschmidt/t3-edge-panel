"use strict";

// Subagent approvals and Stop, as in T3 0.1.13's own clients (backend/subagent-controls.mjs).
// A parent's approval queue also holds its subagents' pending approvals, labelled
// "Approval from {title}" (apps/mobile/src/features/threads/ChildThreadApprovals.tsx), and each
// decision goes to that subagent's own thread. A running subagent's title card offers Stop,
// confirmed like SubagentStopButton (apps/mobile/src/features/threads/SubagentStopButton.tsx).
const SubagentControls = (() => {
  // Ignore taps that land on the dialog right after it opens (double taps).
  const settleMs = 400;
  const stopping = new Map();

  // Requests a subagent raised carry its thread and title.
  function approvalSource(request) {
    if (!request?.threadId || !request.from) return null;
    const from = el("small", "approval-from", "Approval from " + request.from);
    from.title = from.textContent;
    return from;
  }
  // A subagent's request is answered on its own thread, bound to the thread it was answered from.
  function approvalTarget(t, request) {
    if (request?.threadId && request.threadId !== t.id)
      return {environmentId: t.environmentId, threadId: request.threadId, parentThreadId: t.id};
    if (t.readOnly && t.parentThreadId) return {...target(t), parentThreadId: t.parentThreadId};
    return target(t);
  }

  // The backend offers Stop only for a live subagent whose task T3 can stop.
  function offer(t) {
    if (!t?.readOnly || !online(t) || t.state === "finished") return null;
    const stop = state.histories.get(key(t))?.subagentStop;
    return stop?.subagentId ? stop : null;
  }
  const noun = o => o.kind === "workflow" ? "workflow" : "agent";
  function stopControl(t) {
    const o = offer(t);
    if (!o) {
      if (t) stopping.delete(key(t));
      return null;
    }
    const pending = stopping.get(key(t)) === o.subagentId;
    const b = btn(pending ? "Stopping…" : "Stop " + noun(o), () => confirm(t, o), "subagent-stop warn", "stop", pending);
    b.id = "subagent-stop";
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-label", (pending ? "Stopping " : "Stop ") + noun(o) + " " + o.label);
    return b;
  }

  function confirm(t, o) {
    if (stopping.get(key(t)) === o.subagentId) return;
    document.getElementById("subagent-stop-confirm")?.remove();
    const opened = performance.now();
    const heading = o.kind === "workflow" ? "Stop workflow?" : "Stop agent?";
    const wrap = el("div", "dialog-wrap");
    wrap.id = "subagent-stop-confirm";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", heading);
    const close = () => {
      wrap.remove();
      document.removeEventListener("keydown", escape, true);
    };
    const escape = event => {
      if (event.key === "Escape") close();
    };
    const guarded = fn => () => {
      if (performance.now() - opened < settleMs) return;
      close();
      fn?.();
    };
    const cancel = btn("Cancel", guarded(), "pill primary");
    const stop = btn("Stop", guarded(() => dispatch(t, o)), "pill warn", "stop");
    wrap.onclick = event => {
      if (event.target === wrap) guarded()();
    };
    wrap.append(section("dialog subagent-stop-dialog",
      el("h2", "", heading),
      el("p", "", o.kind === "workflow" ? "Every running agent in " + o.label + " stops." : "Stop " + o.label + "?"),
      line("modal-foot", cancel, stop)));
    document.body.append(wrap);
    document.addEventListener("keydown", escape, true);
    cancel.focus({preventScroll: true});
  }

  async function dispatch(t, o) {
    const k = key(t);
    if (state.selected !== k || offer(current())?.subagentId !== o.subagentId) {
      notification("The " + noun(o) + " changed or finished. Review it before stopping it.", 4000, k);
      refreshDetail(t);
      return;
    }
    stopping.set(k, o.subagentId);
    if (state.page === "live") render();
    const failed = "Could not stop " + noun(o) + ".";
    const Noun = noun(o)[0].toUpperCase() + noun(o).slice(1);
    let status, message;
    try {
      const reply = await rpc("stopSubagent", {...target(t), subagentId: o.subagentId});
      status = reply?.status;
      message = {
        stopped: Noun + " stopped.",
        stopping: "Stop requested. The " + noun(o) + " is ending.",
        ended: "The " + noun(o) + " had already finished.",
        rejected: reply?.error || "The " + noun(o) + " changed. Review it before stopping it.",
      }[status] || "Stop unconfirmed. Check the " + noun(o) + " before trying again.";
    } catch (e) {
      // T3's own clients say only "Could not stop agent"; keep the panel's reason after it.
      message = err(e).startsWith("Could not stop") ? err(e) : failed + " " + err(e);
    }
    notification(message, 5000, k);
    await refreshDetail(t);
    // After an accepted request the control stays inert until the agent ends.
    if (status !== "stopping") stopping.delete(k);
    if (state.page === "live") render();
    scheduleRefresh();
  }

  return {approvalSource, approvalTarget, stopControl};
})();
