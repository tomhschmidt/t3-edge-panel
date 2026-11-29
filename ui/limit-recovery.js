"use strict";

// Why the open thread stopped. A run stopped on a usage limit gets T3's recovery card
// (apps/mobile/src/features/threads/UsageLimitRecoveryCard.tsx): when the limit resets, and
// Resume at reset or Snooze until reset. Any other run error gets a quieter notice, worded and
// toned by lastErrorClass like T3's web banner and sidebar
// (apps/web/src/components/chat/ThreadErrorBanner.tsx; sidebar/SidebarThreadRow.tsx:394-407).
// List rows show T3's Limited and Failed states (apps/mobile/src/features/threads/threadListV2.ts:297,
// thread-list-v2-items.tsx:156-167). Rows carry `failure` from backend/limit-recovery.mjs.
const PanelLimitRecovery = (() => {
  // packages/shared/src/usageLimits.ts:106-114.
  const USAGE_URL = "https://chatgpt.com/#settings/Usage";
  const ADMIN_REQUEST = "I've reached the limit for using my ChatGPT plan in T3 Code. Could you increase our workspace's usage limits so I can continue?\n\nGo to admin.openai.com → Workspace → Usage limits. Thank you!";
  // The reset time reads like the usage strip's reset times (usage-limits.js) and T3 mobile's card.
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const glyphs = {
    gauge: "M12 14l4-4M3.34 19a10 10 0 1 1 17.32 0",
    alert: "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 8v4m0 4h.01",
  };
  // Per thread and run, like the card T3 keys by run (ThreadDetailScreen.tsx:1748-1752).
  const local = new Map();
  const dismissed = new Set();
  const expanded = new Set();
  const copies = new Map();
  let deadlineTimer = 0;

  const ms = value => typeof value === "string" ? Date.parse(value) : Number.NaN;
  const scope = (t, runId) => JSON.stringify([key(t), runId]);
  const status = (t, runId) => local.get(scope(t, runId)) || {pending: null, error: null, copied: false, actionPending: false};
  function update(t, runId, change) {
    local.set(scope(t, runId), {...status(t, runId), ...change});
    if (state.page === "live" && current() && key(current()) === key(t)) render();
  }
  function glyph(name) {
    if (!paths[name]) paths[name] = glyphs[name];
    return icon(name);
  }

  // limitRecoveryOwnsSnooze (packages/client-runtime/src/state/threadExecution.ts:665-680).
  function owns(t, runId) {
    const f = t?.failure, r = f?.recovery;
    return Boolean(r?.snooze && runId && r.runId === runId && f.resetAt && r.resetAt === f.resetAt &&
      t.snoozedUntil && ms(t.snoozedUntil) === ms(f.resetAt));
  }
  // The thread screens let the card own that snooze and its Wake now (ThreadDetailScreen.tsx:656-667).
  function ownsSnooze(t) {
    return Boolean(t?.failure?.failed && t.failure.limited) && owns(t, t.failure.runId);
  }

  // UsageLimitRecoveryCard.tsx:36-104. Subagents and offline hosts show the card without recovery.
  function card(t, now = Date.now()) {
    const f = t?.failure;
    if (!f?.failed || !f.runId || !(f.limited || f.chatGpt)) return null;
    const resetAt = f.resetAt;
    // The server refuses recovery while a request is pending (UsageLimitRecoveryBanner.tsx:55).
    const canSchedule = !t.readOnly && online(t) && !t.settled && !f.requestPending &&
      resetAt !== null && ms(resetAt) > ms(f.stoppedAt);
    const resetPassed = resetAt !== null && ms(resetAt) <= now;
    const r = f.recovery;
    const scheduled = Boolean(r && r.runId === f.runId && r.resetAt === resetAt && r.autoResume);
    // A snooze past the reset holds the resume until the thread wakes.
    const displayAt = canSchedule && scheduled && t.snoozedUntil && ms(t.snoozedUntil) > ms(resetAt)
      ? t.snoozedUntil : resetAt;
    const displayPassed = displayAt !== null && ms(displayAt) <= now;
    const resumesUpcoming = canSchedule && scheduled && !displayPassed;
    const shownAt = resumesUpcoming ? displayAt : resetAt;
    const date = shownAt ? dateFormat.format(ms(shownAt)) : null;
    const when = date === null ? null : resumesUpcoming ? "Resumes " + date + "." : resetPassed ? "Reset " + date + "." : "Resets " + date + ".";
    const own = status(t, f.runId);
    const workspace = f.chatGpt === "workspace";
    const text = workspace
      ? own.copied ? "Request copied. Send it to your workspace admin."
        : "You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits."
      : f.chatGpt ? when ?? "Review your usage settings in ChatGPT."
        : when !== null ? "Usage limit reached. " + when
          : "Usage limit reached. The provider did not report a reset time. Retry manually when your limit is available.";
    return {
      runId: f.runId, resetAt, canSchedule, scheduled, resetPassed, chatGpt: f.chatGpt, text,
      title: f.chatGpt ? "ChatGPT usage limit reached" : null,
      snoozed: owns(t, f.runId) && !resetPassed,
      // Re-render when the shown time passes.
      deadlines: [resetAt, displayAt].map(ms).filter(at => at > now),
    };
  }

  async function toggle(shown, action) {
    const t = state.threads.find(row => key(row) === key(shown)) || shown;
    const m = card(t);
    if (!m?.canSchedule) return "Could not change limit recovery.";
    if (status(t, m.runId).pending) return null;
    if (action === "snooze" && !m.snoozed && ms(m.resetAt) <= Date.now()) {
      const error = "The reset time has passed. Retry the thread manually.";
      update(t, m.runId, {error});
      return error;
    }
    update(t, m.runId, {pending: action, error: null});
    let error = null;
    try {
      const reply = await rpc("limitRecovery.set", {
        ...target(t), runId: m.runId, resetAt: m.resetAt,
        ...(action === "resume" ? {autoResume: !m.scheduled} : {snooze: !m.snoozed}),
      });
      if (reply?.status === "rejected") error = reply.error || "Could not change limit recovery.";
      else if (reply?.status !== "updated") error = "Change unconfirmed. Check the thread before trying again.";
    } catch (e) {
      error = err(e) || "Could not change limit recovery.";
    }
    update(t, m.runId, {pending: null, error});
    scheduleRefresh();
    return error;
  }

  // OpenAI's partner guidelines specify the ChatGPT notice and its action (UsageLimitRecoveryCard.tsx:120-150).
  function chatGptAction(t, m) {
    const own = status(t, m.runId);
    if (m.chatGpt === "workspace") {
      return btn("Copy request for admin", () => {
        if (status(t, m.runId).actionPending) return;
        const channel = window.webkit?.messageHandlers?.panel;
        const id = crypto.randomUUID();
        const finish = ok => {
          if (!copies.has(id)) return;
          clearTimeout(copies.get(id).timer);
          copies.delete(id);
          update(t, m.runId, ok ? {actionPending: false, copied: true, error: null}
            : {actionPending: false, error: "Could not copy the request. Try again."});
        };
        copies.set(id, {finish, timer: setTimeout(() => finish(false), 3500)});
        update(t, m.runId, {actionPending: true, copied: false, error: null});
        try {
          if (!channel) throw new Error("no native clipboard");
          channel.postMessage({op: "clipboard.copy", requestId: id, text: ADMIN_REQUEST});
        } catch {
          finish(false);
        }
      }, "pill limit-action", null, own.actionPending);
    }
    const b = btn("Manage usage", () => {
      const channel = window.webkit?.messageHandlers?.panel;
      update(t, m.runId, {error: null});
      try {
        if (!channel) throw new Error("no native link handler");
        channel.postMessage({op: "link.open", url: USAGE_URL});
      } catch {
        update(t, m.runId, {error: "Could not open ChatGPT. Go to chatgpt.com → Settings → Usage."});
      }
    }, "pill limit-action");
    b.setAttribute("role", "link");
    return b;
  }
  window.addEventListener("panel-native", ({detail}) => {
    if (detail?.type === "clipboard" && copies.has(detail.requestId)) copies.get(detail.requestId).finish(detail.ok === true);
  });

  function cardNode(t, m) {
    const own = status(t, m.runId);
    const body = line("limit-body");
    if (m.title) body.append(el("strong", "limit-title", m.title));
    body.append(el("p", "limit-text", m.text));
    if (own.error) {
      const e = el("p", "limit-error", own.error);
      e.setAttribute("role", "alert");
      body.append(e);
    }
    const actions = line("limit-actions");
    if (m.chatGpt) actions.append(chatGptAction(t, m));
    if (m.canSchedule) {
      const resume = btn(own.pending === "resume" ? "Saving…"
        : m.scheduled ? "Cancel auto-resume" : m.resetPassed ? "Resume now" : "Resume at reset",
      () => toggle(t, "resume"), "pill limit-action", null, Boolean(own.pending));
      resume.dataset.action = "resume";
      const snooze = btn(own.pending === "snooze" ? "Saving…" : m.snoozed ? "Wake now" : "Snooze until reset",
        () => toggle(t, "snooze"), "pill limit-action", null, Boolean(own.pending) || (!m.snoozed && m.resetPassed));
      snooze.dataset.action = "snooze";
      actions.append(resume, snooze);
    }
    const node = section("limit-slot limit-card" + (m.chatGpt ? " chatgpt" : ""), glyph("gauge"), body);
    if (actions.childElementCount) node.append(actions);
    node.id = "limit-card";
    if (m.chatGpt) node.setAttribute("role", "alert");
    node.setAttribute("aria-label", [m.title, m.text].filter(Boolean).join(" "));
    return node;
  }

  // getThreadErrorBannerMessage (ThreadErrorBanner.tsx:35-52): a JSON payload shows its error.message.
  function bannerMessage(error) {
    try {
      const message = JSON.parse(error)?.error?.message;
      return typeof message === "string" && message.trim() ? message : error;
    } catch {
      return error;
    }
  }
  function notice(t) {
    const f = t?.failure;
    if (!f?.error || card(t)) return null;
    const id = JSON.stringify([key(t), f.runId, f.error]);
    if (dismissed.has(id)) return null;
    const warning = f.errorClass === "usage_limit" || Boolean(f.chatGpt);
    return {
      id, warning, text: f.error, collapsed: bannerMessage(f.error),
      lead: f.chatGpt ? "ChatGPT usage limit reached" : f.errorClass === "usage_limit" ? "Usage limit reached" : "Error occurred",
    };
  }
  function noticeNode(t, n) {
    const open = expanded.has(n.id);
    const body = line("limit-body");
    const text = el("p", "limit-notice-text" + (open ? " scroll" : ""));
    text.append(el("strong", "limit-lead", n.lead), " ", open ? n.text : n.collapsed);
    body.append(text);
    const actions = line("limit-actions");
    // ExpandableText offers the full error when it is longer than its collapsed form (ExpandableText.tsx:24).
    const more = btn(open ? "Show less" : "Show full error", () => {
      if (!expanded.delete(n.id)) expanded.add(n.id);
      render();
    }, "pill limit-action limit-more");
    more.setAttribute("aria-expanded", String(open));
    more.dataset.always = String(n.collapsed !== n.text || n.text.length > 180 || n.text.includes("\n"));
    const dismiss = btn("", () => {
      dismissed.add(n.id);
      expanded.delete(n.id);
      render();
    }, "pill limit-dismiss", "no");
    dismiss.setAttribute("aria-label", "Dismiss error");
    actions.append(more, dismiss);
    const node = section("limit-slot limit-notice " + (n.warning ? "warning" : "error"), glyph("alert"), body, actions);
    node.id = "limit-notice";
    node.setAttribute("role", "status");
    if (open) node.classList.add("open");
    return node;
  }

  // List rows and the title card: T3's Limited stays until the limit clears; Failed shows until the
  // failure is seen, like Done (threadListV2.ts:348-356). Requests and work in progress come first.
  function chipFor(t, title) {
    const f = t?.failure;
    if (!f?.failed || !online(t) || t.state === "needs_input" || t.state === "running") return null;
    if (f.limited) return line("state limited", dot(), el("span", "", "Limited"));
    if (title || (f.unseen && key(t) !== state.selected)) return line("state failed", dot(), el("span", "", "Failed"));
    return null;
  }
  const chip = t => chipFor(t, false);

  // Called from live() after the timeline updates. The slot sits under the conversation, where
  // T3 shows the card above its composer, and keeps Latest clear of it.
  function place(conv, t) {
    const titleStatus = conv.querySelector(".title-card .title-status > .state");
    const titleState = chipFor(t, true);
    if (titleStatus && titleState) titleStatus.replaceWith(titleState);
    const history = conv.querySelector("#history");
    const old = conv.querySelector(":scope > .limit-slot");
    const m = card(t);
    const n = m ? null : notice(t);
    const node = history && (m ? cardNode(t, m) : n ? noticeNode(t, n) : null);
    const before = old?.offsetHeight || 0;
    const latest = conv.isConnected && Boolean(history) && nearLatest(history);
    const scrolled = old?.querySelector(".limit-notice-text.scroll")?.scrollTop || 0;
    old?.remove();
    if (node) history.after(node);
    conv.classList.toggle("has-limit-slot", Boolean(node));
    // A new conversation is attached at the end of live(); measure once it is on screen.
    const measure = () => {
      const text = node?.querySelector(".limit-notice-text");
      const more = node?.querySelector(".limit-more");
      // Offer the full error only when the one-line view cuts it short.
      if (more && more.dataset.always !== "true" && !node.classList.contains("open") &&
          text.scrollWidth <= text.clientWidth + 1) more.remove();
      if (text?.classList.contains("scroll")) text.scrollTop = scrolled;
      const height = node?.isConnected ? node.offsetHeight : 0;
      conv.style.setProperty("--limit-slot-space", height + "px");
      if (latest && height !== before) history.scrollTop = history.scrollHeight;
    };
    if (conv.isConnected) measure();
    else queueMicrotask(measure);
    clearTimeout(deadlineTimer);
    const next = m?.deadlines.length ? Math.min(...m.deadlines) : 0;
    if (next) deadlineTimer = setTimeout(() => {
      if (state.page === "live" && !state.busy) render();
    }, Math.min(Math.max(next - Date.now() + 50, 50), 2 ** 31 - 1));
  }

  // Wake for a snooze the card owns, from the Settle sheet (useThreadLifecycle.tsx:286-308).
  function wake(t) {
    return toggle(t, "snooze");
  }

  return {card, notice, chip, place, ownsSnooze, wake};
})();
