"use strict";

// Thread organization and lifecycle parity with T3 Code:
// - Pinned section & pin ordering (matching T3 Code Sidebar.logic pinOrderKey / pinnedAt)
// - Thread Actions sheet (Pin/Unpin, Rename, Regenerate title, Mark unread, Fork, Archive)
// - Lazy Archived shelf at the end of All threads with quick Unarchive confirmation.
const PanelLifecycle = (() => {
  const settleMs = 400;
  const pending = new Map();
  const archivedState = {
    open: false,
    loading: false,
    loaded: false,
    hostKey: "",
    threads: [],
    error: "",
    truncated: false,
    total: 0,
    generation: 0,
  };

  function isPinned(t) {
    return Boolean(t && !t.readOnly && (t.pinned || t.pinnedAt) && !PanelTriage.section(t));
  }

  // Matches T3 Code's pinned comparator (entities.ts):
  // threads with pinOrderKey first (ascending), then without (newest pinnedAt/updatedAt first).
  function comparePinned(a, b) {
    const aKey = a.pinOrderKey ?? null;
    const bKey = b.pinOrderKey ?? null;
    if (aKey !== null && bKey !== null) {
      if (aKey < bKey) return -1;
      if (aKey > bKey) return 1;
    } else if (aKey !== null) {
      return -1;
    } else if (bKey !== null) {
      return 1;
    }
    const aTime = Date.parse(a.pinnedAt || a.updatedAt || "") || 0;
    const bTime = Date.parse(b.pinnedAt || b.updatedAt || "") || 0;
    if (bTime !== aTime) return bTime - aTime;
    return String(a.id).localeCompare(String(b.id)) ||
      String(a.environmentId).localeCompare(String(b.environmentId));
  }

  // Split active threads into pinned (sorted by comparePinned) and unpinned.
  // When keepFamilies is true, descendant subagents stay attached to their pinned parent.
  function partitionPinned(threads, keepFamilies = false) {
    const pinnedRoots = threads.filter(isPinned).sort(comparePinned);
    if (!pinnedRoots.length) return { pinned: [], rest: threads };
    const pinnedRootKeys = new Set(pinnedRoots.map(key));
    if (!keepFamilies) {
      return {
        pinned: pinnedRoots,
        rest: threads.filter(t => !pinnedRootKeys.has(key(t))),
      };
    }
    const byKey = new Map(threads.map(t => [key(t), t]));
    const parentOf = t => t.readOnly && t.parentThreadId
      ? JSON.stringify([t.environmentId, t.parentThreadId]) : null;
    const belongsToPinned = new Set(pinnedRootKeys);
    for (const t of threads) {
      if (!t.readOnly) continue;
      let node = t;
      const seen = new Set();
      while (parentOf(node) && byKey.has(parentOf(node)) && !seen.has(key(node))) {
        seen.add(key(node));
        node = byKey.get(parentOf(node));
      }
      if (pinnedRootKeys.has(key(node))) belongsToPinned.add(key(t));
    }
    const pinnedChildren = threads.filter(t => t.readOnly && belongsToPinned.has(key(t)));
    return {
      pinned: [...pinnedRoots, ...pinnedChildren],
      rest: threads.filter(t => !belongsToPinned.has(key(t))),
    };
  }

  function pinnedHeading() {
    const heading = line("pinned-heading", icon("pin"), el("span", "", "Pinned"));
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "3");
    return heading;
  }

  function available(t) {
    return Boolean(t && !t.readOnly && online(t));
  }

  function control(t) {
    if (!available(t)) return null;
    const busy = pending.has(key(t));
    const b = btn(busy ? "Updating…" : "", () => open(t), "triage-chip thread-actions-chip" + (busy ? " busy" : ""), busy ? null : "more", busy);
    b.id = "thread-actions-btn";
    b.setAttribute("aria-haspopup", "dialog");
    b.setAttribute("aria-label", busy ? "Updating thread" : "Thread actions");
    b.title = "Thread actions";
    return b;
  }

  function open(t) {
    if (!available(t) || pending.has(key(t))) return;
    document.getElementById("thread-actions-sheet")?.remove();
    const wrap = el("div", "dialog-wrap");
    wrap.id = "thread-actions-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Thread actions");

    let opened = performance.now();
    const close = () => {
      wrap.remove();
      document.removeEventListener("keydown", escape, true);
    };
    const escape = event => {
      if (event.key === "Escape") close();
    };
    const guarded = fn => () => {
      if (performance.now() - opened < settleMs) return;
      fn?.();
    };
    const runAndClose = fn => guarded(() => {
      close();
      fn?.();
    });

    const threadTitle = "“" + (t.title || "Untitled thread") + "”";

    function renderMain() {
      opened = performance.now();
      wrap.replaceChildren();
      const pinned = isPinned(t);
      const grid = line("lifecycle-actions");

      const pinBtn = btn(
        pinned ? "Unpin thread" : "Pin thread",
        runAndClose(() => dispatchPin(t, !pinned)),
        "pill lifecycle-action",
        "pin",
      );
      pinBtn.dataset.action = "pin";

      const renameBtn = btn(
        "Rename thread",
        runAndClose(() => startRename(t)),
        "pill lifecycle-action",
        "rename",
      );
      renameBtn.dataset.action = "rename";

      const regenBtn = btn(
        "Regenerate title",
        runAndClose(() => dispatchRegenerate(t)),
        "pill lifecycle-action",
        "regenerate",
      );
      regenBtn.dataset.action = "regenerate";

      const unreadBtn = btn(
        "Mark unread",
        runAndClose(() => dispatchMarkUnread(t)),
        "pill lifecycle-action",
        "unread",
      );
      unreadBtn.dataset.action = "markUnread";

      const forkBtn = btn(
        "Fork thread",
        runAndClose(() => dispatchFork(t)),
        "pill lifecycle-action",
        "fork",
      );
      forkBtn.dataset.action = "fork";

      const filesBtn = btn(
        "Files & Git",
        runAndClose(() => {
          if (typeof PanelWorkspaceTools !== "undefined") PanelWorkspaceTools.openFiles(t);
        }),
        "pill lifecycle-action",
        "projects",
      );
      filesBtn.dataset.action = "workspace-tools";

      const findBtn = btn(
        "Find in thread",
        runAndClose(() => PanelSearch.openInThread(t)),
        "pill lifecycle-action",
        "search",
      );
      findBtn.dataset.action = "find";

      const archiveBtn = btn(
        "Archive thread",
        guarded(() => renderArchiveConfirm()),
        "pill lifecycle-action lifecycle-danger",
        "archive",
      );
      archiveBtn.dataset.action = "archive";

      grid.append(pinBtn, renameBtn, regenBtn, unreadBtn, forkBtn, filesBtn, findBtn);
      const cpCount = typeof PanelCheckpoints !== "undefined" ? PanelCheckpoints.count(t) : 0;
      if (cpCount > 0) {
        const checkpointsBtn = btn(
          "Checkpoints & rollback",
          runAndClose(() => PanelCheckpoints.open(t)),
          "pill lifecycle-action lifecycle-checkpoints",
          "undo",
        );
        checkpointsBtn.dataset.action = "checkpoints";
        checkpointsBtn.append(el("span", "checkpoint-action-count", String(cpCount)));
        checkpointsBtn.setAttribute("aria-label", "Checkpoints & rollback (" + cpCount + ")");
        grid.append(checkpointsBtn);
      }
      grid.append(archiveBtn);
      const cancel = btn("Cancel", runAndClose(), "pill");
      const header = line(
        "lifecycle-head",
        el("h2", "", "Thread actions"),
        el("span", "lifecycle-subtitle", t.title || "Untitled thread"),
      );
      const dialog = section(
        "dialog lifecycle-dialog",
        header,
        grid,
        line("modal-foot", cancel),
      );
      wrap.append(dialog);
      cancel.focus({ preventScroll: true });
    }

    function renderArchiveConfirm() {
      opened = performance.now();
      wrap.replaceChildren();
      const cancel = btn("Cancel", runAndClose(), "pill");
      const confirm = btn(
        "Confirm archive",
        runAndClose(() => dispatchArchive(t)),
        "pill lifecycle-danger",
        "archive",
      );
      confirm.dataset.action = "confirm-archive";
      const dialog = section(
        "dialog lifecycle-dialog",
        el("h2", "", "Archive thread"),
        el(
          "p",
          "lifecycle-note",
          threadTitle + " will move to the Archived shelf at the end of All threads. You can unarchive it there anytime.",
        ),
        line("modal-foot", cancel, confirm),
      );
      wrap.append(dialog);
      cancel.focus({ preventScroll: true });
    }

    wrap.onclick = event => {
      if (event.target === wrap) runAndClose()();
    };
    document.body.append(wrap);
    document.addEventListener("keydown", escape, true);
    renderMain();
  }

  function startRename(t) {
    if (!available(t)) return;
    openKeyboard("Rename thread", t.title || "", value => {
      state.page = "live";
      render();
      const trimmed = String(value || "").replace(/[\r\n]+/g, " ").trim();
      if (!trimmed) {
        notification("Thread title cannot be empty.", 4000, key(t));
        return;
      }
      if (trimmed === (t.title || "").trim()) return;
      dispatchRename(t, trimmed);
    });
  }

  async function withPending(t, action, fn) {
    const k = key(t);
    if (pending.has(k)) return;
    pending.set(k, action);
    if (state.page === "live") render();
    try {
      return await fn(k);
    } finally {
      pending.delete(k);
      if (state.page === "live") render();
    }
  }

  async function dispatchPin(t, pinned) {
    await withPending(t, pinned ? "pin" : "unpin", async k => {
      let message;
      try {
        const reply = await rpc("thread.pin", { ...target(t), pinned });
        if (reply?.status === "pinned") {
          const row = state.threads.find(item => key(item) === k);
          if (row) {
            row.pinned = true;
            row.pinnedAt = row.pinnedAt || new Date().toISOString();
            row.settled = false;
            row.settledAt = null;
            row.snoozedUntil = null;
          }
          message = "Thread pinned.";
        } else if (reply?.status === "unpinned") {
          const row = state.threads.find(item => key(item) === k);
          if (row) {
            row.pinned = false;
            row.pinnedAt = null;
            row.pinOrderKey = null;
          }
          message = "Thread unpinned.";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Could not update pin state.";
        } else {
          message = "Change unconfirmed. Check the thread before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, k);
      scheduleRefresh();
    });
  }

  async function dispatchRename(t, title) {
    await withPending(t, "rename", async k => {
      let message;
      try {
        const reply = await rpc("thread.rename", { ...target(t), title });
        if (reply?.status === "renamed") {
          const row = state.threads.find(item => key(item) === k);
          if (row) row.title = reply.title || title;
          if (state.selected === k) lastTitle = reply.title || title;
          message = "Thread renamed.";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Failed to rename thread.";
        } else {
          message = "Rename unconfirmed. Check the thread before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, k);
      scheduleRefresh();
    });
  }

  async function dispatchRegenerate(t) {
    await withPending(t, "regenerate", async k => {
      let message;
      try {
        const reply = await rpc("thread.rename", { ...target(t), regenerate: true });
        if (reply?.status === "regenerating") {
          const row = state.threads.find(item => key(item) === k);
          if (row && reply.title && reply.title !== row.title) {
            row.title = reply.title;
            if (state.selected === k) lastTitle = reply.title;
          }
          message = "Regenerating title…";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Failed to regenerate title.";
        } else {
          message = "Title regeneration unconfirmed. Check the thread before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, k);
      scheduleRefresh();
    });
  }

  async function dispatchMarkUnread(t) {
    await withPending(t, "markUnread", async k => {
      let message;
      try {
        const reply = await rpc("thread.markUnread", target(t));
        if (reply?.status === "unread") {
          const row = state.threads.find(item => key(item) === k);
          if (row) row.unread = true;
          PanelUnread.markUnread(row || t);
          message = "Marked unread.";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Failed to mark thread unread.";
        } else {
          message = "Mark unread unconfirmed. Check the thread before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, k);
      scheduleRefresh();
    });
  }

  async function dispatchFork(t) {
    await withPending(t, "fork", async k => {
      let message;
      let navigated = false;
      try {
        const reply = await rpc("thread.fork", { ...target(t), clientId: guid() });
        if (reply?.status === "forked" && reply.threadId) {
          completeNewThread(t.environmentId, reply.threadId, reply.thread);
          navigated = true;
          message = "Forked thread.";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Failed to fork thread.";
        } else {
          message = "Fork unconfirmed. Check the thread list before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, navigated ? state.selected : k);
      if (!navigated) scheduleRefresh();
    });
  }

  async function dispatchArchive(t) {
    await withPending(t, "archive", async k => {
      let message;
      let archived = false;
      try {
        const reply = await rpc("thread.archive", target(t));
        if (reply?.status === "archived") {
          archived = true;
          state.threads = state.threads.filter(item => key(item) !== k);
          state.histories.delete(k);
          if (state.selected === k) {
            const visible = visibleThreads();
            const active = visible.filter(item => !parked(item));
            const next = active[0] || visible[0] || null;
            setTarget(next);
            rememberedThread = next ? key(next) : "";
            persistNavigation();
            if (next) refreshDetail(next);
          }
          invalidateArchived();
          message = "Thread archived. Find it under Archived in All threads.";
        } else if (reply?.status === "rejected") {
          message = reply.error || "Failed to archive thread.";
        } else {
          message = "Archive unconfirmed. Check the thread before trying again.";
        }
      } catch (e) {
        message = err(e);
      }
      notification(message, 5000, archived ? "" : k);
      scheduleRefresh();
    });
  }

  function invalidateArchived() {
    archivedState.loaded = false;
    archivedState.error = "";
    if (archivedState.open) void loadArchived(true);
  }

  function currentArchivedHost() {
    return scopedHost() || "";
  }

  function matchingArchived() {
    return archivedState.threads.filter(t =>
      (!state.project || projectKey(t) === state.project) &&
      (!state.host || t.environmentId === state.host),
    );
  }

  async function loadArchived(force = false) {
    const host = currentArchivedHost();
    if (archivedState.loading && archivedState.hostKey === host && !force) return;
    const gen = ++archivedState.generation;
    archivedState.hostKey = host;
    archivedState.loading = true;
    archivedState.error = "";
    if (state.page === "live") render();
    try {
      const reply = await rpc("threads.archived", host ? { environmentId: host } : {});
      if (gen !== archivedState.generation) return;
      archivedState.threads = Array.isArray(reply?.threads) ? reply.threads : [];
      archivedState.total = Number.isFinite(reply?.total) ? reply.total : archivedState.threads.length;
      archivedState.truncated = reply?.truncated === true;
      const errors = Array.isArray(reply?.errors) ? reply.errors : [];
      archivedState.error = errors.length
        ? errors.map(e => (e.name ? e.name + ": " : "") + e.error).join(" · ")
        : "";
      archivedState.loaded = true;
    } catch (e) {
      if (gen !== archivedState.generation) return;
      archivedState.threads = [];
      archivedState.error = err(e);
      archivedState.loaded = false;
    } finally {
      if (gen === archivedState.generation) {
        archivedState.loading = false;
        if (state.page === "live") render();
      }
    }
  }

  function formatArchivedDate(iso) {
    const ms = Date.parse(iso || "");
    if (Number.isNaN(ms)) return "Archived";
    const d = new Date(ms);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const label = d.toLocaleDateString(undefined, sameYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" });
    return "Archived " + label;
  }

  function openUnarchiveSheet(t) {
    document.getElementById("unarchive-sheet")?.remove();
    const opened = performance.now();
    const wrap = el("div", "dialog-wrap");
    wrap.id = "unarchive-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Unarchive thread");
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
    const cancel = btn("Cancel", guarded(), "pill");
    const confirm = btn("Unarchive thread", guarded(() => dispatchUnarchive(t)), "pill primary", "archive");
    confirm.dataset.action = "confirm-unarchive";
    const note = "“" + (t.title || "Untitled thread") + "” will return to your active threads.";
    wrap.onclick = event => {
      if (event.target === wrap) guarded()();
    };
    wrap.append(section(
      "dialog lifecycle-dialog",
      el("h2", "", "Unarchive thread"),
      el("p", "lifecycle-note", note),
      line("modal-foot", cancel, confirm),
    ));
    document.body.append(wrap);
    document.addEventListener("keydown", escape, true);
    cancel.focus({ preventScroll: true });
  }

  async function dispatchUnarchive(t) {
    const k = key(t);
    if (pending.has(k)) return;
    pending.set(k, "unarchive");
    if (state.page === "live") render();
    let message;
    let unarchived = false;
    try {
      const reply = await rpc("thread.unarchive", target(t));
      if (reply?.status === "unarchived") {
        unarchived = true;
        archivedState.threads = archivedState.threads.filter(item => key(item) !== k);
        archivedState.total = Math.max(0, archivedState.total - 1);
        completeNewThread(t.environmentId, reply.threadId || t.id, reply.thread || t);
        message = "Thread unarchived.";
      } else if (reply?.status === "rejected") {
        message = reply.error || "Failed to unarchive thread.";
      } else {
        message = "Unarchive unconfirmed. Check the thread list before trying again.";
      }
    } catch (e) {
      message = err(e);
    } finally {
      pending.delete(k);
      if (state.page === "live") render();
    }
    notification(message, 5000, unarchived ? state.selected : "");
    if (!unarchived) scheduleRefresh();
  }

  function appendArchivedShelf(list) {
    if (!state.envs.length) return;
    const host = currentArchivedHost();
    if (archivedState.loaded && archivedState.hostKey !== host) {
      archivedState.loaded = false;
      if (archivedState.open && !archivedState.loading) void loadArchived(true);
    }
    const matching = matchingArchived();
    const labelText = archivedState.loaded
      ? "Archived · " + matching.length + (archivedState.truncated ? "+" : "")
      : "Archived";
    const toggle = btn(labelText, () => {
      archivedState.open = !archivedState.open;
      if (archivedState.open && !archivedState.loaded && !archivedState.loading) {
        void loadArchived();
      } else {
        render();
      }
    }, "archived-shelf-toggle");
    toggle.setAttribute("aria-expanded", String(archivedState.open));
    toggle.dataset.shelf = "archived";
    list.append(toggle);
    if (!archivedState.open) return;

    if (archivedState.loading) {
      list.append(el("div", "archived-status", "Loading archived threads…"));
      return;
    }
    if (archivedState.error && !matching.length) {
      const retry = btn("Retry", () => void loadArchived(true), "pill archived-retry", "retry");
      list.append(line("archived-status archived-error", el("span", "", archivedState.error), retry));
      return;
    }
    if (!matching.length) {
      list.append(el("div", "archived-status", "No archived threads"));
      return;
    }
    if (archivedState.error) {
      list.append(el("div", "archived-status archived-warning", archivedState.error));
    }
    for (const t of matching) {
      const b = el("button", "archived-thread-row");
      b.type = "button";
      b.dataset.archivedKey = key(t);
      const project = line(
        "row-project",
        T3Identity.projectIcon(t),
        el("span", "", t.project || "No project"),
        el("span", "row-origin", env(t)?.name || t.environmentId),
      );
      const name = el("strong", "thread-name", t.title || "Untitled thread");
      const meta = line(
        "row-metadata",
        line("row-model", T3Identity.modelIcon(t), el("span", "", t.modelLabel || t.providerLabel || "Model unknown")),
        el("span", "archived-date", formatArchivedDate(t.archivedAt || t.updatedAt)),
      );
      b.append(project, name, meta);
      b.title = ["Archived", t.title, t.project, env(t)?.name].filter(Boolean).join(" · ");
      b.onclick = () => openUnarchiveSheet(t);
      list.append(b);
    }
  }

  return {
    isPinned,
    comparePinned,
    partitionPinned,
    pinnedHeading,
    control,
    open,
    appendArchivedShelf,
    invalidateArchived,
  };
})();
