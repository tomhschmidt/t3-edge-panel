"use strict";
// The agent's task list beside the thread title. Like T3's Tasks section
// (apps/web/src/components/chat/ThreadDetailsTasks.tsx), the collapsed view keeps the count and
// the current step: the first running step, else the first pending one, else "All done".
const AgentPlan = (() => {
  let open = null; // JSON [thread key, plan id] of the expanded list
  const statusNames = {completed:"Completed", running:"In progress", pending:"Pending"};

  // Mirrors T3's formatDuration (packages/shared/src/orchestrationTimingCopy.ts).
  function duration(ms) {
    if (ms < 1000) return Math.max(1, Math.round(ms)) + "ms";
    if (ms < 10000) return Math.round(ms / 100) / 10 + "s";
    const total = Math.round(ms / 1000);
    if (total < 60) return total + "s";
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    if (!h) return m + "m " + s + "s";
    return h + "h" + (m ? " " + m + "m" : "") + (s ? " " + s + "s" : "");
  }
  function plan(t) {
    const p = t && state.histories.get(key(t))?.plan;
    return p && Array.isArray(p.steps) && p.total > 0 ? p : null;
  }
  function stepStatus(step) {
    if (!step) return "pending";
    if (step.status === "running" || step.status === "in_progress" || step.status === "inProgress") return "running";
    if (step.status === "completed") return "completed";
    return "pending";
  }
  function stepText(step) {
    if (!step) return "";
    return step.unsupported ? "Step can’t be shown here" : (step.text || "");
  }
  function currentStep(p) {
    return p.steps.find(s => stepStatus(s) === "running") || p.steps.find(s => stepStatus(s) === "pending") || null;
  }
  function scope(t, p) {
    return JSON.stringify([key(t), p.id]);
  }
  function toggle(t) {
    const p = plan(t);
    if (!p) return;
    open = open === scope(t, p) ? null : scope(t, p);
    render();
  }
  function fitSheet(sheet) {
    requestAnimationFrame(() => {
      const conv = sheet.closest(".conversation");
      if (!conv || !sheet.isConnected) return;
      const room = conv.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top - 6;
      if (room > 0) sheet.style.maxHeight = room + "px";
    });
  }
  function sheet(t, p) {
    const previous = document.getElementById("plan-sheet");
    const list = el("ol", "plan-steps");
    for (const step of p.steps) {
      const st = stepStatus(step);
      const row = el("li", "plan-step plan-" + st + (step.unsupported ? " plan-unsupported" : ""));
      const mark = el("span", "plan-mark");
      mark.setAttribute("aria-hidden", "true");
      if (st === "completed") mark.append(icon("ok"));
      const text = el("span", "plan-step-text");
      text.append(el("span", "plan-sr", statusNames[st] + ": "), stepText(step));
      row.append(mark, text);
      if (Number.isFinite(step.durationMs)) row.append(el("span", "plan-duration", duration(step.durationMs)));
      list.append(row);
    }
    if (p.hiddenSteps > 0) list.append(el("li", "plan-more", p.hiddenSteps + " more in Full workspace"));
    const head = line("plan-sheet-head", label("Tasks"),
      el("span", "plan-sheet-count", p.completed + " of " + p.total + " completed"),
      btn("Hide", () => toggle(t), "pill plan-hide"));
    const body = el("div", "plan-sheet scroll");
    body.id = "plan-sheet";
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", "Agent tasks");
    body.append(head);
    if (p.explanation) body.append(el("p", "plan-explanation", p.explanation));
    else if (p.explanationUnsupported) body.append(el("p", "plan-explanation plan-unsupported", "The plan’s note can’t be shown here. Open Full workspace to read it."));
    body.append(list);
    if (previous) body.scrollTop = previous.scrollTop;
    fitSheet(body);
    return body;
  }
  // Adds the task chip (and, when expanded, the checklist) to the conversation's title card.
  function decorate(card, t) {
    const p = plan(t);
    if (!p) {
      if (open && JSON.parse(open)[0] === key(t)) open = null;
      return card;
    }
    if (open && JSON.parse(open)[0] === key(t) && open !== scope(t, p)) open = null;
    const expanded = open === scope(t, p);
    const step = currentStep(p);
    const done = p.total > 0 && p.completed === p.total;
    const currentLabel = done
      ? "All done"
      : (step && stepText(step)) || Math.max(1, p.total - p.completed) + " remaining";
    const chip = el("button", "plan-chip" + (done ? " plan-done" : ""));
    chip.type = "button";
    chip.id = "plan-chip";
    chip.setAttribute("aria-expanded", String(expanded));
    chip.setAttribute("aria-label", (expanded ? "Hide tasks, " : "Show tasks, ") + p.completed + " of " + p.total + " completed");
    const bar = el("span", "plan-bar");
    const fill = el("span", "plan-fill");
    fill.style.width = (100 * p.completed / p.total).toFixed(1) + "%";
    bar.append(fill);
    chip.append(
      line("plan-chip-head", el("span", "plan-chip-label", "Tasks"), el("span", "plan-count", p.completed + "/" + p.total)),
      bar,
      el("span", "plan-current" + (!done && step?.unsupported ? " plan-unsupported" : ""), currentLabel),
    );
    chip.onclick = () => toggle(t);
    card.classList.add("has-plan");
    card.append(chip);
    if (expanded) card.append(sheet(t, p));
    return card;
  }
  return {decorate, toggle, duration};
})();
