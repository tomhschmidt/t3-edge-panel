"use strict";
const app = document.querySelector("#app");
const noticeNode = document.querySelector("#notice");
const state = {
  envs: [],
  threads: [],
  selected: "",
  histories: new Map(),
  fetching: new Map(),
  page: "live",
  tab: ["all","working","attention","drafts"].includes(savedNavigation.tab) ? savedNavigation.tab : "working",
  tabExplicit: Boolean(savedNavigation.tab),
  filterOpen: savedNavigation.filterOpen === true,
  filter: typeof savedNavigation.filter === "string" ? savedNavigation.filter : "",
  host: typeof savedNavigation.host === "string" ? savedNavigation.host : "",
  project: validPair(savedNavigation.project) ? savedNavigation.project : "",
  projectName: typeof savedNavigation.projectName === "string" ? savedNavigation.projectName : "",
  loading: true,
  error: "",
  busy: false,
  voice: null,
  voiceError: null,
  keyboard: null,
  devices: [],
  selectedMic: "",
  draftData: new Map(),
  undo: [],
  caret: null,
  showMics: false,
  started: false,
  setupUrl: "",
  setupToken: "",
  pairing: false,
  unpairing: "",
  listPositions: new Map(),
  expandedFamilies: new Set(),
  // Expanded Snoozed and Settled shelves under All threads.
  shelves: new Set((Array.isArray(savedNavigation.shelves) ? savedNavigation.shelves : []).filter(s => s === "snoozed" || s === "settled")),
  queuedEdit: null,
  // Thread key -> {at, seen}: a sent reply the agent has not answered yet.
  awaitingReply: new Map(),
};
const svgNS = "http://www.w3.org/2000/svg";
const paths = {
  newThread: "M12 4v16M4 12h16",
  projects: "M2 6h8l2 2h10v12H2z",
  attention: "M12 3 2 21h20zM12 9v5m0 2v1",
  latest: "M12 4v15m-6-6 6 6 6-6",
  agents: "M4 4v11q0 3 3 3h4M4 8h6m4-3h6v6h-6zM14 15h6v6h-6z",
  chevronLeft: "m15 6-6 6 6 6",
  chevronRight: "m9 6 6 6-6 6",
  chevronDown: "m6 9 6 6 6-6",
  mic: "M8 12V6a4 4 0 1 1 8 0v6a4 4 0 0 1-8 0Zm-3-2v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8",
  keyboard:
    "M1 5h22v15H1z M4 9h1m3 0h1m3 0h1m3 0h1m3 0h.1M4 12h1m3 0h1m3 0h1m3 0h1m3 0h.1M7 16h10",
  workspace: "M2 3h20v18H2zm6 0v18m3-13h8",
  back: "M11 5l-8 7 8 7m-8-7h18",
  send: "M2 3l20 9-20 9 4-9zM7 12h13",
  stop: "M5 5h14v14H5z",
  no: "M5 5l14 14m0-14L5 19",
  ok: "m2 12 7 7L22 4",
  undo: "m8 3-6 6 6 5M3 9h11c10 0 9 11 1 12",
  retry: "M20 4v6h-6M20 10a8 8 0 1 0 .2 4",
  draft: "M5 2h14v20H5zm3 6h8m-8 4h8m-8 4h5",
  search: "M15 15l6 6M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Z",
  detail: "M3 5h18M3 12h18M3 19h13",
  settle: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M8 12l3 3 5-6",
  snooze: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 7v5l3 2",
  more: "M5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
  pin: "M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4a1 1 0 0 1 1 1Z",
  rename: "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z",
  regenerate: "M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16M16 16h5v5",
  unread: "M4 6h16v12H4zM4 7l8 6 8-6",
  fork: "M6 3v12M18 9a3 3 0 1 0 0-6a3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6a3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9",
  archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
  branch: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-12a9 9 0 0 1-9 9",
  pr: "M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7-3h3a2 2 0 0 1 2 2v7M6 9v12",
  issue: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 7.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3Z",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  external: "M14 4h6v6M10 14 20 4M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6",
  image: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm5 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm13 6-5-5-4 4-2-2-5 5",
  commands: "M15 4 9 20M7 8l-4 4 4 4M17 8l4 4-4 4",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Zm0 4v5l3.5 2",
  warn: "M12 3 2 21h20zM12 9v5m0 3.2h.01",
  edit: "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z",
};
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = String(text);
  return n;
}
function icon(key) {
  const s = document.createElementNS(svgNS, "svg");
  s.dataset.icon = key;
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "1.7");
  s.setAttribute("stroke-linejoin", "round");
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(svgNS, "path");
  p.setAttribute("d", paths[key] || paths.detail);
  s.append(p);
  return s;
}
function btn(text, fn, cls = "pill", glyph, disabled = false) {
  const b = el("button", cls);
  b.type = "button";
  b.disabled = disabled;
  if (glyph) b.append(icon(glyph));
  b.append(el("span", "", text));
  b.onclick = fn;
  return b;
}
function act(text, glyph, fn, cls = "", disabled = false) {
  return btn(text, fn, "action " + cls, glyph, disabled);
}
function section(cls, ...kids) {
  const n = el("section", cls);
  n.append(...kids);
  return n;
}
function line(cls, ...kids) {
  const n = el("div", cls);
  n.append(...kids);
  return n;
}
function label(s) {
  return el("div", "label", s);
}
function syncScrollFade(node) {
  if (!node) return;
  const update = () => {
    const remaining = node.scrollHeight - node.clientHeight - node.scrollTop;
    node.classList.toggle("scroll-fade-bottom", remaining > 4);
  };
  node.addEventListener("scroll", update, { passive: true });
  update();
  requestAnimationFrame(update);
}
function empty(s, action) {
  return line("empty", el("span", "", s), ...(action ? [action] : []));
}
function notification(s, timeout = 4000, thread = "") {
  noticeNode.dataset.thread = thread;
  clearTimeout(notification.timer);
  noticeNode.textContent = s;
  noticeNode.hidden = false;
  notification.timer = setTimeout(() => (noticeNode.hidden = true), timeout);
}
function native(op, args = {}) {
  const handler = window.webkit?.messageHandlers?.panel;
  if (!handler) {
    notification("The native panel is unavailable.");
    return false;
  }
  handler.postMessage({ op, ...args });
  return true;
}
function rpc(op, args = {}) {
  if (typeof window.panelRPC !== "function")
    return Promise.reject(new Error("T3 connection is starting."));
  return window.panelRPC(op, args);
}
function key(t) {
  return JSON.stringify([t.environmentId, t.id]);
}
function current() {
  return state.threads.find((t) => key(t) === state.selected);
}
function env(t) {
  return t && state.envs.find((e) => e.id === t.environmentId);
}
function online(t) {
  return (
    !!t && env(t)?.online === true && t.state !== "offline" && !state.error
  );
}
function target(t) {
  return { environmentId: t.environmentId, threadId: t.id };
}
function address(t) {
  return [env(t)?.name || t.environmentId, t.project]
    .filter(Boolean)
    .join("  /  ");
}
function stateLabel(s) {
  return (
    {
      running: "Running",
      waiting: "Waiting",
      needs_input: "Needs input",
      offline: "Offline",
      idle: "Idle",
      finished: "Finished",
      stopped: "Stopped",
    }[s] || "Unknown"
  );
}
function isWorking(t) {
  return ["running", "waiting", "needs_input"].includes(t.state);
}
function isBusy(t) {
  if (!t) return false;
  const detail = state.histories.get(key(t));
  return Boolean(detail ? detail.activeRunId : t.activeRunId);
}
function dot() {
  return el("i", "dot");
}
// Liveness animations share one 2.4 s clock (every period divides it). The list and header are
// rebuilt on each render, so a new node starts mid-cycle instead of restarting visibly.
const livePeriod = 2400;
function liveSync(node) {
  node.style.setProperty("--live-sync", -(performance.now() % livePeriod).toFixed(0) + "ms");
  return node;
}
function statusChip(t, where) {
  const s = online(t) ? t.state : "offline";
  const chip = line(
    "state " +
      (s === "waiting" ? "waiting live" : s === "needs_input" || s === "offline"
        ? "needs"
        : s === "running"
          ? "working live"
          : isWorking(t)
            ? "working"
            : ""),
    dot(),
    PanelWorkingStatus.text(t, where) || el("span", "", stateLabel(s)),
  );
  return chip.classList.contains("live") ? liveSync(chip) : chip;
}
// T3's pending background work (commands, monitors, background subagents), display only.
function backgroundBadge(t, full = false) {
  const work = t?.background;
  if (!work?.count || !online(t)) return null;
  const badge = line("background-work" + (work.waiting ? " holds" : ""), el("i", "background-spinner"),
    el("span", "", full ? work.title : work.count + " in background"));
  badge.title = work.title;
  if (!full) badge.setAttribute("aria-label", work.title);
  return liveSync(badge);
}
// What the agent is doing past the newest transcript item: null, "working" or "waiting".
function agentActivity(t, detail) {
  if (!t || !online(t)) return null;
  if (t.state === "needs_input" || detail?.approvals?.length || detail?.questions?.length) return null;
  const messages = detail?.messages || [];
  const last = messages.at(-1);
  // Streaming text carries its own caret.
  // A thought shows Thinking on its own row, so the indicator stays below it, as for a tool.
  if (last?.streaming && last.role !== "user" && last.role !== "tool" && last.role !== "reasoning") return null;
  if (isBusy(t) || t.state === "running") return t.state === "waiting" ? "waiting" : "working";
  const sent = state.awaitingReply.get(key(t));
  if (!sent) return null;
  const answered = messages.filter(m => m.role !== "user").length;
  if (answered > sent.seen || Date.now() - sent.at > 90000) {
    state.awaitingReply.delete(key(t));
    return null;
  }
  return "working";
}
function err(e) {
  return String(e?.message || e || "Request failed.");
}
function loadDraft(k) {
  if (!state.draftData.has(k)) {
    let d = { text: "", clientId: null, uncertain: false };
    try {
      const obj = JSON.parse(
        localStorage.getItem("t3-edge.draft." + k) || "null",
      );
      if (obj && typeof obj.text === "string") d = { ...d, ...obj };
    } catch {}
    state.draftData.set(k, d);
  }
  return state.draftData.get(k);
}
function persist(k) {
  try {
    const d = loadDraft(k);
    const thread = state.threads.find(t => key(t) === k);
    if (thread && (d.text || d.uncertain)) {
      d.meta = {title:thread.title, project:thread.project, host:env(thread)?.name || thread.environmentId};
    }
    if (d.text || d.uncertain)
      localStorage.setItem("t3-edge.draft." + k, JSON.stringify(d));
    else localStorage.removeItem("t3-edge.draft." + k);
  } catch {
    notification("This draft can only be kept until the panel closes.");
  }
}
function draft() {
  return QueuedReplies.draftFor(state.selected);
}
function editDraft(text, remember = true) {
  const d = draft();
  if (d.uncertain || state.busy || d.text === text) return;
  if (remember) {
    state.undo.push(d.text);
    if (state.undo.length > 30) state.undo.shift();
  }
  d.text = text;
  d.clientId = null;
  d.messageId = null;
  if (!QueuedReplies.editing()) persist(state.selected);
}
function undoEdit() {
  if (draft().uncertain || state.busy || !state.undo.length) return;
  editDraft(state.undo.pop(), false);
  state.caret = null;
  render();
}
function buttonRow(...buttons) {
  return line("action-pair", ...buttons);
}
function go(page) {
  state.page = page;
  state.keyboard = null;
  state.showMics = false;
  render();
}
function openSetup() {
  go("setup");
}
function modal(title, body, choices) {
  const wrap = el("div", "dialog-wrap");
  wrap.role = "dialog";
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", title);
  const foot = line("modal-foot");
  for (const [name, fn, primary] of choices)
    foot.append(
      btn(
        name,
        () => {
          wrap.remove();
          fn?.();
        },
        "pill " + (primary ? "primary" : ""),
      ),
    );
  wrap.append(section("dialog", el("h2", "", title), el("p", "", body), foot));
  document.body.append(wrap);
}
function backToVardek() {
  if (state.voice) {
    return modal(
      "Finish recording first?",
      "The recording is attached to this thread.",
      [
        ["Keep recording"],
        [
          "Discard & return",
          () => {
            cancelVoice();
            native("vardek.open");
          },
        ],
        ["Stop & review", stopVoice, true],
      ],
    );
  }
  native("vardek.open");
}
function setTarget(t) {
  const next = t ? key(t) : "";
  if (next === state.selected) return;
  if (noticeNode.dataset.thread) {
    noticeNode.hidden = true;
    delete noticeNode.dataset.thread;
  }
  state.selected = next;
  if (t) lastTitle = t.title || "Untitled thread";
  const ancestors = new Set();
  let ancestor = t;
  while (ancestor?.readOnly && ancestor.parentThreadId) {
    const id = JSON.stringify([ancestor.environmentId, ancestor.parentThreadId]);
    if (ancestors.has(id)) break;
    ancestors.add(id);
    state.expandedFamilies.add(id);
    if (ancestor.state === "finished") state.expandedFamilies.add(previousKey(id));
    ancestor = state.threads.find(node => key(node) === id);
  }
  state.undo = [];
  state.caret = null;
  QueuedReplies.stopEditing();
  PanelSearch.onThreadChanged(next);
}
function selectThread(t) {
  selectionMessage = "";
  pendingThread = "";
  state.restoreMessage = "";
  rememberedThread = key(t);
  PanelUnread.open(t);
  setTarget(t);
  persistNavigation();
  state.page = "live";
  render();
  refreshDetail(t);
}
let selectionGeneration = 0;
function completeNewThread(environmentId, threadId, row) {
  const matches = t => t?.environmentId === environmentId && t?.id === threadId;
  const confirmed = state.threads.find(matches) || (matches(row) ? row : null);
  if (!confirmed) throw new Error("Waiting for the new thread to appear.");
  selectionGeneration++;
  if (!state.threads.some(matches)) state.threads.unshift(confirmed);
  Object.assign(state, {tab:"all",tabExplicit:true,filter:"",host:"",filterOpen:false,revealSelection:true});
  if (state.project !== projectKey(confirmed)) state.project = state.projectName = "";
  selectThread(confirmed);
  scheduleRefresh();
}
let dashboardVisible = true;
function dashboardAwake() { return dashboardVisible && !document.hidden; }
let wakeGeneration = 0;
let lastAwake = dashboardAwake();
function syncDashboardVisibility() {
  const awake = dashboardAwake();
  if (awake !== lastAwake) {
    wakeGeneration++;
    lastAwake = awake;
  }
  if (!awake) {
    PanelCommandOutput.stopAll();
    clearTimeout(refreshTimer);
    refreshTimer = 0;
    pendingSnapshot = false;
    window.resetPanelPointer?.();
    PanelUnread.sync();
    return;
  }
  if (pendingDragRender || pendingReviewRefresh) window.dispatchEvent(new Event("panel-drag-ended"));
  PanelCommandOutput.sync(state.page === "live" ? current() : null, true);
  scheduleRefresh();
}
let snapshotGeneration = null;
let pendingSnapshot = false;
async function refresh() {
  if (!dashboardAwake()) return;
  const wake = wakeGeneration;
  if (snapshotGeneration === wake) {
    pendingSnapshot = true;
    return;
  }
  snapshotGeneration = wake;
  const generation = selectionGeneration;
  try {
    const snapshot = await rpc("snapshot", {includeUsageLimits: true});
    if (wake !== wakeGeneration || !dashboardAwake()) return;
    if (generation !== selectionGeneration) { pendingSnapshot = true; return; }
    const previous = JSON.stringify([
      state.envs,
      state.threads,
      state.error,
      state.loading,
    ]);
    usageLimits.update(snapshot.usageLimits);
    state.envs = snapshot.environments || [];
    state.threads = snapshot.threads || [];
    state.error = snapshot.error || "";
    state.loading = false;
    const firstWorking = state.threads.find(isWorking);
    if (!state.tabExplicit && !firstWorking && state.threads.length)
      state.tab = "all";
    if (state.page === "live" && !state.busy) {
      restoreTarget();
    }
    const next = JSON.stringify([
      state.envs,
      state.threads,
      state.error,
      false,
    ]);
    if (previous !== next && state.page === "live") render();
    if (previous !== next && state.page === "review") refreshReview();
    if (state.page === "create" && previous !== next) NewThread.sync();
    if (
      state.page === "setup" &&
      !state.keyboard &&
      document.activeElement?.tagName !== "INPUT"
    )
      render();
    const t = current();
    if (t && ["live", "review", "question", "plan", "changes", "files"].includes(state.page) && !state.busy)
      refreshDetail(t);
  } catch (e) {
    if (wake !== wakeGeneration || !dashboardAwake()) return;
    usageLimits.update({});
    const previous = state.error;
    state.error = err(e);
    state.loading = false;
    if (previous !== state.error && state.page === "live") render();
    if (previous !== state.error && state.page === "create") NewThread.sync();
  } finally {
    if (snapshotGeneration === wake) {
      snapshotGeneration = null;
      if (pendingSnapshot) {
        pendingSnapshot = false;
        scheduleRefresh();
      }
    }
  }
}
let refreshTimer;
function scheduleRefresh() {
  if (!dashboardAwake() || refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = 0;
    refresh();
  }, 300);
}
let pendingReviewRefresh = false;
function refreshReview() {
  if (window.panelDragActive?.()) { pendingReviewRefresh = true; return; }
  pendingReviewRefresh = false;
  const field = document.getElementById("draft");
  if (!field || state.page !== "review") return;
  const editing = document.activeElement === field;
  const position = [field.scrollLeft, field.scrollTop];
  const selection = [field.selectionStart, field.selectionEnd, field.selectionDirection];
  if (editing) rememberCaret(field);
  render();
  const replacement = document.getElementById("draft");
  if (editing) replacement.focus({preventScroll:true});
  replacement.setSelectionRange(...selection);
  replacement.scrollTo(...position);
}
async function refreshDetail(t = current()) {
  const wake = wakeGeneration;
  if (!dashboardAwake() || !t || !online(t)) return;
  const k = key(t);
  if (state.fetching.get(k) === wake) return;
  state.fetching.set(k,wake);
  try {
    const d = await rpc("thread", target(t));
    if (wake !== wakeGeneration || !dashboardAwake()) return;
    d.messages = d.messages || [];
    d.approvals = d.approvals || [];
    d.questions = d.questions || [];
    const old = state.histories.get(k);
    state.histories.set(k, d);
    const saved = loadDraft(k);
    const wasUncertain = saved.uncertain;
    if (
      saved.uncertain &&
      d.messages.some(
        (m) =>
          m.role === "user" &&
          (m.id === saved.messageId || m.clientId === saved.clientId),
      )
    ) {
      saved.text = "";
      saved.clientId = null;
      saved.uncertain = false;
      persist(k);
    }
    if (
      k === state.selected &&
      state.page === "live" &&
      JSON.stringify([d.messages, d.approvals, d.questions, d.queued, d.plan, d.proposedPlan, d.error, d.activeRunId, d.contextUsage, d.goal, d.promptSuggestion]) !==
        JSON.stringify([old?.messages, old?.approvals, old?.questions, old?.queued, old?.plan, old?.proposedPlan, old?.error, old?.activeRunId, old?.contextUsage, old?.goal, old?.promptSuggestion])
    )
      render();
    if (k === state.selected && state.page === "live") PanelSearch.consumePendingJump(k);
    if (k === state.selected && state.page === "question") Questions.sync();
    if (k === state.selected && state.page === "plan") ProposedPlan.sync();
    if (
      k === state.selected &&
      state.page === "review" &&
      (old?.activeRunId !== d.activeRunId ||
        old?.canSteer !== d.canSteer ||
        wasUncertain !== saved.uncertain)
    )
      refreshReview();
    if (k === state.selected) QueuedReplies.sync(t);
    if (k === state.selected) PanelChanges.sync(t);
    if (k === state.selected && typeof PanelCheckpoints !== "undefined") PanelCheckpoints.sync(t);
  } catch (e) {
    if (wake !== wakeGeneration || !dashboardAwake()) return;
    const old = state.histories.get(k) || { messages: [], approvals: [] };
    const msg = err(e);
    if (old.error !== msg) {
      state.histories.set(k, { ...old, error: msg });
      if (k === state.selected && state.page === "live") render();
    }
  } finally {
    if (state.fetching.get(k) === wake) state.fetching.delete(k);
  }
}
function listRail() {
  PanelSearch.syncThreadSearch();
  const scoped = scopedThreads();
  const count = state.envs.filter((e) => e.online).length;
  const hb = btn(
    state.envs.length ? count + "/" + state.envs.length + " online" : "Connect",
    "",
    "host-status " + (count === state.envs.length && count ? "" : "off"),
  );
  hb.prepend(dot());
  hb.onclick = openSetup;
  hb.title = "Manage T3 environments";
  hb.setAttribute("aria-label", "Environments: " + hb.textContent);
  const start = btn(NewThread.railLabel(), () => NewThread.open(), "rail-new", "newThread");
  const rail = section("cell rail", line("rail-head", label("T3 threads"), start, hb));
  const filters = line(
    "filters",
    btn(
      "Working  " + scoped.filter(t => online(t) && isWorking(t) && !parked(t)).length,
      () => updateView({tab:"working"}),
      "tab " + (state.tab === "working" ? "primary" : ""),
    ),
    btn(
      "All threads",
      () => updateView({tab:"all"}),
      "tab " + (state.tab === "all" ? "primary" : ""),
    ),
  );
  const recovered = panelDraftRecovery.list(state.threads, state.draftData);
  const scopedRecovery = recovered.filter(d =>
    (!state.project || (d.environmentId === JSON.parse(state.project)[0] && d.project === state.projectName)) &&
    (!state.host || d.environmentId === state.host) &&
    [d.title, d.project, d.host].some(v => String(v || "").toLowerCase().includes(state.filter.trim().toLowerCase()))
  );
  const drafts = scoped.filter(hasDraft).length + scopedRecovery.length;
  if (drafts || state.tab === "drafts") {
    const draftTab = btn("Drafts " + drafts, () => updateView({tab:"drafts"}), "tab" + (state.tab === "drafts" ? " primary" : ""));
    filters.append(draftTab);
  }
  const search = btn(
    "",
    () => {
      state.filterOpen = !state.filterOpen;
      if (!state.filterOpen) {
        state.filter = "";
        state.host = "";
      }
      updateView({});
    },
    "icon-only " + (state.filterOpen ? "primary" : ""),
    "search",
  );
  search.setAttribute("aria-label", "Filter threads");
  filters.append(search);
  rail.append(filters);
  const hostId = scopedHost();
  const hostName = state.envs.find(e => e.id === hostId)?.name || hostId;
  const projectLabel = state.project ? (state.projectName || "Project") + " · " + hostName : "Projects";
  const picker = btn(projectLabel, openProjects, "project-picker" + (state.project ? " primary" : ""), "projects");
  picker.setAttribute("aria-label", "Choose project: " + projectLabel);
  const partial = state.envs.some(e => !e.online);
  const localCount = scoped.filter(t => needsInput(t) && !parked(t)).length;
  const totalCount = state.threads.filter(t => needsInput(t) && !parked(t)).length;
  const restricted = Boolean(state.project || state.host || state.filter.trim());
  const countLabel = restricted
    ? localCount + " · " + totalCount + (partial ? " online" : " total")
    : localCount + (partial ? " · online only" : "");
  const attention = btn("Needs input " + countLabel, () => updateView({tab:state.tab === "attention" ? "working" : "attention"}), "attention", "attention");
  attention.classList.toggle("queue-empty", totalCount === 0);
  attention.setAttribute("aria-pressed", String(state.tab === "attention"));
  const scopes = line("scope-bar",attention,picker);
  if (state.project) {
    const scopeName = line("selected-scope", el("strong","",state.projectName || "Project"), el("small","",hostName));
    picker.querySelector("span").replaceWith(scopeName);
    picker.title = projectLabel;
    const count = line("queue-count", el("strong","","Needs input " + localCount), el("small","",totalCount + (partial ? " online" : " total")));
    attention.querySelector("span").replaceWith(count);
    const clear = btn("", () => updateView({project:"", projectName:""}), "clear-project", "no");
    clear.setAttribute("aria-label", "Clear project filter");
    scopes.append(clear);
  }
  rail.append(scopes);
  if (state.filterOpen) {
    const find = btn(
      state.filter || "Search…",
      () =>
        openKeyboard("Search threads", state.filter, (v) => {
          state.page = "live";
          updateView({filter:v});
        }),
      "pill",
    );
    const hosts = el("select");
    hosts.setAttribute("aria-label", "Filter environment");
    for (const [id, name] of [
      ["", "All hosts"],
      ...state.envs.map((e) => [e.id, e.name || e.id]),
    ]) {
      const o = el("option", "", name);
      o.value = id;
      hosts.append(o);
    }
    hosts.value = state.host;
    hosts.onchange = () => {
      updateView({host:hosts.value,project:"",projectName:""});
    };
    rail.append(line("filter-form", find, hosts));
  }
  const list = line("list scroll");
  list.id = "threads";
  list.dataset.view = JSON.stringify([state.tab, state.filter, state.host, state.project]);
  const visible = visibleThreads();
  const grouped = shelved();
  const flip = id => () => {
    if (!state.expandedFamilies.delete(id)) state.expandedFamilies.add(id);
    render();
  };
  const appendRows = rows => { for (const row of rows) {
    if (row.previousOf) {
      // Finished subagents stay one tap away, collapsed like T3's "Previous agents".
      const previous = btn(row.count + " finished", flip(row.key), "previous-agents", row.expanded ? "chevronDown" : "chevronRight");
      previous.setAttribute("aria-expanded", String(row.expanded));
      previous.setAttribute("aria-label", (row.expanded ? "Hide " : "Show ") + row.count + " finished subagents for " + row.previousOf.title);
      previous.title = previous.getAttribute("aria-label");
      const item = line("thread-item previous-item", previous);
      item.style.setProperty("--depth", Math.min(row.depth, 2));
      list.append(item);
      continue;
    }
    const item = line("thread-item", PanelSearch.decorateRow(PanelTriage.decorate(threadButton(row.thread, row.depth), row.thread), row.thread));
    if (row.depth) item.style.setProperty("--depth", Math.min(row.depth, 2));
    if (row.children || row.previous) {
      // The count covers active subagents; a family with only finished ones shows the bare glyph.
      const toggle = btn(row.children ? String(row.children) : "", flip(key(row.thread)),
        "agent-toggle" + (row.children ? "" : " finished-only"), "agents");
      toggle.setAttribute("aria-expanded", String(row.expanded));
      if (row.working) liveSync(toggle).classList.add("agents-live");
      toggle.setAttribute("aria-label", (row.expanded ? "Hide " : "Show ") + (row.children
        ? row.children + " subagents for " + row.thread.title + (row.working ? " (" + row.working + " working)" : "")
        : "subagents for " + row.thread.title + " (" + row.previous + " finished)"));
      toggle.title = toggle.getAttribute("aria-label");
      item.append(toggle);
    }
    list.append(item);
  } };
  if (grouped) {
    const active = visible.filter(t => !parked(t));
    const {pinned, rest} = PanelLifecycle.partitionPinned(active, true);
    if (pinned.length) {
      list.append(PanelLifecycle.pinnedHeading());
      appendRows(threadFamilies(pinned, state.expandedFamilies, state.selected));
      if (rest.length) list.append(el("div", "pinned-divider"));
    }
    appendRows(threadFamilies(rest, state.expandedFamilies, state.selected));
  } else if (state.tab === "working" && !state.filter.trim()) {
    const {pinned, rest} = PanelLifecycle.partitionPinned(visible, false);
    if (pinned.length) {
      list.append(PanelLifecycle.pinnedHeading());
      appendRows(pinned.map(thread => ({thread, depth:0})));
      if (rest.length) list.append(el("div", "pinned-divider"));
    }
    appendRows(rest.map(thread => ({thread, depth:0})));
  } else {
    appendRows(visible.map(thread => ({thread, depth:0})));
  }
  // T3's Snoozed and Settled shelves: collapsed by default, but the open thread stays listed
  // (Sidebar.tsx:542-547). Snoozed wakes soonest first; Settled is newest first (Sidebar.tsx:746-753).
  if (grouped) for (const kind of ["snoozed", "settled"]) {
    const time = t => Date.parse(kind === "snoozed" ? t.snoozedUntil : t.settledAt || t.updatedAt) || 0;
    const shelf = visible.filter(t => PanelTriage.section(t) === kind)
      .sort((a, b) => kind === "snoozed" ? time(a) - time(b) : time(b) - time(a));
    const olderRemaining = kind === "settled" ? PanelSearch.olderSettledRemaining() : 0;
    if (!shelf.length && !olderRemaining) continue;
    const open = state.shelves.has(kind);
    const name = kind === "snoozed" ? "Snoozed" : "Settled";
    const toggle = btn(name + " · " + shelf.filter(t => !t.readOnly).length + (olderRemaining > 0 ? "+" : ""), () => {
      if (!state.shelves.delete(kind)) state.shelves.add(kind);
      persistNavigation();
      render();
    }, "shelf-toggle " + kind);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.dataset.shelf = kind;
    list.append(toggle);
    appendRows(open ? threadFamilies(shelf, state.expandedFamilies, state.selected)
      : shelf.filter(t => key(t) === state.selected).map(thread => ({thread, depth:0})));
    if (kind === "settled" && open) PanelSearch.appendOlderSettledControl(list);
  }
  const recoveredHere = state.tab === "drafts" ? scopedRecovery : [];
  for (const d of recoveredHere) {
    const b = el("button", "thread-row recovered-thread");
    b.type = "button";
    b.append(el("strong", "thread-name", d.title), el("span", "row-project", [d.project, d.host].filter(Boolean).join(" · ")), el("span", "draft-indicator", "Recover draft"));
    b.onclick = () => panelDraftRecovery.open(d);
    list.append(b);
  }
  PanelSearch.appendMessageMatches(list, visible);
  if (!visible.length && !recoveredHere.length && !PanelSearch.hasRailResultsOrLoading())
    list.append(
      empty(
        state.loading
          ? "Connecting…"
          : state.error
            ? "Threads unavailable"
            : state.tab === "working"
              ? "No working threads"
              : state.tab === "attention" ? "No threads need input" : state.tab === "drafts" ? "No unfinished replies" : "No matching threads",
        btn(
          state.error
            ? "Retry"
            : !state.envs.length
              ? "Connect environment"
              : "Show all",
          () => {
            if (state.error) refresh();
            else if (!state.envs.length) openSetup();
            else {
              updateView({tab:"all",filter:"",host:"",project:"",projectName:""});
            }
          },
        ),
      ),
    );
  if (grouped) PanelLifecycle.appendArchivedShelf(list);
  rail.append(list);
  return rail;
}
function titleCard(t) {
  const project = line("title-project", T3Identity.projectIcon(t), el("span", "", t.project || "No project"));
  const sep = el("span", "title-origin-sep", "·");
  sep.setAttribute("aria-hidden", "true");
  const actions = [
    PanelPullRequests.prChip(t),
    PanelPullRequests.issueChip(t),
    PanelChanges.entry(t),
    PanelTriage.control(t),
    PanelLifecycle.control(t),
    SubagentControls.stopControl(t),
  ].filter(Boolean);
  const origin = line(
    "thread-origin",
    project,
    ...[PanelPullRequests.branchChip(t)].filter(Boolean),
    sep,
    el("span", "title-host", env(t)?.name || t.environmentId),
    ...(actions.length ? [line("title-actions", ...actions)] : []),
  );
  const model = PanelThreadSettings.control(t);
  const goalChip = PanelContextUsage.goalChip(t);
  const goalRunning = Boolean(goalChip && (goalChip.dataset.status === "active" || goalChip.dataset.status === "running"));
  const showState = !(goalRunning && online(t) && t.state === "idle");
  const status = line("title-status", ...[goalChip, PanelContextUsage.usageChip(t), backgroundBadge(t, true), showState ? statusChip(t, "title") : null].filter(Boolean));
  return AgentPlan.decorate(section("inset title-card", origin, line("title-line", el("h1", "", t.title || "Untitled thread")), line("title-meta", model, status)), t);
}
function workspace(t = current()) {
  const intendedHost = t?.environmentId || scopedHost();
  const e = intendedHost || state.envs.find(v => v.online)?.id;
  if (intendedHost && !state.envs.some(host => host.id === intendedHost && host.online)) {
    notification("The selected environment is offline.");
    return;
  }
  if (!e) {
    openSetup();
    return;
  }
  native("workspace.open", {
    environmentId: e,
    ...(t ? { threadId: t.id } : {}),
  });
}
function openReview(t) {
  if (!t || state.busy) return;
  if (t.readOnly) {
    notification("Open the parent thread to reply.");
    return;
  }
  go("review");
}
// A successful dispatch may precede the updated projection. Keep each answered
// request inert until its removal appears on the same environment and thread.
const acknowledgedApprovals = new Map();
function pendingApprovals(t) {
  const scope = key(t);
  const requests = state.histories.get(scope)?.approvals || [];
  const answered = acknowledgedApprovals.get(scope);
  if (!answered) return requests;
  for (const id of answered) {
    if (!requests.some(r => r.id === id)) answered.delete(id);
  }
  if (!answered.size) acknowledgedApprovals.delete(scope);
  return requests.filter(r => !answered.has(r.id));
}
function currentApproval(t, request) {
  if (state.page !== "live" || state.selected !== key(t) || !online(t)) return null;
  const actual = pendingApprovals(t).find(r => r.id === request.id);
  if (!actual || JSON.stringify(actual) !== JSON.stringify(request)) return null;
  return actual;
}

