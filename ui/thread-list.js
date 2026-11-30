// Keep subagent families local to their T3 environment. Detached agents remain accessible.
// As in T3's thread view (ThreadRelationshipsControl.tsx:640-668), a family lists its active
// subagents and files finished ones under a collapsed "previous" group; the count covers active
// subagents only. T3's own lists never show subagents (contracts orchestrationV2.ts:203), so a
// finished subagent whose parent is not listed is left out instead of surfacing as a detached row.
function previousKey(id) { return id + "#previous"; }
function threadFamilies(threads, expanded, selected = "") {
  const byKey = new Map(threads.map(t => [key(t), t]));
  const children = new Map();
  const parentOf = t => t.parentThreadId && t.readOnly
    ? JSON.stringify([t.environmentId, t.parentThreadId]) : null;
  const roots = [], dropped = [];
  for (const t of threads) {
    const parent = parentOf(t);
    if (byKey.has(parent) && parent !== key(t)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(t);
    } else if (t.readOnly && t.state === "finished" && key(t) !== selected) dropped.push(t);
    else roots.push(t);
  }
  const finished = t => t.state === "finished";
  const result = [], visited = new Set();
  // Running or waiting subagents anywhere below a row, for its animated agent badge.
  function working(id, seen = new Set([id])) {
    let count = 0;
    for (const child of children.get(id) || []) {
      const childId = key(child);
      if (seen.has(childId)) continue;
      seen.add(childId);
      if (online(child) && ["running", "waiting"].includes(child.state)) count++;
      count += working(childId, seen);
    }
    return count;
  }
  function visit(t, depth) {
    const id = key(t);
    if (visited.has(id)) return;
    visited.add(id);
    const agents = children.get(id) || [];
    const active = agents.filter(child => !finished(child));
    const previous = agents.filter(finished);
    result.push({thread:t, depth, children:active.length, previous:previous.length, expanded:expanded.has(id),
      working:agents.length ? working(id) : 0});
    // Count the hidden branch as visited so the orphan recovery below doesn't reinsert it.
    if (!expanded.has(id)) return agents.forEach(markHidden);
    active.forEach(child => visit(child, depth + 1));
    if (!previous.length) return;
    const open = expanded.has(previousKey(id));
    result.push({previousOf:t, key:previousKey(id), depth:depth + 1, count:previous.length, expanded:open});
    if (open) previous.forEach(child => visit(child, depth + 1));
    else previous.forEach(markHidden);
  }
  function markHidden(t) {
    const id = key(t);
    if (visited.has(id)) return;
    visited.add(id);
    (children.get(id) || []).forEach(markHidden);
  }
  roots.forEach(t => visit(t, 0));
  dropped.forEach(markHidden);
  threads.forEach(t => { if (!visited.has(key(t))) visit(t, 0); });
  return result;
}

function hasDraft(t) {
  const d = loadDraft(key(t));
  return Boolean(d.text.trim() || d.uncertain);
}

function threadButton(t, depth) {
  const b = el("button", "thread-row" + (key(t) === state.selected ? " selected" : ""));
  b.type = "button";
  b.dataset.threadKey = key(t);
  b.setAttribute("aria-pressed", String(key(t) === state.selected));
  const name = el("strong", "thread-name", t.title || "Untitled thread");
  const project = line("row-project", T3Identity.projectIcon(t), el("span", "", t.project || "No project"));
  const pinned = typeof PanelLifecycle !== "undefined" && PanelLifecycle.isPinned(t);
  if (pinned) {
    const pin = el("span", "pin-indicator");
    pin.append(icon("pin"));
    pin.title = "Pinned";
    pin.setAttribute("aria-label", "Pinned");
    project.append(pin);
  }
  if (hasDraft(t)) project.append(el("span", "draft-indicator", "Draft"));
  project.append(el("span", "row-origin", env(t)?.name || t.environmentId));
  const model = line("row-model", T3Identity.modelIcon(t), el("span", "", t.modelLabel || t.providerLabel || "Model unknown"));
  const unread = PanelUnread.isUnread(t);
  // T3 labels a ready thread with an unseen completed run as Done.
  // T3's Limited and Failed states take a ready row's place (limit-recovery.js).
  const chip = unread ? line("state done", dot(), el("span", "", "Done")) : PanelLimitRecovery.chip(t) || statusChip(t);
  const background = backgroundBadge(t);
  const prPill = PanelPullRequests.rowBadge(t);
  const statusItems = [prPill, background, chip].filter(Boolean);
  const meta = line("row-metadata", model, statusItems.length > 1 ? line("row-status", ...statusItems) : chip);
  if ((depth || t.parentThreadId) && chip.matches(".working.live")) liveSync(b).classList.add("live-agent");
  if (unread) b.classList.add("unread");
  if (pinned) b.classList.add("pinned");
  if (state.tab === "attention" && t.updatedAt) {
    const minutes = Math.floor((Date.now() - Date.parse(t.updatedAt)) / 60000);
    if (Number.isFinite(minutes) && minutes >= 0) {
      const age = minutes < 1 ? "now" : minutes < 60 ? minutes + "m" : minutes < 1440 ? Math.floor(minutes/60) + "h" : Math.floor(minutes/1440) + "d";
      meta.append(el("span", "row-age", "Updated " + age));
    }
  }
  b.append(project, name, meta);
  b.title = [pinned && "Pinned", unread && "Unread", t.title, t.project, env(t)?.name, t.modelLabel].filter(Boolean).join(" · ");
  b.onclick = () => {
    selectThread(t);
    if (state.tab === "drafts") openReview(t);
  };
  if (depth) b.classList.add("child-thread");
  return b;
}
