// Keep subagent families local to their T3 environment. Detached agents remain accessible.
function threadFamilies(threads, expanded) {
  const byKey = new Map(threads.map(t => [key(t), t]));
  const children = new Map();
  const parentOf = t => t.parentThreadId && t.readOnly
    ? JSON.stringify([t.environmentId, t.parentThreadId]) : null;
  const roots = [];
  for (const t of threads) {
    const parent = parentOf(t);
    if (byKey.has(parent) && parent !== key(t)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(t);
    } else roots.push(t);
  }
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
    result.push({thread:t, depth, children:agents.length, expanded:expanded.has(id), working:agents.length ? working(id) : 0});
    // Count the hidden branch as visited so the orphan recovery below doesn't reinsert it.
    if (expanded.has(id)) agents.forEach(child => visit(child, depth + 1));
    else agents.forEach(markHidden);
  }
  function markHidden(t) {
    const id = key(t);
    if (visited.has(id)) return;
    visited.add(id);
    (children.get(id) || []).forEach(markHidden);
  }
  roots.forEach(t => visit(t, 0));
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
  if (hasDraft(t)) project.append(el("span", "draft-indicator", "Draft"));
  project.append(el("span", "row-origin", env(t)?.name || t.environmentId));
  const model = line("row-model", T3Identity.modelIcon(t), el("span", "", t.modelLabel || t.providerLabel || "Model unknown"));
  const unread = PanelUnread.isUnread(t);
  // T3 labels a ready thread with an unseen completed run as Done.
  const chip = unread ? line("state done", dot(), el("span", "", "Done")) : statusChip(t);
  const background = backgroundBadge(t);
  const meta = line("row-metadata", model, background ? line("row-status", background, chip) : chip);
  if ((depth || t.parentThreadId) && chip.matches(".working.live")) liveSync(b).classList.add("live-agent");
  if (unread) b.classList.add("unread");
  if (state.tab === "attention" && t.updatedAt) {
    const minutes = Math.floor((Date.now() - Date.parse(t.updatedAt)) / 60000);
    if (Number.isFinite(minutes) && minutes >= 0) {
      const age = minutes < 1 ? "now" : minutes < 60 ? minutes + "m" : minutes < 1440 ? Math.floor(minutes/60) + "h" : Math.floor(minutes/1440) + "d";
      meta.append(el("span", "row-age", "Updated " + age));
    }
  }
  b.append(project, name, meta);
  b.title = [unread && "Unread", t.title, t.project, env(t)?.name, t.modelLabel].filter(Boolean).join(" · ");
  b.onclick = () => {
    selectThread(t);
    if (state.tab === "drafts") openReview(t);
  };
  if (depth) b.classList.add("child-thread");
  return b;
}