const approvalDecisionOrder = {
  cancel: 0,
  decline: 1,
  accept: 2,
  acceptForSession: 3,
  acceptAlways: 4,
};
const approvalFallbackLabels = {
  cancel: "Cancel",
  decline: "Deny",
  accept: "Allow once",
  acceptForSession: "Allow for session",
  acceptAlways: "Always allow",
};
const approvalActionNotices = {
  cancel: "Cancelled",
  decline: "Denied",
  accept: "Allowed once",
  acceptForSession: "Allowed for session",
  acceptAlways: "Always allowed",
};

async function answer(t, request, choice, feedback = "") {
  if (state.busy) return;
  const latest = currentApproval(t, request);
  if (!latest || !latest.options?.some(o => o.id === choice.id)) {
    notification("This request changed. Review the current request.");
    return;
  }
  const trimmedFeedback = typeof feedback === "string" ? feedback.trim().slice(0, 2000) : "";
  state.busy = true;
  render();
  let delivered = false;
  try {
    await rpc("approval", {
      ...SubagentControls.approvalTarget(t, latest), requestId: latest.id, decision: choice.id,
      ...(latest.revision ? {expectedRevision: latest.revision} : {}),
      ...(trimmedFeedback ? {feedback: trimmedFeedback} : {}),
    });
    delivered = true;
    const scope = key(t);
    if (!acknowledgedApprovals.has(scope)) acknowledgedApprovals.set(scope, new Set());
    acknowledgedApprovals.get(scope).add(request.id);
  } catch (e) {
    notification(err(e));
  } finally {
    await refreshDetail(t);
    state.busy = false;
    render();
    if (delivered && state.selected === key(t) && state.page === "live") {
      const next = pendingApprovals(t)[0];
      const action = approvalActionNotices[choice.id] || choice.label || "Responded";
      notification(action + " · " + request.title + (next ? ". Next: " + next.title : "."), 4000, key(t));
      if (next) document.querySelector('.approval-entry[data-request-id="' + CSS.escape(next.id) + '"]')?.focus({preventScroll:true});
    }
    scheduleRefresh();
  }
}

