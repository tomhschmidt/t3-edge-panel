// Agent questions: answer a pending T3 user-input request on the panel.
// Draft answers follow T3's client-runtime state/pendingUserInput.ts (v0.1.13), so the panel
// sends what the T3 web and mobile clients would send for the same taps.
const Questions = (() => {
  // A confirmed answer may precede the updated projection. Keep it hidden until T3 drops it.
  const acknowledged = new Map();
  // Answers survive leaving the page while the request and its revision stay the same.
  const drafts = new Map();
  let session = null;
  let sending = false;
  let advanceTimer = 0;

  function pending(t) {
    const scope = key(t);
    const requests = state.histories.get(scope)?.questions || [];
    const answered = acknowledged.get(scope);
    if (!answered) return requests;
    for (const id of answered) if (!requests.some(r => r.id === id)) answered.delete(id);
    if (!answered.size) acknowledged.delete(scope);
    return requests.filter(r => !answered.has(r.id));
  }

  const trimmed = value => typeof value === "string" && value.trim() ? value.trim() : null;
  function draftFor(q) {
    const answers = session.answers;
    if (!Object.hasOwn(answers, q.id))
      answers[q.id] = {selected:[], custom:q.initialAnswer !== undefined ? q.initialAnswer : ""};
    return answers[q.id];
  }
  // resolvePendingUserInputAnswer: a typed answer wins over choices; null means unanswered.
  function resolve(q, d) {
    const custom = !q.allowCustomAnswer ? null : q.initialAnswer !== undefined ? d.custom : trimmed(d.custom);
    if (custom !== null && custom.length > 0) return custom;
    if (q.required === false && !q.options.length) return "";
    const offered = new Set(q.options.map(o => o.value));
    const selected = [...new Set(d.selected)].filter(v => offered.has(v));
    if (q.multiSelect) return selected.length ? selected : (custom ?? (q.required === true ? null : []));
    return selected[0] ?? custom;
  }
  const ready = q => resolve(q, draftFor(q)) !== null || q.required === false;
  // buildPendingUserInputAnswers: an optional question left unanswered gets no entry.
  function build() {
    const answers = {};
    for (const q of session.request.questions) {
      const answer = resolve(q, draftFor(q));
      if (answer === null) {
        if (q.required === false) continue;
        return null;
      }
      answers[q.id] = answer;
    }
    return answers;
  }
  function shownSelected(q, d, value) {
    return !(q.allowCustomAnswer && trimmed(d.custom)) && d.selected.includes(value);
  }
  function toggle(q, value) {
    const d = draftFor(q);
    const selected = !q.multiSelect ? [value]
      : d.selected.includes(value) ? d.selected.filter(v => v !== value) : [...d.selected, value];
    session.answers[q.id] = {selected, custom:""};
  }
  function setCustom(q, text) {
    if (!q.allowCustomAnswer) return;
    const d = draftFor(q);
    const keep = q.initialAnswer === undefined && !text.trim();
    session.answers[q.id] = {selected:keep ? d.selected : [], custom:text};
  }

  function context(t) {
    return [env(t)?.name || t.environmentId, t.project, t.title].filter(Boolean).join(" / ");
  }
  function open(t, request) {
    if (!t || !request || state.busy) return;
    const scope = key(t);
    const id = JSON.stringify([scope, request.id]);
    let saved = drafts.get(id);
    if (!saved || saved.revision !== request.revision) {
      saved = {revision:request.revision, answers:{}, index:0, reviewing:false};
      drafts.set(id, saved);
    }
    session = Object.assign(saved, {scope, request, id});
    go("question");
  }
  function close(message) {
    clearTimeout(advanceTimer);
    session = null;
    if (message) notification(message, 4000, state.selected);
    if (state.page === "question") go("live");
  }
  // Called after each thread refresh while the page is visible.
  function sync() {
    const t = current();
    if (state.page !== "question" || !session || sending || !t || key(t) !== session.scope) return;
    const latest = pending(t).find(r => r.id === session.request.id);
    if (!latest) return close(session.request.title + " was answered or closed.");
    if (latest.revision !== session.request.revision) {
      drafts.delete(session.id);
      notification("The question changed. Review it again.", 4000, session.scope);
      open(t, latest);
    }
  }

  function advance() {
    clearTimeout(advanceTimer);
    const questions = session?.request.questions || [];
    const q = questions[session?.index];
    if (!q || !ready(q)) return;
    if (session.index === questions.length - 1) session.reviewing = true;
    else session.index++;
    session.scroll = 0;
    render();
  }
  function step(index) {
    clearTimeout(advanceTimer);
    session.index = index;
    session.reviewing = false;
    session.scroll = 0;
    render();
  }
  function choose(q, option) {
    if (sending) return;
    toggle(q, option.value);
    render();
    // Like T3, a single choice moves on shortly after it is tapped.
    if (!q.multiSelect) {
      const at = session.index;
      advanceTimer = setTimeout(() => {
        if (state.page === "question" && session?.index === at && !session.reviewing) advance();
      }, 200);
    }
  }
  function type(q) {
    if (sending || !q.allowCustomAnswer) return;
    clearTimeout(advanceTimer);
    const request = session.request.id;
    openKeyboard("Answer · " + q.header, draftFor(q).custom, value => {
      if (session?.request.id === request) setCustom(q, value);
      go("question");
    });
  }

  async function send(dismiss = false) {
    const t = current();
    if (sending || state.busy || !session || !t || !online(t)) return;
    const {request, scope} = session;
    const answers = dismiss ? null : build();
    if (!dismiss && !answers) return;
    sending = true;
    state.busy = true;
    render();
    let outcome = "";
    try {
      const result = await rpc(dismiss ? "dismissQuestion" : "answerQuestion", {
        ...target(t), requestId:request.id, expectedRevision:request.revision,
        ...(dismiss ? {} : {answers}),
      });
      outcome = result?.status === "confirmed" ? "confirmed" : "unknown";
    } catch (e) {
      notification(err(e), 6000, scope);
    } finally {
      sending = false;
      state.busy = false;
    }
    if (outcome === "confirmed") {
      if (!acknowledged.has(scope)) acknowledged.set(scope, new Set());
      acknowledged.get(scope).add(request.id);
      drafts.delete(session?.id);
      session = null;
    }
    if (outcome && state.page === "question") state.page = "live";
    await refreshDetail(t);
    render();
    if (outcome === "confirmed" && state.selected === scope) {
      const next = pending(t)[0];
      notification((dismiss ? "Dismissed · " : "Answer sent · ") + request.title +
        (next ? ". Next: " + next.title : "."), 4000, scope);
    } else if (outcome === "unknown") {
      notification("Confirmation was interrupted. Check the thread before answering again.", 6000, scope);
    } else sync();
    scheduleRefresh();
  }
  function dismiss() {
    if (sending || state.busy) return;
    modal("Dismiss this question?", "The agent won’t receive an answer.", [
      ["Keep question"],
      ["Dismiss question", () => send(true), true],
    ]);
  }

  function hint(q) {
    const own = q.allowCustomAnswer && q.options.length ? " or type your own" : "";
    const base = !q.options.length ? "Type your answer" : q.multiSelect ? "Choose any that apply" + own : "Choose one" + own;
    return base + (q.required === false ? " · Optional" : "");
  }
  function markdown(text, cls) {
    const node = window.panelMarkdown ? panelMarkdown.render(text) : el("p", "", text);
    node.classList.add(cls);
    return node;
  }
  function describe(q, answer) {
    if (answer === undefined) return el("span", "question-none", "Skipped");
    if (Array.isArray(answer))
      return answer.length ? el("span", "", answer.map(v => q.options.find(o => o.value === v)?.label ?? v).join(", "))
        : el("span", "question-none", "None selected");
    if (answer === "") return el("span", "question-none", "No answer");
    const option = !q.multiSelect && q.options.find(o => o.value === answer);
    return option ? el("span", "", option.label) : el("span", "question-typed", answer);
  }

  function questionView(q) {
    const d = draftFor(q);
    const body = line("question-body scroll");
    body.append(markdown(q.question, "question-text"));
    const choices = line("question-options" + (q.options.length > 3 ? " question-grid" : ""));
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", q.header);
    for (const option of q.options) {
      const selected = shownSelected(q, d, option.value);
      const choice = btn("", () => choose(q, option), "question-option" + (q.multiSelect ? " multi" : ""), null, sending);
      choice.replaceChildren(el("i", "question-mark"), line("question-option-text",
        el("strong", "", option.label), ...(option.description ? [el("small", "", option.description)] : [])));
      choice.setAttribute("aria-pressed", String(selected));
      const wrap = line("question-choice", choice);
      if (option.preview) wrap.append(markdown(option.preview, "question-preview"));
      choices.append(wrap);
    }
    if (q.options.length) body.append(choices);
    if (q.allowCustomAnswer) {
      const typed = q.initialAnswer !== undefined ? d.custom : trimmed(d.custom);
      const own = btn("", () => type(q), "question-custom" + (typed ? " filled" : ""), null, sending);
      own.append(icon("keyboard"), line("question-option-text",
        el("strong", "", typed ? "Your answer" : q.options.length ? "Type your own answer" : "Type your answer"),
        ...(typed ? [el("small", "question-typed", typed)] : [])));
      own.setAttribute("aria-label", typed ? "Edit your answer: " + typed : "Type your answer");
      body.append(own);
    }
    return body;
  }
  function reviewView() {
    const body = line("question-body question-review scroll");
    for (const [index, q] of session.request.questions.entries()) {
      const answer = resolve(q, draftFor(q));
      const row = btn("", () => step(index), "question-review-row", null, sending);
      row.replaceChildren(el("small", "", q.header), el("span", "question-review-q", markdown(q.question, "question-plain").textContent.trim()),
        answer === null && q.required !== false ? el("span", "question-missing", "Needs an answer")
          : describe(q, answer ?? undefined));
      row.setAttribute("aria-label", "Edit " + q.header);
      body.append(row);
    }
    return body;
  }

  function draw() {
    const t = current();
    const request = t && session?.scope === key(t) ? pending(t).find(r => r.id === session.request.id) : null;
    if (!request) {
      session = null;
      state.page = "live";
      live();
      return;
    }
    if (request.revision !== session.request.revision) queueMicrotask(sync);
    const {questions} = session.request;
    const reachable = online(t) && !t.readOnly;
    const answers = request.answerable ? build() : null;

    const steps = line("question-steps scroll");
    for (const [index, q] of questions.entries()) {
      const active = !session.reviewing && index === session.index;
      const b = btn("", () => step(index), "question-step" + (active ? " active" : ""), null, sending);
      const answer = resolve(q, draftFor(q));
      b.append(el("strong", "", q.header), el("small", "", answer === null ? (q.required === false ? "Skipped" : "Needs answer")
        : Array.isArray(answer) && !answer.length ? "None selected" : "Answered"));
      if (active) b.setAttribute("aria-current", "step");
      steps.append(b);
    }
    if (questions.length) {
      const review = btn("", () => { if (answers) { session.reviewing = true; render(); } }, "question-step" + (session.reviewing ? " active" : ""), null, sending || !answers);
      review.append(el("strong", "", "Review"), el("small", "", answers ? "Ready to send" : "Answer all first"));
      if (session.reviewing) review.setAttribute("aria-current", "step");
      steps.append(review);
    }
    const left = section("cell rail question-rail",
      line("approval-rail-head", label("Agent question"), el("span", "approval-count", String(questions.length || 1))),
      steps, el("p", "question-context", context(t)));

    const q = questions[session.index];
    const head = section("inset question-head");
    let body;
    if (!request.answerable) {
      head.append(el("span", "question-kicker", "Answer in Full workspace"), el("h1", "", request.title));
      body = line("question-body scroll", el("p", "question-fallback", request.detail));
    } else if (session.reviewing) {
      head.append(el("span", "question-kicker", "Review before sending"), el("h1", "", "Your answers"));
      body = reviewView();
    } else {
      head.append(el("span", "question-kicker",
        (questions.length > 1 ? "Question " + (session.index + 1) + " of " + questions.length + " · " : "") + hint(q)),
        el("h1", "", q.header));
      body = questionView(q);
    }
    const middle = section("cell question-center", head, body);

    const actions = section("cell actions question-actions");
    let status = "";
    if (!online(t)) status = (env(t)?.name || t.environmentId) + " is offline. Reconnect to answer.";
    else if (t.readOnly && request.answerable) status = "This subagent is read-only. Answer in Full workspace.";
    else if (sending) status = "Sending…";
    if (request.answerable && !session.reviewing) {
      const last = session.index === questions.length - 1;
      const next = act(last ? "Review answers" : "Next question", last ? "ok" : "send", advance, "primary hero", sending || !ready(q));
      next.id = "question-next";
      actions.append(label("Answer"), next, buttonRow(
        act("Previous", "back", () => step(session.index - 1), "", sending || session.index === 0),
        act("Keyboard", "keyboard", () => type(q), "", sending || !q.allowCustomAnswer)));
    } else if (request.answerable) {
      const submit = act(sending ? "Sending…" : "Send answers", "send", () => send(), "question-send", !answers || !reachable || sending);
      submit.id = "question-send";
      actions.append(label("Review"), submit,
        act("Edit answers", "draft", () => step(questions.length - 1), "question-secondary", sending));
    } else {
      actions.append(label("Answer"), act("Full workspace", "workspace", () => workspace(t), "primary hero", !online(t)));
    }
    if (status) {
      const note = el("p", "question-status", status);
      note.setAttribute("role", "status");
      actions.append(note);
    }
    const footer = line("question-footer",
      btn("Back to thread", () => close(), "pill", "back", sending));
    if (request.answerable) footer.append(btn("Full workspace", () => workspace(t), "pill", "workspace", !online(t)));
    actions.append(footer);
    if (request.dismissible)
      actions.append(btn("Dismiss question", dismiss, "pill question-dismiss", "no", sending || !reachable));

    app.append(left, middle, actions);
    if (session.scroll) body.scrollTop = session.scroll;
    body.addEventListener("scroll", () => { if (session) session.scroll = body.scrollTop; }, {passive:true});
  }

  function rail(t, requests) {
    const count = el("span", "approval-count", String(requests.length));
    const head = line("approval-rail-head", label(requests.length > 1 ? "Agent questions" : "Agent question"), count);
    head.classList.add("question-rail-head");
    const queue = line("approval-queue question-queue scroll");
    for (const request of requests) {
      const button = btn(request.title, () => open(t, request), "approval-entry question-entry", null, state.busy);
      button.dataset.questionId = request.id;
      const first = request.questions[0];
      const preview = first ? markdown(first.question, "question-plain").textContent.trim() : request.detail;
      const more = request.questions.length > 1 ? request.questions.length + " questions · " : "";
      if (preview) button.append(el("small", "approval-preview", more + preview));
      queue.append(button);
    }
    return [head, queue];
  }

  return {pending, rail, open, render:draw, sync};
})();
