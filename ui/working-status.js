// What a working thread is doing, and for how long: the phrase comes from the backend
// (backend/working-status.mjs), the elapsed time ticks here. Like T3, the title card counts the
// way its thread view's "Working for" timer does (apps/web TimelineWorkGroupRows.logic.ts:7
// formatWorkingTimerNow: "45s", "1m 12s", "1h 2m 5s") and thread rows the way its thread list does
// (client-runtime state/models.ts:439 formatWorkingDurationLabel: "45s", "3m", "1h 5m"). One timer
// rewrites only the text that changed, once a second, while a status is on screen and the panel is
// visible; it stops by itself when the run ends or the view changes.
const PanelWorkingStatus = (() => {
  const plural = (n, unit) => n + unit;
  // formatDuration (shared orchestrationTimingCopy.ts:5) at whole seconds.
  function fine(ms) {
    const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
    if (seconds < 60) return plural(seconds, "s");
    const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60), rest = seconds % 60;
    if (!hours) return minutes + "m " + rest + "s";
    if (minutes) return hours + "h " + minutes + "m " + rest + "s";
    return rest ? hours + "h " + rest + "s" : hours + "h";
  }
  function coarse(ms) {
    const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
    if (seconds < 60) return plural(seconds, "s");
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return plural(minutes, "m");
    return Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
  }
  // The open thread's own view knows more than its list row (the running tool, subagents it waits
  // on), so its title card and row use that; a view of an older run defers to the row.
  function status(t) {
    if (!t || !online(t) || !["running", "waiting"].includes(t.state)) return null;
    const row = t.working?.label ? t.working : null;
    const own = key(t) === state.selected ? state.histories.get(key(t))?.working : null;
    if (own?.label && !(own.runId && row?.runId && own.runId !== row.runId))
      return own.since || !row?.since ? own : { ...own, since: row.since };
    return row;
  }
  function elapsed(node, s, now) {
    const start = Date.parse(s.since ?? "");
    if (!Number.isFinite(start)) return "";
    return (node.dataset.format === "fine" ? fine : coarse)(now - start);
  }
  // Writes text only where it changed, so a steady tick touches one text node per status.
  function paint(node, s, now = Date.now()) {
    const [phrase, time] = node.children;
    if (phrase.textContent !== s.label) {
      phrase.textContent = s.label;
      node.title = s.label;
    }
    const value = elapsed(node, s, now);
    if (time.firstChild && value) {
      if (time.firstChild.data !== value) time.firstChild.data = value;
    } else if (time.textContent !== value) time.textContent = value;
  }
  let timer = 0;
  const awake = () => (typeof dashboardAwake === "function" ? dashboardAwake() : !document.hidden);
  function stop() {
    clearTimeout(timer);
    timer = 0;
  }
  function start() {
    if (timer || !awake()) return;
    timer = setTimeout(tick, 1000 - (Date.now() % 1000) || 1000);
  }
  function tick() {
    timer = 0;
    if (!awake()) return;
    const now = Date.now();
    const threads = new Map(state.threads.map(t => [key(t), t]));
    let ticking = false;
    for (const node of document.querySelectorAll(".working-status")) {
      const s = status(threads.get(node.dataset.threadKey));
      // A thread that stopped working leaves with the next render.
      if (!s) continue;
      // The open thread's phrase can change without a re-render (a reasoning step, say).
      paint(node, s, now);
      ticking = true;
    }
    if (ticking) start();
  }
  // The chip's text for a working thread, or null to keep the plain state label.
  function text(t, where = "row") {
    const s = status(t);
    if (!s) return null;
    const node = el("span", "working-status");
    node.dataset.threadKey = key(t);
    node.dataset.format = where === "title" ? "fine" : "coarse";
    node.append(el("span", "working-phrase"), el("span", "working-elapsed"));
    paint(node, s);
    start();
    return node;
  }
  function sync() {
    if (awake()) tick();
    else stop();
  }
  document.addEventListener("visibilitychange", sync);
  // The host hides the panel without hiding the page. panel.js records that in a listener added
  // after this one, so look on the next turn.
  window.addEventListener("panel-native", (event) => {
    if (["hidden", "visible", "ready"].includes(event.detail?.type)) setTimeout(sync, 0);
  });
  return { text, status, fine, coarse, ticking: () => Boolean(timer) };
})();