function inspectApproval(t, request, index, count, initialFeedback = "") {
  if (!request?.id || state.busy) return;
  const dialog = el("dialog", "approval-dialog approval-inspector-dialog");
  dialog.id = "approval-inspector";
  const head = el("h2", "", request.title || "Approval request");
  head.id = "approval-title";
  dialog.setAttribute("aria-labelledby", head.id);
  const scope = line("approval-scope",
    el("span", "approval-kicker", "Request " + (index + 1) + " of " + count),
    el("span", "", [env(t)?.name || t.environmentId, t.project, t.title].filter(Boolean).join(" / ")));
  const position = scope.firstChild;
  const pageRequest = direction => {
    const pending = pendingApprovals(t);
    const at = pending.findIndex(r => r.id === request.id);
    const next = pending[at + direction];
    if (at < 0 || !next) return;
    dialog.close();
    dialog.remove();
    inspectApproval(t, next, at + direction, pending.length);
  };
  const previous = btn("", () => pageRequest(-1), "approval-step", "chevronLeft", index === 0);
  const next = btn("", () => pageRequest(1), "approval-step", "chevronRight", index === count - 1);
  previous.setAttribute("aria-label", "Previous request");
  next.setAttribute("aria-label", "Next request");
  const pager = line("approval-pagination", previous, position, next);
  scope.prepend(pager);
  pager.hidden = count === 1;
  const description = typeof request.detail === "string" ? request.detail : JSON.stringify(request.detail || {}, null, 2);
  const reasonMatch = description.match(/^([\s\S]*?)(\r?\n[ \t]*(?:\r?\n[ \t]*)*)(Reason:[\s\S]*)$/);
  let body;
  if (reasonMatch) {
    body = el("div", "approval-body approval-body-split");
    if (reasonMatch[1]) body.append(el("code", "approval-cmd", reasonMatch[1]));
    const sep = el("span", "approval-sep", reasonMatch[2]);
    sep.setAttribute("aria-hidden", "true");
    const reasonDiv = el("div", "approval-reason");
    reasonDiv.append(
      el("span", "approval-reason-label", "Reason:"),
      document.createTextNode(reasonMatch[3].slice("Reason:".length)),
    );
    body.append(sep, reasonDiv);
  } else {
    body = el("pre", "approval-body", description);
  }
  body.id = "approval-detail";
  body.tabIndex = 0;

  const options = (request.options || []).filter(o => Object.hasOwn(approvalDecisionOrder, o.id));
  options.sort((a, b) => approvalDecisionOrder[a.id] - approvalDecisionOrder[b.id]);

  // Surface option warnings clearly above the decision bar.
  const warnings = options.filter(o => typeof o.warning === "string" && o.warning.trim());
  let warningBox = null;
  if (warnings.length) {
    warningBox = el("div", "approval-warnings");
    for (const opt of warnings) {
      const item = el("div", "approval-warning-item");
      item.append(
        el("strong", "", (opt.label || approvalFallbackLabels[opt.id]) + ": "),
        document.createTextNode(opt.warning.trim()),
      );
      warningBox.append(item);
    }
  }

  // Optional note/feedback editor (touchscreen keyboard or inline textarea).
  let feedbackText = typeof initialFeedback === "string" ? initialFeedback.slice(0, 2000) : "";
  let feedbackBox = null;
  if (options.length) {
    let feedbackOpen = Boolean(feedbackText);
    feedbackBox = el("div", "approval-feedback-box");
    const input = el("textarea", "approval-feedback-input");
    input.id = "approval-feedback-input";
    input.rows = 2;
    input.maxLength = 2000;
    input.value = feedbackText;
    input.placeholder = "Optional note for the agent (e.g. why you denied or what to do instead)…";
    input.setAttribute("aria-label", "Approval feedback note");
    const counter = el("span", "approval-feedback-count", feedbackText.length + " / 2000");
    const clearBtn = btn("Clear", () => {
      feedbackText = "";
      input.value = "";
      counter.textContent = "0 / 2000";
      clearBtn.hidden = true;
    }, "pill", "no");
    clearBtn.id = "approval-feedback-clear";
    input.oninput = () => {
      feedbackText = input.value.slice(0, 2000);
      counter.textContent = feedbackText.length + " / 2000";
      clearBtn.hidden = !feedbackOpen || !feedbackText;
    };
    const keyboardBtn = btn("Keyboard", () => {
      const currentText = feedbackText;
      dialog.close();
      openKeyboard("Approval note", currentText, (v) => {
        state.page = "live";
        render();
        const pending = pendingApprovals(t);
        const at = pending.findIndex(r => r.id === request.id && JSON.stringify(r) === JSON.stringify(request));
        if (at >= 0) inspectApproval(t, pending[at], at, pending.length, v);
        else notification((request.title || "This request") + " is no longer current.", 4000, key(t));
      });
    }, "pill", "keyboard");
    keyboardBtn.id = "approval-feedback-keyboard";
    const editor = el("div", "approval-feedback-editor");
    editor.append(input);
    const syncFeedbackUI = () => {
      editor.hidden = !feedbackOpen;
      keyboardBtn.hidden = !feedbackOpen;
      clearBtn.hidden = !feedbackOpen || !feedbackText;
      counter.hidden = !feedbackOpen;
      dialog.classList.toggle("has-feedback-open", feedbackOpen);
      toggleBtn.querySelector("span").textContent = feedbackOpen ? "Hide note" : feedbackText.trim() ? "Edit note" : "Add note";
      toggleBtn.setAttribute("aria-expanded", String(feedbackOpen));
    };
    const toggleBtn = btn(
      feedbackOpen ? "Hide note" : "Add note",
      () => {
        feedbackOpen = !feedbackOpen;
        syncFeedbackUI();
        if (feedbackOpen) input.focus({preventScroll:true});
      },
      "pill approval-feedback-toggle",
      "edit",
    );
    toggleBtn.id = "approval-feedback-toggle";
    syncFeedbackUI();
    const toolbar = line("approval-feedback-toolbar", toggleBtn, keyboardBtn, clearBtn, counter);
    feedbackBox.append(toolbar, editor);
  }

  const controls = line("approval-controls");
  const back = btn("Back", () => dialog.close(), "pill approval-back");
  back.autofocus = true;
  controls.append(back);
  for (const option of options) {
    const label = option.label || approvalFallbackLabels[option.id] || option.id;
    const hasWarning = typeof option.warning === "string" && Boolean(option.warning.trim());
    const variantCls =
      option.id === "acceptForSession"
        ? "approval-allow approval-session"
        : option.id === "acceptAlways"
          ? "approval-allow approval-always" + (hasWarning ? " approval-has-warning" : "")
          : option.id === "accept"
            ? "approval-allow"
            : option.id === "cancel"
              ? "approval-deny approval-cancel"
              : "approval-deny";
    const glyph =
      option.id === "accept"
        ? "ok"
        : option.id === "acceptForSession"
          ? "clock"
          : option.id === "acceptAlways"
            ? "warn"
            : "no";
    const decision = btn(label, () => {
      const note = feedbackText.trim();
      dialog.close();
      answer(t, request, option, note);
    }, "pill approval-decision " + variantCls, glyph, !online(t));
    decision.dataset.decision = option.id;
    decision.setAttribute("aria-label", label + " · " + head.textContent);
    if (option.warning) decision.title = option.warning;
    controls.append(decision);
  }
  if (warningBox) controls.append(warningBox);
  if (!options.length) controls.append(btn("Full workspace", () => { dialog.close(); workspace(t); }, "pill primary", null, !online(t)));
  const offline = el("p","approval-offline", (env(t)?.name || t.environmentId) + " is offline. Reconnect to decide.");
  offline.setAttribute("role","status");
  offline.hidden = online(t);
  const approvalHead = el("div", "approval-head");
  approvalHead.append(scope, ...[SubagentControls.approvalSource(request)].filter(Boolean), head);
  const main = el("div", "approval-main scroll");
  main.append(body, ...[feedbackBox].filter(Boolean), offline);
  dialog.append(approvalHead, main, controls);
  dialog.addEventListener("close", () => dialog.remove(), {once:true});
  // A refresh that replaces or changes this request must invalidate the open decision.
  dialog.checkRequest = () => {
    const pending = pendingApprovals(t);
    const at = pending.findIndex(r => r.id === request.id && JSON.stringify(r) === JSON.stringify(request));
    if (state.page !== "live" || key(t) !== state.selected || at < 0) {
      dialog.close();
      if (at < 0) notification((request.title || "This request") + " is no longer current.", 4000, key(t));
    } else {
      position.textContent = "Request " + (at + 1) + " of " + pending.length;
      pager.hidden = pending.length === 1;
      offline.hidden = online(t);
      previous.disabled = at === 0;
      next.disabled = at === pending.length - 1;
      for (const button of controls.querySelectorAll("button:not(:first-child)")) button.disabled = !online(t);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}

// Keep single-item RPC results in memory only. A changing projection revision
// invalidates running output without touching T3's selected thread subscription.
const toolOutputCache = new Map();
function loadToolOutput(t, m) {
  const scope = JSON.stringify([t.environmentId, t.id, m.id, m.detailRevision]);
  let entry = toolOutputCache.get(scope);
  if (entry) {
    toolOutputCache.delete(scope);
    toolOutputCache.set(scope, entry);
    return entry.promise;
  }
  if (toolOutputCache.size >= 12) {
    const oldest = [...toolOutputCache].find(([, cached]) => !cached.loading);
    if (!oldest) return Promise.reject(new Error("Other tool results are loading. Try again."));
    toolOutputCache.delete(oldest[0]);
  }
  entry = {loading:true};
  entry.promise = rpc("toolDetail", {...target(t), itemId:m.id}).then(result => {
    if (typeof result?.text !== "string") throw new Error("T3 returned no tool output.");
    entry.loading = false;
    return result.text;
  }).catch(error => {
    toolOutputCache.delete(scope);
    throw error;
  });
  toolOutputCache.set(scope, entry);
  return entry.promise;
}

// T3 shows a file change's line counts as +additions -deletions (V2ItemInspector.tsx:348-352).
const diffCount = new Intl.NumberFormat();
function toolLineCounts(m) {
  if (m.kind !== "file_change" || !Number.isInteger(m.additions) || !Number.isInteger(m.deletions)) return null;
  const counts = line("tool-diffstat", el("span", "diff-add", "+" + diffCount.format(m.additions)),
    el("span", "diff-del", "\u2212" + diffCount.format(m.deletions)));
  counts.setAttribute("role", "group");
  counts.setAttribute("aria-label", m.additions + " additions, " + m.deletions + " deletions");
  for (const part of counts.children) part.setAttribute("aria-hidden", "true");
  return counts;
}
function toolActivity(t, m) {
  const details = el("details", "tool-activity");
  const summary = el("summary", "tool-summary");
  const labels = {completed:"Completed", succeeded:"Completed", failed:"Failed", running:"Running", waiting:"Waiting",
    pending:"Pending", cancelled:"Cancelled", interrupted:"Interrupted", idle:"Idle"};
  const status = Object.hasOwn(labels, m.status) ? m.status : "";
  const legacyText = typeof m.text === "string" ? m.text : "";
  const title = m.title || legacyText.split("\n")[0] || "Tool activity";
  const head = line("tool-head", el("strong", "tool-title", title));
  const meta = line("tool-meta");
  const lineCounts = toolLineCounts(m);
  if (lineCounts) meta.append(lineCounts);
  if (status) {
    const outcome = el("span", "tool-status tool-" + status, labels[status]);
    if (["completed", "succeeded", "failed"].includes(status))
      outcome.prepend(icon(status === "failed" ? "no" : "ok"));
    // A running tool shares the thread's running ripple (liveness.css).
    if (status === "running") liveSync(outcome).prepend(el("i", "tool-live-dot"));
    meta.append(outcome);
  } else if (m.status) {
    meta.append(el("span", "tool-status", String(m.status)));
  }
  if (m.createdAt && Number.isFinite(Date.parse(m.createdAt))) {
    const date = new Date(m.createdAt);
    const stamp = el("time", "tool-time", date.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}));
    stamp.dateTime = date.toISOString();
    stamp.title = date.toLocaleString();
    meta.append(stamp);
  }
  head.append(meta);
  summary.append(head);
  if (m.summary && m.summary !== title) summary.append(el("span", "tool-excerpt", m.summary));
  const inline = m.loadDetail ? null : (m.text ?? title);
  let text = inline;
  let loading = false;
  const command = m.kind === "command_execution";
  const raw = el("pre", "code tool-raw", text ?? "");
  const statusLine = el("span", "tool-load-status");
  statusLine.setAttribute("role", "status");
  const retry = btn("Retry", load, "tool-copy");
  const copy = btn("Copy", () => { if (text !== null) panelMarkdown.copy(copy, text); }, "tool-copy");
  copy.dataset.copyLabel = "Copy tool details";
  copy.setAttribute("aria-label", copy.dataset.copyLabel);
  copy.setAttribute("aria-live", "polite");
  const loadingControls = line("tool-load-controls", statusLine, retry);
  loadingControls.hidden = true;
  raw.hidden = copy.hidden = text === null;
  retry.hidden = true;
  async function load() {
    if (loading || text !== null || !details.open || !details.isConnected) return;
    loading = true;
    loadingControls.hidden = false;
    retry.hidden = true;
    statusLine.textContent = "Loading tool output…";
    try {
      const result = await loadToolOutput(t, m);
      if (!details.isConnected || state.selected !== key(t)) return;
      text = result;
      if (command) PanelCommandOutput.showStatic(raw, result);
      else raw.textContent = result;
      loadingControls.hidden = true;
      raw.hidden = copy.hidden = false;
    } catch (error) {
      statusLine.textContent = err(error);
      retry.hidden = false;
    } finally { loading = false; }
  }
  if (command && PanelCommandOutput.live(m)) {
    // Stream a running command's output while its row is open (command-output.js).
    const view = details.commandOutputView = {thread:t, message:m, details, raw, copy, statusLine, loadingControls, retry,
      setText: (value) => { text = value; },
      fallback() {
        text = inline;
        if (inline === null) return load();
        raw.textContent = inline;
        raw.hidden = copy.hidden = false;
        loadingControls.hidden = true;
      }};
    details.addEventListener("toggle", () => {
      if (details.open) PanelCommandOutput.open(t, m, view);
      else PanelCommandOutput.close(view);
    });
  } else if (m.loadDetail) details.addEventListener("toggle", load);
  details.append(summary, raw, copy, loadingControls);
  return details;
}

