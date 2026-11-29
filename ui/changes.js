"use strict";
// Changes: a read-only review of what a thread changed, after T3's review sheet and diff panel
// (apps/mobile/src/features/review/ReviewSheet.tsx and reviewModel.ts; apps/web/src/components/DiffPanel.tsx).
// backend/changes.mjs reads T3's checkpoint patch and sends bounded files and hunks. The whole
// thread shows first; each turn that changed files can be picked on the right, as in T3's
// "Turn N" diff sections. The entry beside the title appears only when the projection reports
// changed files, and the open view reloads only when that report changes.
const PanelChanges = (() => {
  const count = new Intl.NumberFormat();
  // T3 mobile leaves larger file previews unrendered until asked (reviewModel.ts LARGE_DIFF_*).
  const largeLines = 400, largeChars = 24000;
  const statusNames = {added:"Added", deleted:"Deleted", renamed:"Renamed", copied:"Copied", modified:"Modified"};
  const statusMarks = {added:"A", deleted:"D", renamed:"R", copied:"C", modified:"M"};
  let session = null;
  let wrap = false;
  // Thread key -> the whole thread's net counts, once All turns has loaded for that revision.
  const exact = new Map();

  function summary(t) {
    const c = t && state.histories.get(key(t))?.changes;
    return c && Array.isArray(c.turns) && c.turns.length && c.latestTurnCount > 0 ? c : null;
  }
  const files = n => count.format(n) + (n === 1 ? " file" : " files");
  // T3's turn subtitle (reviewModel.ts checkpointSubtitle).
  const changed = n => count.format(n) + (n === 1 ? " file changed" : " files changed");
  function counts(additions, deletions) {
    const node = line("changes-counts", el("span", "changes-add", "+" + count.format(additions)),
      el("span", "changes-del", "−" + count.format(deletions)));
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", additions + " additions, " + deletions + " deletions");
    for (const part of node.children) part.setAttribute("aria-hidden", "true");
    return node;
  }
  function context(t) {
    return [env(t)?.name || t.environmentId, t.project, t.title].filter(Boolean).join(" / ");
  }
  function ranges(c) {
    const latest = c.latestTurnCount;
    return [
      {id:"all", label:"All turns", detail:latest === 1 ? "Turn 1" : "Turns 1–" + latest, from:0, to:latest},
      ...c.turns.map(turn => ({id:"turn:" + turn.turnCount, label:"Turn " + turn.turnCount,
        detail:changed(turn.fileCount), from:turn.turnCount - 1, to:turn.turnCount, turn})),
    ];
  }
  function rangeOf(c, id) {
    return c ? ranges(c).find(r => r.id === id) || null : null;
  }

  // The entry beside the thread title. Until All turns has loaded, its figures add up the turns'
  // own counts from the projection, where a line changed in two turns counts twice (and older
  // checkpoints may list files T3 leaves out of the patch); then it shows the net patch's counts.
  function entry(t) {
    const c = summary(t);
    if (!c) return null;
    const known = exact.get(key(t));
    const totals = known?.revision === c.revision ? known : c;
    const b = el("button", "changes-chip");
    b.type = "button";
    b.id = "changes-chip";
    b.dataset.revision = c.revision;
    b.disabled = state.busy;
    b.append(el("span", "changes-chip-label", "Changes"),
      line("changes-chip-stat", el("span", "changes-chip-files", files(totals.fileCount)), counts(totals.additions, totals.deletions)));
    b.setAttribute("aria-label", "Review changes, " + changed(totals.fileCount) + ", " + totals.additions + " additions, " + totals.deletions + " deletions");
    b.onclick = () => open(t);
    return b;
  }

  function open(t) {
    const c = summary(t);
    if (!t || !c || state.busy) return;
    const scope = key(t);
    if (session?.scope !== scope || session.revision !== c.revision)
      session = {scope, revision:c.revision, range:"all", data:null, error:"", loading:false, token:0,
        cache:new Map(), selected:null, loaded:new Map(), expanded:new Set(), fetching:"", filesTop:0, diffTop:0, diffLeft:0};
    go("changes");
    // Checkpoint diffs change only with the projection's report, which sync() follows.
    if (!session.data) load();
  }
  function close() {
    if (session) session.token++;
    if (state.page === "changes") go("live");
  }
  function redraw() {
    if (state.page === "changes") render();
  }
  function remember(data, range) {
    const s = session;
    s.data = data;
    s.cache.set(range.id, data);
    if (range.id === "all" && !data.truncated)
      exact.set(s.scope, {revision:s.revision, fileCount:data.fileCount, additions:data.additions, deletions:data.deletions});
    if (!data.files.some(f => f.path === s.selected)) {
      s.selected = data.files[0]?.path ?? null;
      s.diffTop = s.diffLeft = 0;
    }
  }
  async function load(quiet = false) {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope) return;
    const range = rangeOf(summary(t), s.range);
    if (!range) {
      s.data = null;
      s.error = "";
      s.loading = false;
      redraw();
      return;
    }
    if (!online(t)) {
      s.error = (env(t)?.name || t.environmentId) + " is offline. Reconnect to load changes.";
      redraw();
      return;
    }
    const token = ++s.token;
    s.loading = true;
    if (!quiet) redraw();
    try {
      const data = await rpc("changes", {...target(t), fromTurnCount:range.from, toTurnCount:range.to});
      if (session !== s || token !== s.token) return;
      if (s.loaded.size) s.loaded = new Map();
      s.error = "";
      remember(data, range);
    } catch (e) {
      if (session !== s || token !== s.token) return;
      s.error = err(e);
    }
    s.loading = false;
    redraw();
  }
  function pick(id) {
    const s = session;
    if (!s || s.range === id) return;
    s.range = id;
    s.error = "";
    s.loaded = new Map();
    s.expanded = new Set();
    s.filesTop = 0;
    const cached = s.cache.get(id);
    s.data = null;
    s.selected = null;
    if (cached) {
      const range = rangeOf(summary(current()), id);
      if (range) remember(cached, range);
      s.token++;
      s.loading = false;
      redraw();
      return;
    }
    load();
  }
  function selectFile(path) {
    const s = session;
    if (!s || s.selected === path) return;
    s.selected = path;
    s.diffTop = s.diffLeft = 0;
    redraw();
  }
  // A large file shown in part (or not at all) loads on its own, with a larger cap.
  async function loadFile(f) {
    const t = current();
    const s = session;
    const range = rangeOf(summary(t), s?.range);
    if (!s || !t || !range || s.fetching) return;
    s.expanded.add(f.path);
    s.fetching = f.path;
    redraw();
    try {
      const result = await rpc("changes", {...target(t), fromTurnCount:range.from, toTurnCount:range.to, path:f.path});
      // Picking another turn meanwhile drops the answer for this one.
      if (session === s && s.range === range.id && result?.file?.path === f.path) s.loaded.set(f.path, result.file);
    } catch (e) {
      if (session === s) notification(err(e), 6000, s.scope);
    } finally {
      if (session === s) s.fetching = "";
    }
    redraw();
  }

  // Called after each refresh of the selected thread's detail.
  function sync(t) {
    const c = summary(t);
    if (state.page === "live") {
      const chip = document.getElementById("changes-chip");
      if ((chip?.dataset.revision || "") !== (c?.revision || "") && !state.busy) render();
      return;
    }
    const s = session;
    if (state.page !== "changes" || !s || key(t) !== s.scope || (c?.revision || "") === s.revision) return;
    s.revision = c?.revision || "";
    s.cache.clear();
    if (c && !rangeOf(c, s.range)) {
      s.range = "all";
      s.data = null;
      s.selected = null;
    }
    load(Boolean(s.data));
  }

  function eofNote(previous) {
    // T3's notices for "\ No newline at end of file" (nativeReviewDiffAdapter.ts:488-492).
    return previous === "-" ? "Old file has no newline at end of file."
      : previous === "+" ? "New file has no newline at end of file."
        : "Old and new files have no newline at end of file.";
  }
  function codeRow(cls, gutter, text) {
    const row = el("div", "changes-row " + cls);
    const g = el("span", "changes-gutter");
    g.append(...gutter);
    row.append(g, el("span", "changes-code", text));
    return row;
  }
  function lines(f) {
    const node = el("div", "changes-lines");
    const widest = Math.max(1, ...f.hunks.map(h => Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)));
    node.style.setProperty("--digits", String(widest).length);
    for (const h of f.hunks) {
      const head = codeRow("changes-hunk", [el("span", "changes-num"), el("span", "changes-num"), el("span", "changes-sign")],
        "@@ -" + h.oldStart + "," + h.oldLines + " +" + h.newStart + "," + h.newLines + " @@" + (h.section ? " " + h.section : ""));
      node.append(head);
      let oldNo = h.oldStart, newNo = h.newStart, previous = " ";
      const long = new Set(h.long || []);
      h.lines.forEach((raw, index) => {
        const sign = raw[0];
        if (sign === "\\") {
          node.append(codeRow("changes-eof", [el("span", "changes-num"), el("span", "changes-num"), el("span", "changes-sign")], eofNote(previous)));
          return;
        }
        previous = sign;
        const kind = sign === "+" ? "add" : sign === "-" ? "del" : "ctx";
        const row = codeRow("changes-line " + kind, [
          el("span", "changes-num", kind === "add" ? "" : oldNo),
          el("span", "changes-num", kind === "del" ? "" : newNo),
          el("span", "changes-sign", kind === "ctx" ? "" : sign),
        ], raw.slice(1).replace(/\r$/, ""));
        if (long.has(index)) {
          const more = el("span", "changes-long", "…");
          more.title = "Line shortened";
          row.lastChild.append(more);
        }
        if (kind !== "add") oldNo++;
        if (kind !== "del") newNo++;
        node.append(row);
      });
    }
    return node;
  }
  function message(title, detail, ...actions) {
    const box = line("changes-message", ...(title ? [el("strong", "", title)] : []), ...(detail ? [el("span", "", detail)] : []), ...actions);
    box.setAttribute("role", "status");
    return box;
  }
  function loadButton(f, label = "Load diff") {
    const busy = session.fetching === f.path;
    const b = btn(busy ? "Loading diff…" : label, () => loadFile(f), "pill changes-load", null, Boolean(session.fetching));
    return b;
  }
  function diffBody(f, t) {
    const s = session;
    const body = el("div", "changes-diff scroll" + (wrap ? " wrap" : ""));
    body.id = "changes-diff";
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", "Diff of " + f.path);
    const shown = s.loaded.get(f.path) || f;
    if (f.binary) {
      body.append(message("Non-text file", "Diff preview is not available for this file format."));
      return body;
    }
    // Load diff renders a large file kept whole, or reads one the response shortened on its own.
    const partial = (shown.withheld || shown.cut) && !s.loaded.has(f.path);
    const large = f.lineCount > largeLines || f.charCount > largeChars;
    if (shown.withheld || (large && !s.expanded.has(f.path))) {
      const expand = partial ? loadButton(f) : btn("Load diff", () => {
        s.expanded.add(f.path);
        redraw();
      }, "pill changes-load");
      body.append(message("Large diff", large ? "Large diffs are not rendered by default." : "This diff is too large to show in full.", expand));
      return body;
    }
    if (!shown.hunks?.length) {
      body.append(message("", f.status === "renamed" ? "This file was renamed without modifications."
        : f.mode ? "File mode changed from " + f.mode[0] + " to " + f.mode[1] + "."
          : f.status === "added" ? "Empty file." : "No changes to show for this file."));
      return body;
    }
    body.append(lines(shown));
    if (shown.cut) {
      const loadedOnce = s.loaded.has(f.path);
      body.append(message("", loadedOnce ? "This diff is too large to show in full. Open Full workspace to see the rest."
        : "This diff is too large to show in full.",
        loadedOnce ? btn("Full workspace", () => workspace(t), "pill changes-load", "workspace", !online(t)) : loadButton(f)));
    }
    if (f.partial) body.append(message("", "Diff output hit the server size cap. Showing the available excerpt."));
    return body;
  }
  function fileHead(f) {
    const head = section("inset changes-head");
    const kicker = line("changes-kicker", el("span", "changes-status " + f.status, statusNames[f.status] || "Modified"));
    if (f.binary) kicker.append(el("span", "changes-tag", "Binary"));
    if (f.repository) kicker.append(el("span", "changes-tag", f.repository));
    if (!f.binary) kicker.append(counts(f.additions, f.deletions));
    const slash = f.path.lastIndexOf("/");
    const title = el("h1", "changes-path");
    title.title = f.oldPath ? f.oldPath + " → " + f.path : f.path;
    if (f.oldPath) title.append(el("span", "changes-dir", f.oldPath + " → "));
    else if (slash >= 0) title.append(el("span", "changes-dir", f.path.slice(0, slash + 1)));
    title.append(el("span", "changes-name", f.oldPath ? f.path : f.path.slice(slash + 1)));
    head.append(kicker, title);
    return head;
  }
  function fileButton(f) {
    const s = session;
    const selected = f.path === s.selected;
    const b = el("button", "changes-file" + (selected ? " selected" : ""));
    b.type = "button";
    b.dataset.path = f.path;
    b.setAttribute("aria-pressed", String(selected));
    // T3's file row label (en.json "View diff for {path}, ...").
    b.setAttribute("aria-label", "View diff for " + f.path + ", " + f.additions + (f.additions === 1 ? " addition, " : " additions, ") +
      f.deletions + (f.deletions === 1 ? " deletion" : " deletions"));
    const slash = f.path.lastIndexOf("/");
    const mark = el("span", "changes-mark " + f.status, statusMarks[f.status] || "M");
    mark.setAttribute("aria-hidden", "true");
    const text = line("changes-file-text", el("span", "changes-file-name", f.path.slice(slash + 1)),
      el("span", "changes-file-dir", f.oldPath ? "from " + f.oldPath : slash >= 0 ? f.path.slice(0, slash) : ""));
    b.append(mark, text, f.binary ? el("span", "changes-tag", "Binary") : counts(f.additions, f.deletions));
    b.onclick = () => selectFile(f.path);
    return b;
  }
  function center(t, c) {
    const s = session;
    const middle = section("cell changes-center");
    const data = s.data;
    const notes = [];
    if (data?.truncated) notes.push(["Partial diff", "Diff output hit the server size cap. Showing the available excerpt."]);
    if (s.error && data) notes.push(["Review unavailable", s.error]);
    for (const [title, text] of notes) {
      const band = line("changes-band", el("strong", "", title), el("span", "", text));
      band.setAttribute("role", "status");
      middle.append(band);
    }
    if (!c) {
      middle.append(message("No changes", "This thread has no changed files to review."));
    } else if (!data) {
      if (s.error) middle.append(message("Review unavailable", s.error, btn("Refresh diff", () => load(), "pill changes-load", "retry", !online(t))));
      else middle.append(message("", "Loading diff…"));
    } else if (!data.files.length) {
      if (data.raw) {
        middle.append(message("", "Unsupported diff format. Showing raw patch."));
        const raw = el("pre", "changes-raw scroll", data.raw);
        middle.append(raw);
      } else middle.append(message("", "No net changes in this selection."));
    } else {
      const f = data.files.find(file => file.path === s.selected) || data.files[0];
      s.selected = f.path;
      middle.append(fileHead(f), diffBody(f, t));
    }
    return middle;
  }

  function draw() {
    const t = current();
    const s = session;
    if (!t || !s || s.scope !== key(t)) {
      session = null;
      state.page = "live";
      live();
      return;
    }
    const c = summary(t);
    const data = s.data;

    const left = section("cell rail changes-rail");
    const head = line("changes-rail-head", label("Changes"));
    if (s.loading && data) head.append(el("span", "changes-updating", "Updating…"));
    else if (data) head.append(el("span", "changes-total", files(data.fileCount)), counts(data.additions, data.deletions));
    const list = line("changes-files scroll");
    list.id = "changes-files";
    list.setAttribute("aria-label", "Changed files");
    for (const f of data?.files || []) list.append(fileButton(f));
    if (data?.moreFiles) list.append(el("p", "changes-note", count.format(data.moreFiles) + " more in Full workspace"));
    left.append(head, list, el("p", "changes-context", context(t)));

    const right = section("cell actions changes-actions");
    right.append(line("changes-rail-head", label("Select diff")));
    const scopes = line("changes-scopes scroll");
    scopes.id = "changes-scopes";
    for (const range of c ? ranges(c) : []) {
      const active = range.id === s.range;
      const b = el("button", "changes-scope" + (active ? " selected" : ""));
      b.type = "button";
      b.dataset.range = range.id;
      b.setAttribute("aria-pressed", String(active));
      b.append(el("span", "changes-scope-label", range.label), el("small", "", range.detail));
      b.onclick = () => pick(range.id);
      scopes.append(b);
    }
    if (c?.moreTurns) scopes.append(el("p", "changes-note", "Earlier turns in Full workspace"));
    // T3 web's wrap toggle (DiffPanel.tsx "Enable line wrapping").
    const wrapping = btn(wrap ? "Disable line wrapping" : "Enable line wrapping", () => {
      wrap = !wrap;
      redraw();
    }, "pill changes-wrap");
    wrapping.setAttribute("aria-pressed", String(wrap));
    const footer = buttonRow(
      act("Back to thread", "back", close),
      act("Full workspace", "workspace", () => workspace(t), "", !online(t)),
    );
    footer.classList.add("rail-footer");
    right.append(scopes, wrapping, footer);

    app.append(left, center(t, c), right);
    list.scrollTop = s.filesTop;
    list.addEventListener("scroll", () => { if (session === s) s.filesTop = list.scrollTop; }, {passive:true});
    const diff = document.getElementById("changes-diff");
    if (diff) {
      diff.scrollTop = s.diffTop;
      diff.scrollLeft = s.diffLeft;
      diff.addEventListener("scroll", () => {
        if (session !== s) return;
        s.diffTop = diff.scrollTop;
        s.diffLeft = diff.scrollLeft;
      }, {passive:true});
    }
    const selected = list.querySelector(".changes-file.selected");
    if (selected && !s.filesTop) selected.scrollIntoView({block:"nearest"});
  }

  return {entry, open, close, sync, render:draw};
})();
