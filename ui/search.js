"use strict";

// Server-side full-text thread search (search.threads), older settled threads pagination
// (threads.olderSettled), and in-thread find bar (search.thread) for T3 Edge Panel.
const PanelSearch = (() => {
  const SEARCH_DEBOUNCE_MS = 120;
  const TRANSIENT_HIGHLIGHT_MS = 3500;

  const railState = {
    key: "",
    query: "",
    loading: false,
    matches: [],
    byKey: new Map(),
    partial: false,
    error: "",
    generation: 0,
    timer: 0,
  };

  const olderState = {
    loading: false,
    error: "",
    scopeKey: "",
  };

  const findState = {
    open: false,
    threadKey: "",
    query: "",
    loading: false,
    error: "",
    total: 0,
    matches: [],
    index: 0,
    generation: 0,
  };

  let pendingJump = null;
  let activeHighlightId = "";
  let highlightTimer = 0;

  function activeProjectId() {
    if (!state.project) return "";
    try {
      const pair = JSON.parse(state.project);
      return Array.isArray(pair) && typeof pair[1] === "string" ? pair[1] : "";
    } catch {
      return "";
    }
  }

  function clearHighlight() {
    clearTimeout(highlightTimer);
    highlightTimer = 0;
    activeHighlightId = "";
    for (const node of document.querySelectorAll("#history .find-match-active")) {
      node.classList.remove("find-match-active");
    }
  }

  function highlightText(text, query) {
    const frag = document.createDocumentFragment();
    const raw = String(text || "");
    const q = String(query || "").trim();
    if (!raw || !q) {
      frag.append(document.createTextNode(raw));
      return frag;
    }
    const lowerRaw = raw.toLowerCase();
    const lowerQ = q.toLowerCase();
    let needle = lowerRaw.includes(lowerQ) ? lowerQ : "";
    if (!needle) {
      const tokens = lowerQ.split(/\s+/).filter(tok => tok.length >= 2);
      needle = tokens.find(tok => lowerRaw.includes(tok)) || "";
    }
    if (!needle) {
      frag.append(document.createTextNode(raw));
      return frag;
    }
    let cursor = 0;
    while (cursor < raw.length) {
      const at = lowerRaw.indexOf(needle, cursor);
      if (at === -1) {
        frag.append(document.createTextNode(raw.slice(cursor)));
        break;
      }
      if (at > cursor) frag.append(document.createTextNode(raw.slice(cursor, at)));
      frag.append(el("mark", "search-hit", raw.slice(at, at + needle.length)));
      cursor = at + needle.length;
    }
    return frag;
  }

  function snippetNode(match, query) {
    const box = el("div", "search-snippet");
    if (match.source === "user") box.append(el("span", "search-snippet-role", "You: "));
    else if (match.source === "assistant") box.append(el("span", "search-snippet-role", "Agent: "));
    box.append(highlightText(match.snippet, query));
    return box;
  }

  // --- 1. Server-side full-text thread search in the rail ---

  function resetRailSearch() {
    clearTimeout(railState.timer);
    railState.timer = 0;
    railState.generation += 1;
    railState.key = "";
    railState.query = "";
    railState.loading = false;
    railState.matches = [];
    railState.byKey = new Map();
    railState.partial = false;
    railState.error = "";
  }

  function syncThreadSearch() {
    const query = state.filterOpen ? state.filter.trim().slice(0, 200) : "";
    if (query.length < 2) {
      if (railState.key || railState.loading || railState.matches.length || railState.error) {
        resetRailSearch();
      }
      return;
    }
    const hostId = scopedHost() || "";
    const projectId = activeProjectId();
    const reqKey = JSON.stringify([query, hostId, projectId]);
    if (reqKey === railState.key) return;

    clearTimeout(railState.timer);
    const gen = ++railState.generation;
    railState.key = reqKey;
    railState.query = query;
    railState.loading = true;
    railState.matches = [];
    railState.byKey = new Map();
    railState.partial = false;
    railState.error = "";

    railState.timer = setTimeout(async () => {
      railState.timer = 0;
      try {
        const res = await rpc("search.threads", {
          query,
          ...(hostId ? { environmentId: hostId } : {}),
          ...(projectId ? { projectId } : {}),
          limit: 25,
        });
        if (gen !== railState.generation || railState.key !== reqKey) return;
        const list = Array.isArray(res?.matches) ? res.matches : [];
        railState.matches = list;
        railState.byKey = new Map(
          list.map(m => [JSON.stringify([m.environmentId, m.threadId]), m]),
        );
        railState.partial = res?.partial === true;
        railState.error = "";
      } catch (e) {
        if (gen !== railState.generation || railState.key !== reqKey) return;
        railState.matches = [];
        railState.byKey = new Map();
        railState.error = err(e);
      } finally {
        if (gen === railState.generation && railState.key === reqKey) {
          railState.loading = false;
          if (state.page === "live") render();
        }
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  function hasRailResultsOrLoading() {
    if (!state.filterOpen || state.filter.trim().length < 2) return false;
    return railState.loading || railState.matches.length > 0;
  }

  function decorateRow(button, t) {
    if (!state.filterOpen || state.filter.trim().length < 2) return button;
    const match = railState.byKey.get(key(t));
    if (!match) return button;
    if (match.snippet) {
      button.classList.add("has-search-snippet");
      button.append(snippetNode(match, railState.query));
    }
    if (match.messageId) {
      const originalClick = button.onclick;
      button.onclick = () => {
        pendingJump = { threadKey: key(t), messageId: String(match.messageId), transient: true };
        originalClick?.();
        if (state.histories.get(key(t))?.messages?.length) consumePendingJump(key(t));
      };
    }
    return button;
  }

  function openMatch(match) {
    if (!match?.environmentId || !match?.threadId) return;
    const k = JSON.stringify([match.environmentId, match.threadId]);
    let row = state.threads.find(t => key(t) === k);
    if (!row) {
      const candidate =
        match.thread &&
        match.thread.environmentId === match.environmentId &&
        match.thread.id === match.threadId
          ? match.thread
          : {
              id: match.threadId,
              environmentId: match.environmentId,
              title: match.title || "Untitled thread",
              project: match.project ?? null,
              projectId: match.projectId ?? null,
              state: "idle",
              updatedAt: match.messageCreatedAt || new Date().toISOString(),
            };
      row = candidate;
      state.threads.push(row);
    }
    if (typeof matchesTab === "function" && !matchesTab(row)) {
      state.tab = "all";
      state.tabExplicit = true;
    }
    if (match.messageId) {
      pendingJump = { threadKey: k, messageId: String(match.messageId), transient: true };
    } else {
      pendingJump = null;
    }
    selectThread(row);
    if (pendingJump && state.histories.get(k)?.messages?.length) {
      consumePendingJump(k);
    }
  }

  function appendMessageMatches(list, visibleThreadsList) {
    if (!state.filterOpen || state.filter.trim().length < 2) return;
    const visibleKeys = new Set((visibleThreadsList || []).map(t => key(t)));
    const extra = railState.matches.filter(
      m => !visibleKeys.has(JSON.stringify([m.environmentId, m.threadId])),
    );

    if (railState.loading && !extra.length) {
      list.append(el("div", "search-status", "Searching messages…"));
      return;
    }
    if (railState.error && !extra.length && !visibleKeys.size) {
      list.append(el("div", "search-status search-error", railState.error));
      return;
    }
    if (!extra.length) return;

    const heading = line(
      "search-section-heading",
      icon("search"),
      el("span", "", "Message matches · " + extra.length),
      ...(railState.partial ? [el("span", "search-partial-badge", "Partial")] : []),
    );
    heading.id = "search-message-matches";
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "3");
    list.append(heading);

    for (const m of extra) {
      const mk = JSON.stringify([m.environmentId, m.threadId]);
      const b = el("button", "search-match-row" + (mk === state.selected ? " selected" : ""));
      b.type = "button";
      b.dataset.matchThreadKey = mk;
      if (m.messageId) b.dataset.matchMessageId = String(m.messageId);
      b.setAttribute("aria-pressed", String(mk === state.selected));

      const iconSource = m.thread || {
        environmentId: m.environmentId,
        project: m.project,
        projectId: m.projectId,
      };
      const project = line(
        "row-project",
        T3Identity.projectIcon(iconSource),
        el("span", "", m.project || "No project"),
        ...(m.thread?.settled ? [el("span", "search-settled-tag", "Settled")] : []),
        el("span", "row-origin", m.environmentName || m.environmentId),
      );
      const title = el("strong", "thread-name", m.title || "Untitled thread");
      b.append(project, title);
      if (m.snippet) {
        b.append(snippetNode(m, railState.query));
      } else if (m.thread?.settled) {
        b.append(el("div", "search-snippet search-snippet-muted", "Older settled thread"));
      }
      b.title = [m.title, m.project, m.environmentName, m.snippet].filter(Boolean).join(" · ");
      b.onclick = () => openMatch(m);
      list.append(b);
    }
  }

  // --- 2. Older settled threads pagination inside Settled shelf ---

  function olderSettledRemaining() {
    const hostId = scopedHost() || "";
    const targets = hostId
      ? state.envs.filter(e => e.id === hostId && e.online)
      : state.envs.filter(e => e.online);
    return targets.reduce((sum, e) => sum + (Number.isFinite(e.olderSettledCount) && e.olderSettledCount > 0 ? e.olderSettledCount : 0), 0);
  }

  async function loadOlderSettled(hostId, projectId) {
    if (olderState.loading) return;
    olderState.loading = true;
    olderState.error = "";
    if (state.page === "live") render();
    try {
      const reply = await rpc("threads.olderSettled", {
        ...(hostId ? { environmentId: hostId } : {}),
        ...(projectId ? { projectId } : {}),
        limit: 25,
      });
      olderState.loading = false;
      olderState.error = "";
      await refresh();
      if (reply?.loaded > 0) {
        notification(
          "Loaded " + reply.loaded + " older settled " + (reply.loaded === 1 ? "thread." : "threads."),
          3500,
        );
      }
    } catch (e) {
      olderState.loading = false;
      olderState.error = err(e);
    } finally {
      if (state.page === "live") render();
    }
  }

  function appendOlderSettledControl(list) {
    const remaining = olderSettledRemaining();
    const hostId = scopedHost() || "";
    const projectId = activeProjectId();
    const scopeKey = JSON.stringify([hostId, projectId]);
    if (olderState.scopeKey !== scopeKey) {
      olderState.scopeKey = scopeKey;
      olderState.error = "";
    }
    if (remaining <= 0 && !olderState.loading && !olderState.error) return;

    if (olderState.error) {
      list.append(el("div", "older-settled-error", olderState.error));
    }
    const labelText = olderState.loading
      ? "Loading older settled…"
      : olderState.error
        ? "Retry older settled"
        : remaining > 0
          ? "Load older settled threads (" + remaining + ")"
          : "Load older settled threads";
    const button = btn(
      labelText,
      () => void loadOlderSettled(hostId, projectId),
      "pill older-settled-btn",
      olderState.error ? "retry" : null,
      olderState.loading,
    );
    button.id = "load-older-settled";
    list.append(button);
  }

  // --- 3. In-thread find bar ---

  function jumpToMessage(messageId, transient = false) {
    const scroller = document.getElementById("history");
    if (!scroller || !messageId) return false;
    const targetId = String(messageId);
    // Record target before jumping so renders deferred by touch-scroll.js still apply
    // .find-match-active in syncHighlight() once the target page mounts.
    clearHighlight();
    activeHighlightId = targetId;
    if (transient) {
      highlightTimer = setTimeout(() => {
        highlightTimer = 0;
        if (activeHighlightId === targetId) clearHighlight();
      }, TRANSIENT_HIGHLIGHT_MS);
    }
    const node = typeof scroller.jumpToMessage === "function"
      ? scroller.jumpToMessage(targetId)
      : scroller.querySelector('[data-message-id="' + CSS.escape(targetId) + '"]');
    if (node) {
      node.classList.add("find-match-active");
      return true;
    }
    if (!scroller.pageRequest) {
      clearHighlight();
      return false;
    }
    return true;
  }

  function consumePendingJump(threadKey) {
    if (!pendingJump || pendingJump.threadKey !== threadKey) return;
    if (state.page !== "live" || state.selected !== threadKey) return;
    const detail = state.histories.get(threadKey);
    if (!detail?.messages?.length) return;
    const targetId = pendingJump.messageId;
    const transient = pendingJump.transient !== false;
    if (!detail.messages.some(m => m && m.id != null && String(m.id) === targetId)) {
      pendingJump = null;
      return;
    }
    pendingJump = null;
    jumpToMessage(targetId, transient);
  }

  function onThreadChanged(nextKey) {
    if (findState.open && findState.threadKey !== nextKey) {
      findState.open = false;
      findState.threadKey = "";
      findState.query = "";
      findState.loading = false;
      findState.error = "";
      findState.total = 0;
      findState.matches = [];
      findState.index = 0;
      findState.generation += 1;
      clearHighlight();
    }
    if (pendingJump && pendingJump.threadKey !== nextKey) {
      pendingJump = null;
    }
  }

  function openInThread(t) {
    if (!t) return;
    const k = key(t);
    if (findState.threadKey !== k) {
      findState.query = "";
      findState.error = "";
      findState.total = 0;
      findState.matches = [];
      findState.index = 0;
      findState.loading = false;
      findState.generation += 1;
      clearHighlight();
    }
    findState.open = true;
    findState.threadKey = k;
    render();
    document.getElementById("find-query-btn")?.focus({ preventScroll: true });
  }

  function closeInThread() {
    if (!findState.open) return;
    findState.open = false;
    findState.loading = false;
    findState.generation += 1;
    clearHighlight();
    render();
  }

  function focusMatch(index) {
    const match = findState.matches[index];
    const targetId = match?.messageId || match?.entryId;
    if (!targetId) return;
    jumpToMessage(targetId, false);
  }

  async function setInThreadQuery(t, rawQuery) {
    if (!t) return;
    const k = key(t);
    const query = String(rawQuery || "").trim().slice(0, 200);
    findState.open = true;
    findState.threadKey = k;
    findState.query = query;
    findState.error = "";
    findState.index = 0;

    if (!query) {
      findState.loading = false;
      findState.matches = [];
      findState.total = 0;
      findState.generation += 1;
      clearHighlight();
      render();
      return;
    }

    const gen = ++findState.generation;
    findState.loading = true;
    findState.matches = [];
    findState.total = 0;
    render();

    try {
      const res = await rpc("search.thread", { ...target(t), query });
      if (gen !== findState.generation || !findState.open || findState.threadKey !== k) return;
      findState.loading = false;
      findState.matches = Array.isArray(res?.matches) ? res.matches : [];
      findState.total = Number.isSafeInteger(res?.total) ? res.total : findState.matches.length;
      findState.index = 0;
      findState.error = "";
      render();
      if (findState.matches.length > 0) focusMatch(0);
      else clearHighlight();
    } catch (e) {
      if (gen !== findState.generation || !findState.open || findState.threadKey !== k) return;
      findState.loading = false;
      findState.matches = [];
      findState.total = 0;
      findState.error = err(e);
      clearHighlight();
      render();
    }
  }

  function stepFind(delta) {
    if (!findState.open || findState.loading || !findState.matches.length) return;
    const n = findState.matches.length;
    findState.index = ((findState.index + delta) % n + n) % n;
    render();
    focusMatch(findState.index);
  }

  function placeFindBar(conv, t) {
    const existing = conv.querySelector("#thread-find-bar");
    if (!findState.open || !t || findState.threadKey !== key(t)) {
      existing?.remove();
      return;
    }

    const bar = el("div", "inset thread-find-bar");
    bar.id = "thread-find-bar";
    bar.setAttribute("role", "search");
    bar.setAttribute("aria-label", "Find in thread");

    const queryBtn = btn(
      findState.query || "Find in thread…",
      () =>
        openKeyboard("Find in thread", findState.query, value => {
          state.page = "live";
          void setInThreadQuery(t, value);
        }),
      "pill find-query-btn" + (findState.query ? " has-query" : ""),
      "search",
    );
    queryBtn.id = "find-query-btn";
    queryBtn.setAttribute("aria-label", findState.query ? "Find query: " + findState.query : "Enter search text");

    const countText = findState.loading
      ? "Searching…"
      : findState.error
        ? findState.error
        : !findState.query
          ? ""
          : findState.matches.length
            ? (findState.index + 1) + " of " + findState.total
            : "No matches";
    const counter = el(
      "span",
      "find-match-count" + (findState.error ? " find-error" : ""),
      countText,
    );
    counter.id = "find-match-count";
    counter.setAttribute("role", "status");

    const disabledNav = findState.loading || findState.matches.length === 0;
    const prevBtn = btn("‹", () => stepFind(-1), "pill find-step-btn", null, disabledNav);
    prevBtn.id = "find-prev-btn";
    prevBtn.setAttribute("aria-label", "Previous match");

    const nextBtn = btn("›", () => stepFind(1), "pill find-step-btn", null, disabledNav);
    nextBtn.id = "find-next-btn";
    nextBtn.setAttribute("aria-label", "Next match");

    const closeBtn = btn("", closeInThread, "pill find-close-btn", "no");
    closeBtn.id = "find-close-btn";
    closeBtn.setAttribute("aria-label", "Close find");

    bar.append(queryBtn, counter, prevBtn, nextBtn, closeBtn);
    if (existing) {
      existing.replaceWith(bar);
    } else {
      const timeline = conv.querySelector("#history");
      conv.insertBefore(bar, timeline || null);
    }
  }

  function syncHighlight() {
    const scroller = document.getElementById("history");
    if (!scroller) return;
    for (const node of scroller.querySelectorAll(".find-match-active")) {
      if (!activeHighlightId || node.dataset.messageId !== activeHighlightId) {
        node.classList.remove("find-match-active");
      }
    }
    if (!activeHighlightId) return;
    const node = scroller.querySelector('[data-message-id="' + CSS.escape(activeHighlightId) + '"]');
    if (node && !node.classList.contains("find-match-active")) {
      node.classList.add("find-match-active");
    }
  }

  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !findState.open || state.page !== "live") return;
    if (document.querySelector(".dialog-wrap, dialog[open]")) return;
    event.preventDefault();
    closeInThread();
  });

  return {
    syncThreadSearch,
    hasRailResultsOrLoading,
    decorateRow,
    appendMessageMatches,
    olderSettledRemaining,
    appendOlderSettledControl,
    openInThread,
    closeInThread,
    setInThreadQuery,
    stepFind,
    placeFindBar,
    onThreadChanged,
    consumePendingJump,
    syncHighlight,
  };
})();