// T3's thought row: one muted line previewing the trace (at most 2,048 source characters,
// flattened to text), which expands to "Thought" or "Thinking" over the full markdown
// (TimelineWorkEntryRow.tsx:440-447,605-617; TimelineWorkEntryRow.logic.ts:210).
function reasoningActivity(t, m) {
  const details = el("details", "tool-activity reasoning-activity");
  const summary = el("summary", "tool-summary");
  const label = m.streaming ? "Thinking" : "Thought";
  const preview = panelMarkdown.render(String(m.text || "").slice(0, 2048)).textContent.replace(/\s+/g, " ").trim() || label;
  const title = el("span", "tool-title reasoning-preview", preview);
  const head = line("tool-head", title);
  if (m.createdAt && Number.isFinite(Date.parse(m.createdAt))) {
    const date = new Date(m.createdAt);
    const stamp = el("time", "tool-time", date.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}));
    stamp.dateTime = date.toISOString();
    stamp.title = date.toLocaleString();
    head.append(line("tool-meta", stamp));
  }
  summary.append(head);
  summary.setAttribute("aria-label", label + ": " + preview);
  const trace = panelMarkdown.render(m.text || "");
  trace.classList.add("reasoning-trace");
  details.addEventListener("toggle", () => {
    title.textContent = details.open ? label : preview;
    if (details.open && m.streaming) trace.scrollTop = trace.scrollHeight;
  });
  details.append(summary, trace);
  return details;
}

