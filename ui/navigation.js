// Only navigation is restored. Recording, decisions and send state always start fresh.
const navigationStorage = "t3-edge.navigation.v1";
function readNavigation() {
  try { return JSON.parse(localStorage.getItem(navigationStorage)) || {}; }
  catch { return {}; }
}
const savedNavigation = readNavigation();
function validPair(value) {
  try {
    const ids = JSON.parse(value);
    return Array.isArray(ids) && ids.length === 2 && ids.every(id => typeof id === "string");
  } catch { return false; }
}
let rememberedThread = validPair(savedNavigation.thread) ? savedNavigation.thread : "";
let pendingThread = rememberedThread;
let lastTitle = typeof savedNavigation.title === "string" ? savedNavigation.title : "";
let selectionMessage = typeof savedNavigation.selectionMessage === "string" ? savedNavigation.selectionMessage : "";
function persistNavigation() {
  try {
    localStorage.setItem(navigationStorage, JSON.stringify({
      thread: rememberedThread, title: lastTitle, selectionMessage, tab: state.tab, host: state.host, filter: state.filter,
      filterOpen: state.filterOpen, project: state.project, projectName: state.projectName,
      shelves: [...state.shelves]
    }));
  } catch {}
}
function projectKey(t) { return JSON.stringify([t.environmentId, t.projectId || t.project || ""]); }
function scopedHost() { return state.project ? JSON.parse(state.project)[0] : state.host; }
function scopedThreads() {
  return state.threads.filter(t =>
    (!state.project || projectKey(t) === state.project) &&
    (!state.host || t.environmentId === state.host) &&
    [t.title, t.project, t.modelLabel, t.providerLabel, env(t)?.name]
      .some(v => String(v || "").toLowerCase().includes(state.filter.trim().toLowerCase()))
  );
}
function needsInput(t) { return online(t) && t.state === "needs_input"; }
// Settled and snoozed threads leave Working and Needs input, as they leave T3's inbox
// (client-runtime state/threadInbox.ts:240-246). All threads lists them in their own shelves.
function parked(t) { return Boolean(PanelTriage.section(t)); }
function shelved() { return state.tab === "all" && !state.filter.trim(); }
function matchesTab(t) {
  switch (state.tab) {
    case "working": return online(t) && isWorking(t) && !parked(t);
    case "attention": return needsInput(t) && !parked(t);
    case "drafts": return hasDraft(t);
    default: return true;
  }
}
function visibleThreads() {
  const rows = scopedThreads().filter(matchesTab);
  if (state.tab === "attention")
    rows.sort((a,b) => (Date.parse(a.updatedAt) || Infinity) - (Date.parse(b.updatedAt) || Infinity));
  // Shelved threads come after the active list; pinned active threads sort first.
  if (shelved()) {
    const active = rows.filter(t => !parked(t));
    const {pinned, rest} = PanelLifecycle.partitionPinned(active, true);
    return [...pinned, ...rest, ...rows.filter(parked)];
  }
  if (state.tab === "working" && !state.filter.trim()) {
    const {pinned, rest} = PanelLifecycle.partitionPinned(rows, false);
    return [...pinned, ...rest];
  }
  return rows;
}
function updateView(changes) {
  Object.assign(state, changes, {tabExplicit:true});
  pendingThread = "";
  state.restoreMessage = selectionMessage;
  const visible = visibleThreads();
  if (!selectionMessage && !visible.some(t => key(t) === state.selected)) {
    setTarget(visible[0]);
    rememberedThread = visible.length ? key(visible[0]) : "";
  }
  persistNavigation();
  render();
  if (current()) refreshDetail(current());
}
function restoreTarget() {
  if (state.error) return;
  if (state.project) {
    const [environmentId] = JSON.parse(state.project);
    if (state.envs.some(e => e.id === environmentId && e.online) &&
        !state.threads.some(t => projectKey(t) === state.project)) {
      state.project = state.projectName = "";
      persistNavigation();
      notification("Saved project unavailable. Showing all projects.", 6500);
    }
  }
  if (selectionMessage) {
    state.restoreMessage = selectionMessage;
    return;
  }
  if (state.selected && !current() && !pendingThread) pendingThread = state.selected;
  if (pendingThread) {
    const [environmentId] = JSON.parse(pendingThread);
    const savedHost = state.envs.find(e => e.id === environmentId);
    const saved = state.threads.find(t => key(t) === pendingThread);
    if (saved && matchesTab(saved) && scopedThreads().includes(saved)) {
      state.restoreMessage = "";
      state.revealSelection = true;
      setTarget(saved);
      pendingThread = "";
      return;
    }
    if (!savedHost?.online) {
      // Wait for a partial host inventory. Any explicit navigation cancels the restore.
      setTarget(null);
      state.restoreMessage = (lastTitle || "Last thread") + " is unavailable while " + (savedHost?.name || "its host") + " is offline. Select another thread or open Environments.";
      return;
    }
    selectionMessage = (lastTitle || "The previous thread") + (saved
      ? " no longer matches this view. Select a thread."
      : " was removed from the active threads. Select another thread.");
    pendingThread = rememberedThread = "";
    setTarget(null);
    state.restoreMessage = selectionMessage;
    if (state.tab === "working" && !visibleThreads().length && scopedThreads().length) state.tab = "all";
    persistNavigation();
    return;
  }
  state.restoreMessage = "";
  if (!current() || (state.tab === "attention" && !needsInput(current()))) {
    const visible = visibleThreads();
    const active = visible.filter(t => !parked(t));
    setTarget(active.find(isWorking) || active.find(t => !t.readOnly) || visible[0]);
  }
}
function openProjects() {
  const dialog = document.createElement("dialog");
  dialog.className = "project-dialog";
  dialog.setAttribute("aria-labelledby", "projects-title");
  const heading = el("h2", "", "Projects");
  heading.id = "projects-title";
  const close = btn("Close", () => dialog.close(), "pill");
  dialog.append(line("project-head", heading, close));
  const list = line("project-list scroll");
  function option(id, title, host, count, thread) {
    const b = el("button","project-option");
    b.type = "button";
    b.setAttribute("aria-pressed", String(id === state.project));
    if (thread) b.append(T3Identity.projectIcon(thread));
    b.append(line("project-desc", el("strong","",title), el("span","project-host",host)), el("span","project-count",String(count)));
    b.onclick = () => {
      dialog.close();
      updateView({project:id, projectName:id ? title : "", host:""});
    };
    list.append(b);
  }
  option("", "All projects", "All environments", state.threads.length);
  const projects = new Map();
  for (const t of state.threads) {
    const id = projectKey(t);
    if (!projects.has(id)) projects.set(id, {t,count:0});
    projects.get(id).count++;
  }
  for (const host of state.envs) {
    const onHost = [...projects.values()].filter(({t}) => t.environmentId === host.id)
      .sort((a,b) => (a.t.project || "").localeCompare(b.t.project || ""));
    if (!onHost.length) continue;
    list.append(el("h3","project-group", (host.name || host.id) + (host.online ? "" : " · Offline")));
    for (const {t,count} of onHost)
      option(projectKey(t), t.project || "No project", host.name || host.id,count,t);
  }
  dialog.append(list);
  dialog.addEventListener("close", () => { dialog.remove(); document.querySelector(".project-picker")?.focus(); }, {once:true});
  document.body.append(dialog);
  dialog.showModal();
}

// Keep focus visible for keyboard navigation without outlining the default action on touch.
window.addEventListener("pointerdown", () => document.documentElement.classList.add("panel-pointer"), {capture:true, passive:true});
window.addEventListener("keydown", () => document.documentElement.classList.remove("panel-pointer"), true);
