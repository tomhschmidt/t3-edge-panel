"use strict";

// Stop agent for the selected thread's active run. The confirmation binds to
// the run shown when Stop was tapped, so a late confirm never stops a newer run.
const stopRun = (() => {
  const stopping = new Map();
  // Ignore taps that land on the dialog right after it opens (double taps).
  const settleMs = 400;

  function runOf(t) {
    if (!t || t.readOnly || !online(t)) return null;
    const runId = state.histories.get(key(t))?.activeRunId;
    if (!runId || (t.activeRunId && t.activeRunId !== runId)) return null;
    return runId;
  }

  function available(t) {
    return Boolean(runOf(t));
  }

  function button(t) {
    const runId = runOf(t);
    const pending = stopping.get(key(t)) === runId;
    const b = act(pending ? "Stopping…" : "Stop agent", "stop", () => confirm(t, runId), "warn stop-run", pending);
    b.id = "stop-run";
    return b;
  }

  function confirm(t, runId) {
    if (!runId || stopping.get(key(t)) === runId) return;
    document.getElementById("stop-confirm")?.remove();
    const opened = performance.now();
    const wrap = el("div", "dialog-wrap");
    wrap.id = "stop-confirm";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Stop this run?");
    const close = () => {
      wrap.remove();
      document.removeEventListener("keydown", escape, true);
    };
    const escape = (event) => {
      if (event.key === "Escape") close();
    };
    const guarded = (fn) => () => {
      if (performance.now() - opened < settleMs) return;
      close();
      fn?.();
    };
    const keep = btn("Keep running", guarded(), "pill primary");
    const stop = btn("Stop agent", guarded(() => dispatch(t, runId)), "pill warn");
    wrap.onclick = (event) => {
      if (event.target === wrap) guarded()();
    };
    wrap.append(section("dialog",
      el("h2", "", "Stop this run?"),
      el("p", "", "The agent stops working on “" + (t.title || "Untitled thread") +
        "”. Queued replies stay paused until you tap Resume queue under Queued replies."),
      line("modal-foot", keep, stop)));
    document.body.append(wrap);
    document.addEventListener("keydown", escape, true);
    keep.focus({preventScroll: true});
  }

  async function dispatch(t, runId) {
    const k = key(t);
    if (state.selected !== k || runOf(current()) !== runId) {
      notification("The run changed or ended. Review the thread before stopping it.", 4000, k);
      refreshDetail(t);
      return;
    }
    stopping.set(k, runId);
    if (state.page === "live") render();
    let message, status;
    try {
      const reply = await rpc("interrupt", {...target(t), expectedRunId: runId});
      status = reply?.status;
      message = {
        stopped: "Run stopped.",
        stopping: "Stop requested. The run is ending.",
        ended: "The run had already ended.",
        rejected: reply?.error || "The run changed. Review the thread before stopping it.",
      }[status] || "Stop unconfirmed. Check the thread before trying again.";
    } catch (e) {
      message = err(e);
    }
    notification(message, 5000, k);
    await refreshDetail(t);
    // After an accepted request, the control stays inert until T3 reports
    // a different run, or none. Any other outcome allows another attempt.
    if (status !== "stopping") stopping.delete(k);
    if (state.page === "live") render();
    scheduleRefresh();
  }

  return {available, button};
})();
