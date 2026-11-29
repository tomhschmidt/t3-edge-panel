"use strict";

// Settle and snooze for top-level threads, following T3 0.1.13's sidebar shelves
// (apps/web/src/components/Sidebar.tsx:705-716, 2047-2056): a snoozed thread lists under
// Snoozed until it wakes, a settled one under Settled, and their subagents go with them.
// Rows carry settled, snoozedUntil, snoozeWoken and snoozeBlocked from backend/triage.mjs.
const PanelTriage = (() => {
  const INDEFINITE = "9999-12-31T23:59:59.000Z";
  // Ignore taps that land on the sheet right after it opens (double taps).
  const settleMs = 400;
  const pending = new Map();
  let cache = {threads: null, until: 0, parked: new Map()};
  let wakeTimer = 0;

  const parent = t => t.readOnly && t.parentThreadId ? JSON.stringify([t.environmentId, t.parentThreadId]) : null;

  // threadSettled.ts:158-167. A subagent's open request raises its parent's hand (threadSettled.ts:110).
  function snoozed(t, now, children) {
    if (!t.snoozedUntil || t.snoozeWoken) return false;
    const wake = Date.parse(t.snoozedUntil);
    if (!(wake > now)) return false;
    return !(children.get(key(t)) || []).some(c => c.state === "needs_input");
  }

  // Thread key -> "snoozed" | "settled" for parked top-level threads and their subagents.
  function parkedMap() {
    const now = Date.now();
    if (cache.threads === state.threads && now < cache.until) return cache.parked;
    const byKey = new Map(state.threads.map(t => [key(t), t]));
    const children = new Map();
    for (const t of state.threads) {
      const p = parent(t);
      if (!p) continue;
      if (!children.has(p)) children.set(p, []);
      children.get(p).push(t);
    }
    const own = new Map();
    let next = Infinity;
    for (const t of state.threads) {
      if (t.readOnly) continue;
      // Snoozed takes precedence over settled, as in resolveSidebarThreadSection (Sidebar.logic.ts:206).
      if (snoozed(t, now, children)) {
        own.set(key(t), "snoozed");
        next = Math.min(next, Date.parse(t.snoozedUntil));
      } else if (t.settled) own.set(key(t), "settled");
    }
    const parked = new Map();
    for (const t of state.threads) {
      let node = t, seen = new Set();
      while (parent(node) && byKey.has(parent(node)) && !seen.has(key(node))) {
        seen.add(key(node));
        node = byKey.get(parent(node));
      }
      const shelf = own.get(key(node));
      if (shelf) parked.set(key(t), shelf);
    }
    cache = {threads: state.threads, until: next, parked};
    // A wake moves the thread back without any shell change, so render at the wake time.
    clearTimeout(wakeTimer);
    if (next < Infinity)
      wakeTimer = setTimeout(() => {
        if (state.page === "live" && !state.busy) render();
      }, Math.min(Math.max(next - now + 50, 50), 2 ** 31 - 1));
    return parked;
  }
  function sectionOf(t) {
    return t ? parkedMap().get(key(t)) || null : null;
  }

  // T3 shows the wake as "3h", "2d" or "∞" (threadSettled.ts:413-431).
  function wakeLabel(until) {
    if (Date.parse(until) >= Date.parse(INDEFINITE)) return "∞";
    const minutes = Math.max(1, Math.floor(Date.parse(until) / 60000) - Math.floor(Date.now() / 60000));
    if (minutes < 60) return minutes + "m";
    if (minutes < 1440) return Math.ceil(minutes / 60) + "h";
    return Math.ceil(minutes / 1440) + "d";
  }
  function chip(t) {
    const s = sectionOf(t);
    if (!s || t.readOnly) return null;
    const c = line("state parked " + s, dot(), el("span", "", s === "settled" ? "Settled" : "Snoozed · " + wakeLabel(t.snoozedUntil)));
    return c;
  }
  // List rows show where a parked thread is instead of its idle status.
  function decorate(row, t) {
    const c = chip(t);
    const status = row.querySelector(".row-metadata > .state, .row-metadata .row-status > .state");
    if (c && status) status.replaceWith(c);
    return row;
  }

  // Default presets, labels and dedupe of resolveSnoozePresets (threadSettled.ts:322-385;
  // DEFAULT_SNOOZE_PRESETS, packages/contracts/src/settings.ts:131).
  const settings = [
    {kind: "after", minutes: 60},
    {kind: "after", minutes: 180},
    {kind: "at", day: "today", time: "18:00"},
    {kind: "at", day: "tomorrow", time: "09:00"},
    {kind: "at", day: "monday", time: "09:00"},
  ];
  const clock = d => d.toLocaleTimeString(undefined, {hour: "numeric", minute: "2-digit"});
  function resolve(setting, now) {
    let wake, daysAhead = 0, label;
    if (setting.kind === "after") {
      wake = new Date(now.getTime() + setting.minutes * 60000);
      const hours = setting.minutes / 60;
      label = "In " + hours + (hours === 1 ? " hour" : " hours");
    } else {
      daysAhead = setting.day === "today" ? 0 : setting.day === "tomorrow" ? 1 : (1 - now.getDay() + 7) % 7 || 7;
      wake = new Date(now);
      wake.setDate(wake.getDate() + daysAhead);
      wake.setHours(Number(setting.time.slice(0, 2)), Number(setting.time.slice(3)), 0, 0);
      if (wake <= now) return null;
      const hour = wake.getHours();
      label = daysAhead === 0 ? (hour < 12 ? "This morning" : hour < 17 ? "This afternoon" : "This evening")
        : daysAhead === 1 ? "Tomorrow" : "Next week";
    }
    const namesDay = setting.kind === "at" && !(daysAhead > 1 && setting.day === "monday");
    const when = namesDay || wake.toDateString() === now.toDateString()
      ? clock(wake) : wake.toLocaleDateString(undefined, {weekday: "short"}) + " " + clock(wake);
    return {id: setting.kind === "after" ? "after:" + setting.minutes : "at:" + setting.day + ":" + setting.time,
      setting, label, when, until: wake.toISOString()};
  }
  function presets(now = new Date()) {
    const seen = new Set();
    return settings.map(s => resolve(s, now)).filter(Boolean)
      .sort((a, b) => Math.floor(Date.parse(a.until) / 60000) - Math.floor(Date.parse(b.until) / 60000))
      .filter(p => {
        const minute = Math.floor(Date.parse(p.until) / 60000);
        if (seen.has(minute)) return false;
        seen.add(minute);
        return true;
      })
      .concat({id: "indefinite", label: "Indefinitely", when: "", until: INDEFINITE});
  }
  // A duration starts when it is picked; a set time keeps the wake that was shown (pickSnoozePreset).
  function picked(preset) {
    return preset.setting?.kind === "after" ? resolve(preset.setting, new Date()) : preset;
  }

  function available(t) {
    return Boolean(t && !t.readOnly && online(t));
  }
  function control(t) {
    if (!available(t)) return null;
    const s = sectionOf(t);
    const busy = pending.has(key(t));
    const text = busy ? "Updating…" : s === "settled" ? "Settled" : s === "snoozed" ? "Snoozed · " + wakeLabel(t.snoozedUntil) : "Settle";
    const b = btn(text, () => open(t), "triage-chip" + (s ? " " + s : ""), s === "snoozed" ? "snooze" : "settle", busy);
    b.id = "triage-chip";
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-label", s === "settled" ? "Settled. Un-settle thread"
      : s === "snoozed" ? "Snoozed until " + new Date(t.snoozedUntil).toLocaleString() + ". Wake or settle thread"
        : "Settle or snooze thread");
    return b;
  }

  function open(t) {
    if (!available(t) || pending.has(key(t))) return;
    document.getElementById("triage-sheet")?.remove();
    const opened = performance.now();
    const s = sectionOf(t);
    const wrap = el("div", "dialog-wrap");
    wrap.id = "triage-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    const heading = s === "settled" ? "Settled thread" : s === "snoozed" ? "Snoozed thread" : "Settle or snooze";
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
    const title = "“" + (t.title || "Untitled thread") + "”";
    // A snooze set by usage-limit recovery wakes through recovery, as T3's thread screens do
    // (apps/web/src/components/chat/useThreadLifecycle.tsx:286-308), so a later Resume at reset
    // doesn't snooze the thread again.
    const owned = s === "snoozed" && PanelLimitRecovery.ownsSnooze(t);
    const note = owned
      ? title + " wakes when its usage limit resets, " + new Date(t.snoozedUntil).toLocaleString(undefined, {weekday: "short", hour: "numeric", minute: "2-digit"}) +
        ". A request or failure wakes it sooner."
      : s === "settled"
      ? title + " is under Settled in All threads. A new message un-settles it."
      : s === "snoozed"
        ? title + (Date.parse(t.snoozedUntil) >= Date.parse(INDEFINITE) ? " stays snoozed until you wake it."
          : " wakes " + new Date(t.snoozedUntil).toLocaleString(undefined, {weekday: "short", hour: "numeric", minute: "2-digit"}) + ".") +
          " A request or failure wakes it sooner."
        : title + " leaves Working and moves to Settled or Snoozed at the end of All threads. A new message brings it back.";
    const cancel = btn("Cancel", guarded(), "pill");
    const settle = btn("Settle thread", guarded(() => dispatch(t, "settle", {expectedLatestRunId: t.latestRunId || undefined})), "pill primary", "settle");
    const body = [el("h2", "", heading), el("p", "triage-note", note)];
    let foot;
    if (s === "settled") {
      foot = line("modal-foot", cancel, btn("Un-settle thread", guarded(() => dispatch(t, "unsettle")), "pill primary", "settle"));
    } else if (s === "snoozed") {
      foot = line("modal-foot", cancel, settle, btn("Wake thread", guarded(() => owned
        ? PanelLimitRecovery.wake(t).then(error => notification(error || "Thread woken.", 5000, key(t)))
        : dispatch(t, "unsnooze")), "pill primary", "snooze"));
    } else {
      const blocked = t.snoozeBlocked ||
        (state.threads.some(c => c.readOnly && c.environmentId === t.environmentId && c.parentThreadId === t.id && c.state === "needs_input")
          ? "A subagent needs input. Answer it before snoozing." : null);
      const grid = line("snooze-presets");
      for (const preset of presets()) {
        const b = btn(preset.label, guarded(() => {
          const choice = picked(preset);
          dispatch(t, "snooze", {snoozedUntil: choice.until}, choice);
        }), "pill snooze-preset", null, Boolean(blocked));
        if (preset.when) b.append(el("small", "", preset.when));
        b.dataset.preset = preset.id;
        grid.append(b);
      }
      body.push(line("snooze-head", label("Snooze"), ...(blocked ? [el("span", "triage-blocked", blocked)] : [])), grid);
      foot = line("modal-foot", cancel, settle);
    }
    wrap.onclick = event => {
      if (event.target === wrap) guarded()();
    };
    wrap.append(section("dialog triage-dialog", ...body, foot));
    document.body.append(wrap);
    document.addEventListener("keydown", escape, true);
    cancel.focus({preventScroll: true});
  }

  async function dispatch(t, action, extra = {}, preset = null) {
    const k = key(t);
    if (pending.has(k)) return;
    pending.set(k, action);
    if (state.page === "live") render();
    let message;
    try {
      const reply = await rpc("triage." + action, {...target(t), ...extra});
      message = {
        settled: "Thread settled. Find it under Settled in All threads.",
        unsettled: "Thread un-settled.",
        snoozed: preset && preset.id !== "indefinite"
          ? "Snoozed · " + preset.label + (preset.when ? " (" + preset.when + ")" : "") + ". Find it under Snoozed in All threads."
          : "Snoozed until you wake it. Find it under Snoozed in All threads.",
        woken: "Thread woken.",
        rejected: reply?.error,
      }[reply?.status] || "Change unconfirmed. Check the thread before trying again.";
    } catch (e) {
      message = err(e);
    } finally {
      pending.delete(k);
    }
    notification(message, 5000, k);
    // The selection stays on this thread wherever it moved.
    if (state.page === "live") render();
    scheduleRefresh();
  }

  return {section: sectionOf, chip, decorate, control, open, presets, wakeLabel};
})();