function live(conversation) {
  document.getElementById("approval-inspector")?.checkRequest();
  app.insertBefore(listRail(), conversation || null);
  const t = current();
  if (!t) {
    const message =
      state.error || state.restoreMessage ||
      (!state.loading && !state.envs.length
        ? "Pair a T3 environment to see its threads."
        : state.loading
          ? "Connecting to T3…"
          : "Choose a thread, or start one in Full workspace.");
    app.append(
      section("cell conversation", empty(message)),
      section(
        "cell actions",
        label("Workspace"),
        act("Environments", "detail", openSetup),
        act("Full workspace", "workspace", () => workspace()),
        act("Back to Vardek", "back", backToVardek),
        usageLimits.button(),
      ),
    );
    return;
  }
  if (!state.busy) QueuedReplies.stopEditing();
  const d = state.histories.get(key(t));
  const requests = pendingApprovals(t);
  const questions = Questions.pending(t);
  // A proposed plan waits behind approvals and questions, as in T3's thread status.
  const plan = requests.length || questions.length ? null : ProposedPlan.pending(t);
  const waiting = requests.length || questions.length || plan;
  const conv = conversation || section("cell conversation", titleCard(t));
  if (conversation) conv.firstElementChild.replaceWith(titleCard(t));
  const timeline = conv.querySelector("#history") || el("div", "inset stream scroll");
  if (!timeline.id) {
    timeline.id = "history";
    const jump = btn("Latest", null, "jump-latest", "latest");
    jump.id = "jump-latest";
    jump.setAttribute("aria-label", "Jump to latest message");
    jump.hidden = true;
    conv.append(timeline, jump);
  }
  PanelSearch.placeFindBar(conv, t);
  updateTimeline(timeline, t, d);
  PanelLimitRecovery.place(conv, t);
  PanelComposerHelpers.place(conv, t, d);
  const a = section("cell actions");
  if (waiting) a.classList.add("approval-rail");
  if (questions.length) a.append(...Questions.rail(t, questions));
  if (plan) a.append(...ProposedPlan.rail(t, plan));
  if (requests.length) {
    const count = el("span", "approval-count", String(requests.length));
    a.append(line("approval-rail-head", label("Pending approvals"), count));
    const queue = line("approval-queue scroll");
    for (const [index, request] of requests.entries()) {
      const title = request.title || "Approval request";
      const button = btn(title, () => inspectApproval(t, request, index, requests.length), "approval-entry", null, state.busy);
      button.dataset.requestId = request.id;
      button.prepend(...[SubagentControls.approvalSource(request)].filter(Boolean));
      const preview = typeof request.detail === "string" ? request.detail.split("\n")[0] : "";
      if (preview && preview !== title) button.append(el("small", "approval-preview", preview));
      queue.append(button);
    }
    a.append(queue);
  } else if (!questions.length && !plan) a.append(label("Reply"));
  if (!waiting && t.readOnly) {
    a.append(
      act(
        "Open parent thread",
        "back",
        () => {
          const p = state.threads.find(
            (p) =>
              p.id === t.parentThreadId && p.environmentId === t.environmentId,
          );
          if (p) selectThread(p);
          else workspace(t);
        },
        "primary",
      ),
    );
  } else if (!waiting) {
    const queued = QueuedReplies.rail(t);
    if (queued) a.append(queued);
    a.append(
      act(
        "Dictate reply",
        "mic",
        () => startVoice(t),
        "primary hero",
        state.busy || draft().uncertain,
      ),
    );
    const reply = act(
      draft().text ? "Review draft" : "Type reply",
      draft().text ? "draft" : "keyboard",
      () => {
        openReview(t);
        if (!draft().text) editKeyboard();
      },
      "",
      state.busy,
    );
    a.append(stopRun.available(t) ? buttonRow(reply, stopRun.button(t)) : reply);
  }
  // The narrow rail fits two actions per row, so Stop gets its own row beside a request queue.
  if (waiting && stopRun.available(t)) {
    const stopRow = buttonRow(stopRun.button(t));
    stopRow.classList.add("rail-footer");
    a.append(stopRow);
  }
  const footer = buttonRow(
    act("Full workspace", "workspace", () => workspace(t), "", !online(t)),
    act("Back to Vardek", "back", backToVardek),
  );
  footer.classList.add("rail-footer");
  a.append(footer);
  a.append(usageLimits.button());
  if (!conversation) app.append(conv);
  app.append(a);
}
function pageHead(t, caption) {
  return section(
    "inset view-head",
    label(caption),
    line(
      "title-row",
      el("h1", "", t?.title || "Thread unavailable"),
      el("span", "meta", t ? address(t) : ""),
    ),
  );
}
function guid() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    "edge-" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2)
  );
}
function rememberCaret(input) {
  if (input) state.caret = [input.selectionStart, input.selectionEnd];
}
function startVoice(t = current()) {
  if (
    !t ||
    key(t) !== state.selected ||
    t.readOnly ||
    state.voice ||
    state.busy ||
    draft().uncertain
  )
    return;
  let input = document.getElementById("draft");
  if (input) rememberCaret(input);
  const text = draft().text;
  const [a, b] = state.caret || [text.length, text.length];
  state.voiceError = null;
  beginRecording({key:key(t), ...target(t), title:t.title, address:address(t), range:[a,b]});
}
function startCreateVoice(context) {
  if (state.page !== "create" || state.voice || state.busy) return;
  beginRecording({...context, creation:true});
}
function beginRecording(context) {
  const {environmentId, threadId} = context;
  state.voice = {...context, id:guid(), state:"requesting", start:null, partial:"", level:0};
  go("recording");
  if (!native("dictation.start", {requestId:state.voice.id, environmentId, threadId})) {
    state.voice = null;
    context.onError?.("The native recorder is unavailable.");
    go(context.creation ? "create" : "review");
  }
}

