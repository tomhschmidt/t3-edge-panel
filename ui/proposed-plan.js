// Proposed plan: read the plan an agent proposed in plan mode, then implement it or ask for changes.
// "Implement plan" sends what T3 0.1.13 sends for an implemented plan (see backend/proposed-plan.mjs).
// Feedback is an ordinary reply, which leaves the thread in plan mode so the agent revises the plan.
const ProposedPlan = (() => {
  // A confirmed implementation may precede the updated projection. Keep its plan hidden until T3 drops it.
  const acknowledged = new Map();
  let session = null;
  let sending = false;

  function pending(t) {
    const scope = key(t);
    const plan = state.histories.get(scope)?.proposedPlan || null;
    const done = acknowledged.get(scope);
    if (done && (!plan || plan.id !== done)) acknowledged.delete(scope);
    return plan && acknowledged.get(scope) !== plan.id ? plan : null;
  }
  function context(t) {
    return [env(t)?.name || t.environmentId, t.project, t.title].filter(Boolean).join(" / ");
  }
  function rendered(plan) {
    const node = window.panelMarkdown ? panelMarkdown.render(plan.markdown) : el("p", "", plan.markdown);
    node.classList.add("plan-markdown");
    return node;
  }
  function preview(plan) {
    if (!plan.available) return plan.detail;
    return rendered(plan).textContent.replace(/\s+/g, " ").trim().slice(0, 160);
  }

  function open(t, plan) {
    if (!t || !plan || state.busy) return;
    session = {scope:key(t), plan, scroll:0};
    go("plan");
  }
  function close(message) {
    session = null;
    if (message) notification(message, 4000, state.selected);
    if (state.page === "plan") go("live");
  }
  // Called after each thread refresh while the page is visible.
  function sync() {
    const t = current();
    if (state.page !== "plan" || !session || sending || !t || key(t) !== session.scope) return;
    const latest = pending(t);
    if (!latest || latest.id !== session.plan.id) return close(session.plan.title + " was implemented or replaced.");
    if (latest.revision !== session.plan.revision) {
      notification("The plan changed. Review it again.", 4000, session.scope);
      open(t, latest);
    }
  }

  async function implement() {
    const t = current();
    if (sending || state.busy || !session || !t || !online(t) || t.readOnly) return;
    const {plan, scope} = session;
    sending = true;
    state.busy = true;
    render();
    let outcome = "";
    try {
      const result = await rpc("implementPlan", {...target(t), planId:plan.id, expectedRevision:plan.revision});
      outcome = result?.status === "confirmed" ? "confirmed" : "unknown";
    } catch (e) {
      notification(err(e), 6000, scope);
    } finally {
      sending = false;
      state.busy = false;
    }
    if (outcome === "confirmed") {
      acknowledged.set(scope, plan.id);
      session = null;
    }
    if (outcome && state.page === "plan") state.page = "live";
    await refreshDetail(t);
    render();
    if (outcome === "confirmed" && state.selected === scope)
      notification("Implementing · " + plan.title + ".", 4000, scope);
    else if (outcome === "unknown")
      notification("Confirmation was interrupted. Check the thread before implementing again.", 6000, scope);
    else sync();
    scheduleRefresh();
  }
  function confirmImplement() {
    if (sending || state.busy || !session) return;
    modal("Implement this plan?", "T3 leaves plan mode and asks the agent to carry out the plan now.", [
      ["Keep reviewing"],
      ["Implement plan", implement, true],
    ]);
  }
  // Feedback is the thread's own reply draft, sent as an ordinary reply.
  function feedback(t, voice) {
    if (sending || state.busy || !t || t.readOnly) return;
    session = null;
    if (voice) return startVoice(t);
    openReview(t);
    if (!draft().text) editKeyboard();
  }

  function outline(body) {
    const list = line("plan-outline scroll");
    for (const heading of body.querySelectorAll("h1,h2,h3")) {
      const text = heading.textContent.trim();
      if (!text) continue;
      const b = btn(text, () => {
        body.scrollTo({top:heading.offsetTop - body.offsetTop - 6});
      }, "plan-outline-entry" + (heading.tagName === "H3" ? " minor" : ""), null, sending);
      list.append(b);
    }
    return list.childElementCount ? list : null;
  }

  function draw() {
    const t = current();
    const plan = t && session?.scope === key(t) ? pending(t) : null;
    if (!plan || plan.id !== session.plan.id) {
      session = null;
      state.page = "live";
      live();
      return;
    }
    if (plan.revision !== session.plan.revision) queueMicrotask(sync);
    const reachable = online(t) && !t.readOnly;

    const head = section("inset question-head plan-head",
      el("span", "question-kicker plan-kicker", plan.available ? "Proposed plan · Plan mode" : "Read in Full workspace"),
      el("h1", "", plan.title));
    const body = line("question-body plan-body scroll");
    body.append(plan.available ? rendered(plan) : el("p", "question-fallback", plan.detail));
    const middle = section("cell question-center plan-center", head, body);

    const left = section("cell rail question-rail plan-rail",
      line("approval-rail-head plan-rail-head", label("Proposed plan")));
    const sections = plan.available ? outline(body) : null;
    left.append(sections || el("p", "plan-note", "The agent is waiting in plan mode for you to decide."),
      el("p", "question-context", context(t)));

    const actions = section("cell actions question-actions plan-actions");
    let status = "";
    if (!online(t)) status = (env(t)?.name || t.environmentId) + " is offline. Reconnect to act on this plan.";
    else if (t.readOnly) status = "This subagent is read-only. Act on its plan in Full workspace.";
    else if (sending) status = "Sending…";
    if (plan.available) {
      const go_ = act(sending ? "Sending…" : "Implement plan", "ok", confirmImplement, "question-send plan-implement", !reachable || sending);
      go_.id = "plan-implement";
      actions.append(label("Decide"), go_, label("Ask for changes"), buttonRow(
        act("Dictate feedback", "mic", () => feedback(t, true), "", !reachable || sending || draft().uncertain),
        act(draft().text ? "Review draft" : "Type feedback", draft().text ? "draft" : "keyboard",
          () => feedback(t, false), "", !reachable || sending)));
    } else {
      actions.append(label("Plan"), act("Full workspace", "workspace", () => workspace(t), "primary hero", !online(t)));
    }
    if (status) {
      const note = el("p", "question-status", status);
      note.setAttribute("role", "status");
      actions.append(note);
    }
    const footer = line("question-footer",
      btn("Back to thread", () => close(), "pill", "back", sending));
    if (plan.available) footer.append(btn("Full workspace", () => workspace(t), "pill", "workspace", !online(t)));
    actions.append(footer);

    app.append(left, middle, actions);
    if (session.scroll) body.scrollTop = session.scroll;
    body.addEventListener("scroll", () => { if (session) session.scroll = body.scrollTop; }, {passive:true});
  }

  function rail(t, plan) {
    const head = line("approval-rail-head plan-rail-head", label("Proposed plan"));
    const queue = line("approval-queue plan-queue scroll");
    const button = btn(plan.title, () => open(t, plan), "approval-entry plan-entry", null, state.busy);
    button.dataset.planId = plan.id;
    const text = preview(plan);
    if (text) button.append(el("small", "approval-preview plan-preview", text));
    queue.append(button, el("p", "plan-hint", "Read it, then implement it or ask for changes."));
    return [head, queue];
  }

  return {pending, rail, open, render:draw, sync};
})();