function stopVoice() {
  const v = state.voice;
  if (!v || ["transcribing", "stopping", "requesting"].includes(v.state))
    return;
  v.state = "transcribing";
  native("dictation.stop", {
    requestId: v.id,
    environmentId: v.environmentId,
    threadId: v.threadId,
  });
  render();
}
function cancelVoice() {
  const v = state.voice;
  if (!v) return;
  state.voice = null;
  native("dictation.cancel", {
    requestId: v.id,
    environmentId: v.environmentId,
    threadId: v.threadId,
  });
  v.onCancel?.();
  go(v.creation ? "create" : "review");
}
function micSelect() {
  const s = el("select", "field");
  s.setAttribute("aria-label", "Input device");
  for (const d of state.devices) {
    const o = el("option", "", d.name || d.id);
    o.value = d.id;
    s.append(o);
  }
  if (!s.options.length) s.append(el("option", "", "Default microphone"));
  if (state.selectedMic) s.value = state.selectedMic;
  s.onchange = () => native("microphone.select", { id: s.value });
  return s;
}
function recordingScrollPosition(preview, end) {
  const area = preview.getBoundingClientRect();
  const cursor = end.getBoundingClientRect();
  const margin = cursor.height / 2;
  if (cursor.top > area.bottom + margin) return {scrollTop:preview.scrollTop};
  if (cursor.bottom < area.top - margin) return {belowCursor:area.top - cursor.bottom};
  return null;
}
function restoreRecordingScroll(preview, end, position) {
  if (position?.scrollTop != null) {
    preview.scrollTop = position.scrollTop;
    return;
  }
  const area = preview.getBoundingClientRect();
  const cursor = end.getBoundingClientRect();
  if (position?.belowCursor != null) {
    preview.scrollTop += cursor.bottom - area.top + position.belowCursor;
    return;
  }
  const padding = cursor.height / 3;
  if (cursor.bottom + padding > area.bottom) preview.scrollTop += cursor.bottom + padding - area.bottom;
  else if (cursor.top - padding < area.top) preview.scrollTop += cursor.top - padding - area.top;
}
function recordingFirstMessage(v, ready, caption, timer, input, meter) {
  const source = section("cell create-record-source",
    line("create-record-destination", el("h2","label","Destination"), el("strong","",v.address)),
    line("inset create-record-input", label("Microphone on this Mac"), el("span","",input), meter));

  const [start,end] = v.range;
  let before = v.text.slice(0,start);
  let after = v.text.slice(end);
  let replaced = v.text.slice(start,end);
  const placement = replaced ? "Replace selection" : !v.text ? "First dictation" :
    start === v.text.length ? "Append to draft" : "Insert at cursor";
  const room = 210;
  if (before.length > room) before = "…" + before.slice(-room);
  if (after.length > room) after = after.slice(0,room) + "…";
  if (replaced.length > room) replaced = replaced.slice(0,room / 2) + "…" + replaced.slice(-room / 2);
  const preview = el("p","create-record-preview");
  preview.setAttribute("aria-label","First message preview");
  if (before) preview.append(document.createTextNode(before + (/\s$/.test(before) ? "" : " ")));
  if (replaced) {
    const removed = el("del","",replaced);
    removed.setAttribute("aria-label","Selected for replacement: " + replaced);
    preview.append(removed,document.createTextNode(" "));
  }
  const transcript = el("ins","",v.partial);
  transcript.id = "partial";
  transcript.setAttribute("aria-label","Provisional transcript");
  transcript.setAttribute("aria-live","polite");
  transcript.setAttribute("aria-atomic","true");
  const endOfTranscript = el("span","create-record-end");
  endOfTranscript.setAttribute("aria-hidden","true");
  preview.append(transcript,endOfTranscript);
  if (after) preview.append(document.createTextNode((/^\s/.test(after) ? "" : " ") + after));
  const sheet = section("inset create-record-sheet",
    line("create-record-head",el("h1","","First message"),el("span","create-record-placement",placement)),
    preview);
  const middle = section("cell create-record-middle",sheet);
  const stage = line("create-record-stage",el("strong","voice-label",caption),timer);
  const cancel = act("Cancel recording","no",() => {
    cancelVoice();
    notification("Recording cancelled. Draft kept.",2500,"create-recording");
  });
  const side = section("cell actions create-record-controls",stage,
    act("Stop & review","stop",stopVoice,"primary hero",!ready),cancel);
  app.append(source,middle,side);
  restoreRecordingScroll(preview,endOfTranscript,v.previewScroll);
  preview.onscroll = () => {
    if (preview.isConnected) v.previewScroll = recordingScrollPosition(preview,endOfTranscript);
  };
}
function recording() {
  const v = state.voice;
  if (!v) {
    state.page = "review";
    review();
    return;
  }
  const ready = ["recording", "partial"].includes(v.state);
  const meter = el("div", "meter");
  meter.id = "meter";
  meter.append(el("i"));
  const timer = el("span", "timer", "00:00");
  timer.id = "timer";
  const caption = ready
    ? "Listening"
    : v.state === "requesting"
      ? v.permission
        ? "Allow microphone access in the macOS prompt on your main display"
        : "Preparing T3 dictation…"
      : "Transcribing…";
  const text = el("p", "recording-text", v.partial);
  text.id = "partial";
  const input =
    v.microphone || state.devices.find((d) => d.id === state.selectedMic)?.name ||
    "System microphone";
  if (v.creation) {
    recordingFirstMessage(v,ready,caption,timer,input,meter);
    tickMeter();
    return;
  }
  const top = section(
    "inset view-head",
    label("T3 dictation · MacBook"),
    line(
      "title-row",
      el("h1", "", v.title || "Untitled thread"),
      el("span", "meta", v.address),
    ),
  );
  const pane = section(
    "cell wide",
    top,
    section(
      "inset listen",
      line("line", el("strong", "voice-label", caption), timer),
      text,
      meter,
      line("line", label("Input"), el("span", "meta", input)),
    ),
  );
  const a = section(
    "cell actions",
    label("Recording controls"),
    act("Stop & review", "stop", stopVoice, "primary hero", !ready),
    act("Cancel recording", "no", cancelVoice),
    act("Back to Vardek", "back", backToVardek),
  );
  app.append(pane, a);
  tickMeter();
}
function tickMeter() {
  const v = state.voice;
  if (!v) return;
  const t = document.getElementById("timer");
  if (t) {
    const n = v.start
      ? Math.max(0, Math.floor((Date.now() - v.start) / 1000))
      : 0;
    t.textContent =
      String(Math.floor(n / 60)).padStart(2, "0") +
      ":" +
      String(n % 60).padStart(2, "0");
  }
  const b = document.querySelector("#meter i");
  if (b) b.style.width = v.level * 100 + "%";
}
function applyVoice(detail) {
  const v = state.voice;
  if (
    !v ||
    detail.requestId !== v.id ||
    (detail.threadId && detail.threadId !== v.threadId) ||
    (detail.environmentId && detail.environmentId !== v.environmentId)
  )
    return;
  if (state.busy || (!v.creation && (v.key !== state.selected || QueuedReplies.draftFor(v.key).uncertain))) {
    cancelVoice();
    return;
  }
  if (detail.state === "partial") {
    v.partial = detail.text || "";
    if (!v.start) v.start = Date.now();
    const text = document.getElementById("partial");
    if (text && v.creation) {
      const preview = text.parentElement;
      const end = text.nextElementSibling;
      v.previewScroll = recordingScrollPosition(preview,end);
      text.textContent = v.partial;
      restoreRecordingScroll(preview,end,v.previewScroll);
    } else if (text) text.textContent = v.partial;
    return;
  }
  if (detail.state === "permission") {
    v.permission = true;
    render();
    return;
  }
  if (detail.state === "recording") {
    v.permission = false;
    v.microphone = detail.microphone;
    v.state = "recording";
    if (!v.start) v.start = Date.now();
    render();
    return;
  }
  if (detail.state === "transcribing") {
    v.state = "transcribing";
    render();
    return;
  }
  if (
    detail.state === "final" ||
    detail.final === true ||
    (detail.state === "error" && detail.text)
  ) {
    state.voice = null;
    const text = String(detail.text || "").trim();
    const error = detail.error ? String(detail.error) : "";
    if (text) {
      const original = v.creation ? v.text : QueuedReplies.draftFor(v.key).text;
      const [a, b] = v.range || [original.length, original.length];
      const left = original.slice(0, a), right = original.slice(b);
      const pre = left && !/\s$/.test(left) ? " " : "";
      const post = right && !/^\s/.test(right) ? " " : "";
      const updated = left + pre + text + post + right;
      const pos = left.length + pre.length + text.length;
      if (v.creation) v.onFinal(updated, [pos,pos], error);
      else {
        editDraft(updated);
        state.caret = [pos,pos];
      }
    } else {
      notification("No speech detected. Your draft is saved.");
      if (v.creation) v.onError?.(error || "No speech detected.");
    }
    if (!v.creation) state.voiceError = error ? {key:v.key, text:error} : null;
    go(v.creation ? "create" : "review");
    return;
  }
  if (detail.state === "error" || detail.error) {
    state.voice = null;
    const message = String(detail.error || "T3 dictation is unavailable. Retry or use the keyboard.");
    if (v.creation) v.onError(message);
    else state.voiceError = {key:v.key, text:message};
    go(v.creation ? "create" : "review");
    return;
  }
  if (detail.state === "cancelled") {
    state.voice = null;
    v.onCancel?.();
    go(v.creation ? "create" : "review");
  }
}
function editKeyboard() {
  if (draft().uncertain || state.busy) return;
  state.undo.push(draft().text);
  if (state.undo.length > 30) state.undo.shift();
  openKeyboard(
    "Edit reply",
    draft().text,
    (v) => {
      editDraft(v);
      go("review");
    },
    true,
  );
}
function openKeyboard(title, text, onDone, isDraft = false, onInput = null, range = null) {
  const origin = state.page;
  const start = range ?? (isDraft ? state.caret : null) ?? [text.length, text.length];
  state.keyboard = {
    title,
    text,
    start,
    origin,
    onDone,
    onInput,
    isDraft,
    shift: false,
    symbol: false,
    select: false,
    anchor: null,
    undo: [],
  };
  state.page = "keyboard";
  render();
}
function finishKeyboard() {
  const k = state.keyboard;
  const field = document.getElementById("keyinput");
  if (!k || !field) return;
  const selection = [field.selectionStart, field.selectionEnd];
  if (k.isDraft) state.caret = selection;
  const value = field.value;
  state.keyboard = null;
  state.page = k.origin;
  k.onDone(value, selection);
}
function keyAction(k, field, s) {
  let a = field.selectionStart,
    b = field.selectionEnd,
    v = field.value;
  const save = () => {
    k.text = field.value;
    k.start = [field.selectionStart, field.selectionEnd];
    k.onInput?.(k.text, k.start);
    if (k.isDraft) {
      editDraft(k.text, false);
      state.caret = k.start;
    }
  };
  const replace = (x, y, txt) => {
    k.undo.push([field.value, a, b]);
    if (k.undo.length > 30) k.undo.shift();
    field.setRangeText(txt, x, y, "end");
    k.select = false;
    k.anchor = null;
    save();
  };
  if (s === "Done") {
    finishKeyboard();
    return;
  }
  if (s === "⇧" || s === "123" || s === "ABC") {
    k.start = [a, b];
    if (s === "⇧") k.shift = !k.shift;
    else k.symbol = !k.symbol;
    render();
    return;
  }
  if (s === "Select") {
    k.select = !k.select;
    k.anchor = k.select ? a : null;
    k.start = [a, b];
    render();
    return;
  }
  if (s === "All") {
    field.setSelectionRange(0, v.length);
    k.select = false;
    k.anchor = null;
    save();
    return;
  }
  if (s === "Undo") {
    const old = k.undo.pop();
    if (old) {
      field.value = old[0];
      field.setSelectionRange(old[1], old[2]);
      save();
    }
    return;
  }
  if (s === "←" || s === "→") {
    const dir = s === "←" ? -1 : 1;
    let pos;
    if (k.select) {
      const anchor = k.anchor ?? a;
      const focus = anchor === a ? b : a;
      pos = Math.max(0, Math.min(v.length, focus + dir));
      field.setSelectionRange(
        Math.min(anchor, pos),
        Math.max(anchor, pos),
        pos < anchor ? "backward" : "forward",
      );
    } else {
      pos =
        a !== b ? (dir < 0 ? a : b) : Math.max(0, Math.min(v.length, a + dir));
      field.setSelectionRange(pos, pos);
    }
    save();
    return;
  }
  if (s === "⌫") {
    const from =
      a === b ? Array.from(v.slice(0, a)).slice(0, -1).join("").length : a;
    replace(from, b, "");
  } else {
    replace(a, b, s === "Space" ? " " : s === "Return" ? "\n" : s);
  }
  if (k.shift && !k.symbol) {
    k.shift = false;
    render();
  }
}
function keyboard() {
  const k = state.keyboard;
  const field = el("textarea", "key-input");
  field.id = "keyinput";
  field.value = k.text;
  field.setAttribute("aria-label", k.title);
  field.spellcheck = k.isDraft;
  field.autocapitalize = "off";
  field.oninput = () => {
    k.text = field.value;
    k.start = [field.selectionStart, field.selectionEnd];
    k.onInput?.(k.text, k.start);
    if (k.isDraft) editDraft(k.text, false);
  };
  if (k.title === "Pairing token (if separate)")
    field.style.webkitTextSecurity = "disc";
  const header = line(
    "key-head",
    label(k.title),
    btn("Done", finishKeyboard, "pill primary"),
  );
  if (k.isDraft && current())
    header.insertBefore(
      el("span", "meta", current().title || "Untitled"),
      header.lastChild,
    );
  const rows = line("key-rows");
  let groups = k.symbol
    ? [
        Array.from("1234567890"),
        Array.from("@#$%&*-+=_/"),
        Array.from(".,:;!?()[]{}"),
        ["ABC", "←", "→", "Select", "All", "Undo", "Space", "⌫", "Return"],
      ]
    : [
        Array.from("qwertyuiop"),
        Array.from("asdfghjkl"),
        ["⇧", ...Array.from("zxcvbnm"), ".", ",", "⌫"],
        ["123", "←", "→", "Select", "All", "Undo", "Space", "Return"],
      ];
  for (const group of groups) {
    const row = line("key-row");
    for (let s of group) {
      if (k.shift && s.length === 1) s = s.toUpperCase();
      const b = btn(
        s,
        () => {
          field.focus();
          keyAction(k, field, s);
        },
        "key " +
          (s === "Space" ? "space" : s.length > 1 ? "long" : "") +
          ((s === "⇧" && k.shift) || (s === "Select" && k.select) ? " on" : ""),
      );
      b.onpointerdown = (e) => { if (e.pointerType === "mouse") e.preventDefault(); };
      row.append(b);
    }
    rows.append(row);
  }
  app.append(section("cell key-layout", header, field, rows));
  field.focus({ preventScroll: true });
  field.setSelectionRange(k.start[0], k.start[1]);
}
function review() {
  const t = current();
  const d = draft();
  const ready = !!t && online(t) && !t.readOnly && !state.busy && !d.uncertain;
  const input = el("textarea", "draft");
  input.id = "draft";
  input.value = d.text;
  input.placeholder = "Your reply";
  input.readOnly = state.busy || d.uncertain;
  input.setAttribute("aria-label", "Reply draft");
  input.oninput = () => {
    editDraft(input.value);
    rememberCaret(input);
    const b = document.querySelector("#commit");
    if (b) b.disabled = !ready || !input.value.trim();
  };
  input.onselect = () => rememberCaret(input);
  input.onpointerup = () => rememberCaret(input);
  const tools = line(
    "editor-tools",
    PanelComposerHelpers.commandsButton({
      environmentId: t?.environmentId,
      threadId: t?.id,
      projectId: t?.projectId,
      instanceId: t?.provider,
      title: t?.title || "Reply",
      disabled: !t || !online(t) || t.readOnly || state.busy || d.uncertain,
      beforeOpen: () => rememberCaret(input),
      onInsert: ({ kind, name }) => {
        if (!t || state.busy || draft().uncertain) return;
        const next = PanelComposerHelpers.insertToken(draft().text, state.caret, kind, name);
        editDraft(next.text);
        state.caret = next.caret;
        render();
        const field = document.getElementById("draft");
        if (field) field.setSelectionRange(...next.caret);
      },
    }),
    act(
      "Edit with keyboard",
      "keyboard",
      editKeyboard,
      "",
      state.busy || d.uncertain,
    ),
    act(
      "Dictate more",
      "mic",
      () => startVoice(t),
      "",
      !t || state.busy || d.uncertain,
    ),
    act(
      "Undo edit",
      "undo",
      undoEdit,
      "",
      state.busy || d.uncertain || !state.undo.length,
    ),
  );
  const queuedEdit = QueuedReplies.editing();
  const compose = section("inset editor", label(queuedEdit ? "Queued reply" : "Draft"), input, tools);
  app.append(section("cell wide", pageHead(t, queuedEdit ? "Edit queued reply" : "Review reply"), compose));
  const side = section("cell actions review-side", label("Delivery"));
  if (queuedEdit) {
    if (state.voiceError?.key === state.selected) side.append(el("p", "error", state.voiceError.text));
    side.append(t ? statusChip(t) : el("p", "error", "Thread unavailable"));
    QueuedReplies.reviewSide(side, t, ready);
    app.append(side);
    return;
  }
  if (state.voiceError?.key === state.selected) side.append(el("p", "error", state.voiceError.text));
  const deliveryNote = d.uncertain
    ? "Delivery unconfirmed"
    : !online(t)
      ? "Reconnect before sending"
      : isBusy(t)
        ? "Next turn"
        : "";
  side.append(
    t ? statusChip(t) : el("p", "error", "Thread unavailable"),
    ...(deliveryNote ? [el("span", "meta", deliveryNote)] : []),
    ...[PanelThreadSettings.reviewControl(t)].filter(Boolean),
  );
  if (d.uncertain) {
    side.append(
      act(
        "Check delivery",
        "detail",
        () => checkDelivery(t),
        "primary hero",
        !online(t) || state.busy,
      ),
    );
  } else {
    const send = act(
      state.busy ? "Sending…" : isBusy(t) ? "Queue reply" : "Send reply",
      "send",
      () => sendDraft(t),
      "primary hero",
      !ready || !d.text.trim(),
    );
    send.id = "commit";
    side.append(send);
    const steerDetail = state.histories.get(state.selected);
    const expectedRunId = steerDetail?.canSteer
      ? steerDetail.activeRunId
      : null;
    if (
      isBusy(t) &&
      expectedRunId &&
      (!t.activeRunId || t.activeRunId === expectedRunId)
    )
      side.append(
        act(
          "Steer current run",
          "send",
          () =>
            modal("Steer this run?", d.text, [
              ["Keep editing"],
              ["Steer", () => sendDraft(t, expectedRunId), true],
            ]),
          "",
          !ready || !d.text.trim(),
        ),
      );
  }
  const reviewFooter = buttonRow(
    act("Keep draft", "draft", () => go("live"), "", state.busy),
    act("Back to Vardek", "back", backToVardek, "", state.busy),
  );
  reviewFooter.classList.add("rail-footer");
  side.append(reviewFooter);
  app.append(side);
}
async function checkDelivery(t) {
  if (!t) return;
  await refreshDetail(t);
  const d = draft();
  if (!d.uncertain) {
    notification("Delivery confirmed.");
    go("live");
    return;
  }
  const messages = state.histories.get(key(t))?.messages || [];
  const candidate = messages.find(
    (m) =>
      m.role === "user" &&
      m.text === d.text &&
      Date.parse(m.createdAt) >= Number(d.sentAt || Date.now()) - 5000,
  );
  modal(
    "Check delivery",
    candidate
      ? "A matching reply appears in the thread. Keep checking or mark this draft delivered."
      : "No confirmed match yet. Review thread history before sending this text again.",
    [
      ["Keep draft"],
      ...(candidate
        ? [
            [
              "Mark delivered",
              () => {
                d.text = "";
                d.clientId = null;
                d.uncertain = false;
                persist(key(t));
                go("live");
              },
              true,
            ],
          ]
        : [
            ["View thread", () => go("live")],
            [
              "Unlock draft",
              () => {
                d.uncertain = false;
                persist(key(t));
                render();
              },
            ],
          ]),
    ],
  );
}
async function sendDraft(t, expectedRunId = null) {
  if (!t || !online(t) || state.busy || t.readOnly || key(t) !== state.selected)
    return;
  const k = key(t),
    d = loadDraft(k),
    text = d.text;
  if (!text.trim() || d.uncertain) return;
  if (
    expectedRunId &&
    (state.histories.get(k)?.activeRunId !== expectedRunId ||
      !isBusy(current()) ||
      (current().activeRunId && current().activeRunId !== expectedRunId))
  ) {
    notification("The active run changed. Review this reply again.");
    refreshDetail(t);
    return;
  }
  d.clientId = d.clientId || guid();
  d.sentAt = Date.now();
  d.uncertain = true;
  persist(k);
  state.busy = true;
  render();
  try {
    if (globalThis.crypto?.subtle) {
      const raw = new TextEncoder().encode(
        JSON.stringify([t.environmentId, t.id, d.clientId]),
      );
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
      d.messageId =
        "edge-message-" +
        Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
      persist(k);
    }
    const reply = await rpc("send", {
      ...target(t),
      text,
      clientId: d.clientId,
      ...(expectedRunId
        ? { mode: "steer", expectedRunId }
        : isBusy(t)
          ? { mode: "queue" }
          : {}),
    });
    if (reply?.status === "rejected" || reply?.status === "withdrawn") {
      d.uncertain = false;
      d.clientId = null;
      d.messageId = null;
      persist(k);
      notification(reply.status === "withdrawn"
        ? "This reply was removed from the queue. Review it before sending again."
        : reply.error || "The run changed. Review your reply again.");
      await refreshDetail(t);
    } else if (["sent", "queued", "accepted"].includes(reply?.status)) {
      const before = state.histories.get(k)?.messages || [];
      state.awaitingReply.set(k, {at: Date.now(), seen: before.filter(m => m.role !== "user").length});
      d.text = "";
      d.uncertain = false;
      d.clientId = null;
      persist(k);
      state.caret = null;
      state.undo = [];
      go("live");
      notification({ sent: "Reply sent.", queued: "Reply queued.", accepted: "Reply accepted." }[reply.status]);
      await refreshDetail(t);
      scheduleRefresh();
    } else {
      notification(
        "Delivery unconfirmed. Check the thread before retrying.",
        6000,
      );
    }
  } catch (e) {
    notification("Delivery unconfirmed. " + err(e), 6000);
  } finally {
    state.busy = false;
    render();
  }
}
async function unpairEnvironment(e) {
  if (!e || state.unpairing) return;
  state.unpairing = e.id;
  if (state.page === "setup") render();
  try {
    await rpc("unpair", { environmentId: e.id });
    state.envs = state.envs.filter((item) => item.id !== e.id);
    state.threads = state.threads.filter((item) => item.environmentId !== e.id);
    for (const k of [...state.histories.keys()]) {
      try {
        if (JSON.parse(k)[0] === e.id) state.histories.delete(k);
      } catch {}
    }
    if (state.host === e.id) state.host = "";
    if (state.selected) {
      try {
        if (JSON.parse(state.selected)[0] === e.id) {
          const next = state.threads[0] || null;
          setTarget(next);
        }
      } catch {}
    }
    persistNavigation();
    notification("Environment removed.");
  } catch (error) {
    notification(err(error), 6000);
  } finally {
    state.unpairing = "";
    render();
    scheduleRefresh();
  }
}
function setup() {
  const hosts = section("inset section", label("T3 environments"));
  const list = line("scroll");
  for (const e of state.envs) {
    const title = line(
      "line",
      el("strong", "", e.name || e.id),
      el(
        "span",
        "state " + (e.online ? "working" : "needs"),
        e.online ? "Online" : "Offline",
      ),
    );
    const last = e.asOf ? new Date(e.asOf).toLocaleString() : "";
    const removing = state.unpairing === e.id;
    const removeBtn = btn(
      removing ? "Removing…" : "Remove",
      () =>
        modal(
          "Remove environment?",
          "Remove " +
            (e.name || e.id) +
            " from T3 Edge Panel? Its saved session token will be deleted from Keychain.",
          [
            ["Cancel"],
            ["Remove", () => unpairEnvironment(e), true],
          ],
        ),
      "pill warn host-remove",
      null,
      Boolean(state.unpairing),
    );
    removeBtn.dataset.envId = e.id;
    removeBtn.setAttribute("aria-label", "Remove " + (e.name || e.id));
    const row = section(
      "host-row",
      section(
        "host-info",
        title,
        ...(e.error ? [el("p", "row-error", e.error)] : []),
        ...(!e.online && last
          ? [el("div", "meta", "Last updated " + last)]
          : []),
      ),
      removeBtn,
    );
    list.append(row);
  }
  if (!state.envs.length)
    list.append(
      empty(
        state.loading ? "Looking for environments…" : "No paired environments",
      ),
    );
  hosts.append(list);
  const right = section("inset section scroll", label("Connect environment"));
  const url = el("input", "field");
  url.type = "text";
  url.autocomplete = "off";
  url.spellcheck = false;
  url.value = state.setupUrl;
  const token = el("input", "field");
  token.type = "password";
  token.autocomplete = "off";
  token.value = state.setupToken;
  function formField(name, field, fieldName) {
    const wrap = el("div", "pair-inline"),
      lbl = el("label", "", name);
    field.id = fieldName;
    lbl.htmlFor = fieldName;
    field.oninput = () => {
      state[fieldName] = field.value;
    };
    const touch = btn(
      "Type",
      () =>
        openKeyboard(name, state[fieldName], (v) => {
          state[fieldName] = v;
          go("setup");
        }),
      "pill sw",
    );
    const paste = btn(
      "Paste",
      async () => {
        try {
          const value = await navigator.clipboard.readText();
          if (!value) throw new Error();
          state[fieldName] = value.trim();
          field.value = state[fieldName];
        } catch {
          notification(
            "Clipboard unavailable. Use Type to enter the pairing details.",
          );
        }
      },
      "pill sw",
    );
    wrap.append(lbl, line("form-row", field, paste, touch));
    return wrap;
  }
  right.append(
    formField("Pairing link or server URL", url, "setupUrl"),
    formField("Pairing token (if separate)", token, "setupToken"),
  );
  const pair = btn(
    state.pairing ? "Connecting…" : "Pair",
    async () => {
      if (state.pairing) return;
      const value = state.setupUrl.trim();
      if (!value) {
        notification("Enter the pairing link from T3 Sharing & access.");
        return;
      }
      state.pairing = true;
      pair.disabled = true;
      pair.textContent = "Connecting…";
      try {
        await rpc("pair", {
          url: value,
          ...(state.setupToken ? { token: state.setupToken.trim() } : {}),
        });
        state.setupUrl = "";
        state.setupToken = "";
        notification("Environment paired.");
      } catch (e) {
        notification(err(e), 6000);
      } finally {
        state.pairing = false;
        render();
        scheduleRefresh();
      }
    },
    "pill primary",
    state.pairing,
  );
  right.append(line("form-row", pair, btn("Refresh", refresh, "pill")));
  hosts.append(
    label("Microphone"),
    micSelect(),
    line(
      "setup-actions",
      btn("Back to threads", () => go("live"), "pill primary"),
      btn("Back to Vardek", backToVardek),
    ),
  );
  app.append(section("full cell setup", hosts, right));
}
let pendingDragRender = false;
window.addEventListener("panel-drag-ended", () => {
  if (pendingReviewRefresh) refreshReview();
  if (pendingDragRender) render();
});
function render() {
  if (noticeNode.dataset.thread === "create-recording") {
    noticeNode.hidden = true;
    delete noticeNode.dataset.thread;
  }
  if (state.page === "live" && window.panelDragActive?.()) {
    pendingDragRender = true;
    return;
  }
  pendingDragRender = false;
  rememberReading(document.getElementById("history"), app.dataset.skey);
  const oldList = document.getElementById("threads");
  if (oldList) state.listPositions.set(oldList.dataset.view, oldList.scrollTop);
  const conversation = state.page === "live" && app.dataset.skey === state.selected && current()
    ? document.getElementById("history")?.parentElement : null;
  if (conversation) {
    for (const child of Array.from(app.children)) if (child !== conversation) child.remove();
  } else app.replaceChildren();
  app.dataset.skey = state.selected;
  switch (state.page) {
    case "create":
      NewThread.render();
      break;
    case "question":
      Questions.render();
      break;
    case "plan":
      ProposedPlan.render();
      break;
    case "changes":
      PanelChanges.render();
      break;
    case "files":
      PanelWorkspaceTools.render();
      break;
    case "setup":
      setup();
      break;
    case "keyboard":
      keyboard();
      break;
    case "recording":
      recording();
      break;
    case "review":
      review();
      break;
    default:
      live(conversation);
  }
  const newList = document.querySelector("#threads");
  if (newList) {
    newList.scrollTop = state.listPositions.get(newList.dataset.view) || 0;
    if (state.revealSelection) {
      newList.querySelector(".selected")?.scrollIntoView({block:"nearest"});
      state.revealSelection = false;
    }
    function showScrollEdges() {
      newList.classList.toggle("can-scroll-up", newList.scrollTop > 4);
      newList.classList.toggle("can-scroll-down", newList.scrollTop + newList.clientHeight < newList.scrollHeight - 4);
    }
    newList.addEventListener("scroll", showScrollEdges, {passive:true});
    showScrollEdges();
    requestAnimationFrame(showScrollEdges);
  }
  const newHistory = document.getElementById("history");
  if (newHistory?.restorePosition) restoreReading(newHistory, state.selected);
  PanelSearch.syncHighlight();
  PanelCommandOutput.sync(state.page === "live" ? current() : null, dashboardAwake());
  PanelUnread.sync();
  PanelPullRequests.sync();
  PanelContextUsage.sync();
}
window.addEventListener("panel-native", (event) => {
  const d = event.detail || {};
  if (d.type === "hidden" || d.type === "visible" || (d.type === "ready" && typeof d.visible === "boolean")) {
    dashboardVisible = d.type === "ready" ? d.visible : d.type === "visible";
    syncDashboardVisibility();
  }
  if (d.type === "ready" || d.type === "microphones") {
    if (Array.isArray(d.devices)) state.devices = d.devices;
    if (d.selectedId !== undefined) state.selectedMic = d.selectedId;
    if (d.type === "ready") {
      scheduleRefresh();
    }
    if (state.page === "setup") render();
  }
  if (d.type === "dictation") applyVoice(d);
  if (d.type === "level" && state.voice && d.requestId === state.voice.id) {
    state.voice.level = Math.min(1, Math.max(0, Number(d.value) || 0));
    tickMeter();
  }
  if (d.type === "workspace" && d.state === "error")
    notification(d.error || "Could not open workspace.", 6000);
  if (d.type === "workspace" && d.state === "closed") scheduleRefresh();
  if (d.type === "error" && d.error) notification(String(d.error), 6000);
  if (d.type === "changed" || d.type === "refresh")
    scheduleRefresh();
});
document.addEventListener("visibilitychange", syncDashboardVisibility);
window.addEventListener("online", scheduleRefresh);
render();
native("ready");
refresh();
setInterval(tickMeter, 300);
setInterval(() => {
  if (dashboardAwake()) refresh();
}, 8000);
