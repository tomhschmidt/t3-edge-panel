"use strict";

// Turn checkpoints & rollback modal parity with T3 Code:
// Opened from Thread actions (⋯) when detail.checkpoints.items has ready checkpoints.
// Lists captured checkpoints newest-first and requires a two-tap confirmation with an
// explicit mode toggle ("Restore files & conversation" vs "Conversation only").
const PanelCheckpoints = (() => {
  const settleMs = 400;

  function data(t) {
    return t ? state.histories.get(key(t))?.checkpoints || null : null;
  }

  function items(t) {
    const list = data(t)?.items;
    return Array.isArray(list) ? list : [];
  }

  function count(t) {
    return items(t).length;
  }

  function isActiveRun(t) {
    if (!t) return false;
    return Boolean(isBusy(t) || data(t)?.hasActiveRun || t.state === "running" || t.state === "waiting");
  }

  function formatTime(iso) {
    const ms = Date.parse(iso || "");
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    return sameDay
      ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : d.toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function diffstat(cp) {
    const wrap = el("span", "checkpoint-diffstat");
    if (cp.fileCount > 0) {
      wrap.append(el("span", "checkpoint-files", cp.fileCount + (cp.fileCount === 1 ? " file" : " files")));
      const counts = el("span", "changes-counts");
      if (cp.additions > 0 || cp.deletions === 0) counts.append(el("span", "changes-add", "+" + cp.additions));
      if (cp.deletions > 0 || cp.additions === 0) counts.append(el("span", "changes-del", "−" + cp.deletions));
      wrap.append(counts);
    } else {
      wrap.append(el("span", "checkpoint-no-files", "No file changes"));
    }
    return wrap;
  }

  function open(t) {
    if (!t || t.readOnly || !online(t) || state.busy) return;
    document.getElementById("checkpoints-sheet")?.remove();

    const wrap = el("div", "dialog-wrap");
    wrap.id = "checkpoints-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Checkpoints & rollback");

    let opened = performance.now();
    let selected = null;
    let restoreFiles = true;
    let rollingBack = false;

    const close = () => {
      if (rollingBack) return;
      wrap.remove();
      document.removeEventListener("keydown", onKeyDown, true);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") close();
    };
    const guarded = (fn) => () => {
      if (rollingBack || performance.now() - opened < settleMs) return;
      fn?.();
    };

    async function executeRollback(cp) {
      if (rollingBack || state.busy || !online(t) || isActiveRun(t)) return;
      rollingBack = true;
      state.busy = true;
      renderConfirm();
      render();
      const k = key(t);
      try {
        const reply = await rpc("checkpoint.rollback", {
          ...target(t),
          scopeId: cp.scopeId,
          checkpointId: cp.id,
          restoreFiles,
        });
        if (reply?.status === "rolled_back") {
          rollingBack = false;
          close();
          notification(
            "Rolled back to Turn " + cp.turn + (restoreFiles ? " (files & conversation)." : " (conversation only)."),
            5000,
            k,
          );
        } else if (reply?.status === "rejected") {
          notification(reply.error || "Could not roll back to this checkpoint.", 6000, k);
        } else {
          notification("Rollback unconfirmed. Check the thread before trying again.", 6000, k);
        }
      } catch (e) {
        notification("Rollback failed. " + err(e), 6000, k);
      } finally {
        rollingBack = false;
        state.busy = false;
        await refreshDetail(t);
        render();
        if (document.body.contains(wrap)) {
          if (selected) renderConfirm();
          else renderList();
        }
        scheduleRefresh();
      }
    }

    function renderList() {
      opened = performance.now();
      selected = null;
      wrap.replaceChildren();
      const list = items(t);
      const activeRun = isActiveRun(t);
      const isOnline = online(t);

      const header = line(
        "checkpoints-head",
        line(
          "checkpoints-head-left",
          el("h2", "", "Checkpoints & rollback"),
          el("span", "checkpoints-count-pill", list.length + (list.length === 1 ? " checkpoint" : " checkpoints")),
        ),
        el("span", "checkpoints-subtitle", t.title || "Untitled thread"),
      );

      const nodes = [header];
      if (activeRun) {
        const banner = el("p", "checkpoint-banner", "Stop the active run before rolling back.");
        banner.setAttribute("role", "status");
        nodes.push(banner);
      } else if (!isOnline) {
        const banner = el("p", "checkpoint-banner", (env(t)?.name || t.environmentId) + " is offline. Reconnect to roll back.");
        banner.setAttribute("role", "status");
        nodes.push(banner);
      }

      const listNode = el("div", "checkpoint-list");
      if (!list.length) {
        listNode.append(el("p", "checkpoint-empty", "No ready checkpoints are available for this thread."));
      } else {
        for (const cp of list) {
          const row = el("button", "checkpoint-row");
          row.type = "button";
          row.dataset.checkpointId = cp.id;
          row.dataset.turn = String(cp.turn);
          const timeText = formatTime(cp.capturedAt);
          const headLine = line(
            "checkpoint-row-head",
            el("span", "checkpoint-turn", "Turn " + cp.turn),
            ...(timeText ? [el("span", "checkpoint-time", timeText)] : []),
            diffstat(cp),
          );
          const previewLine = el("span", "checkpoint-preview", cp.preview || "Captured turn checkpoint");
          const rowMain = el("div", "checkpoint-row-main");
          rowMain.append(headLine, previewLine);
          const cta = el("span", "checkpoint-row-cta");
          cta.setAttribute("aria-hidden", "true");
          cta.append(el("span", "checkpoint-restore-hint", "Review"), icon("chevronRight"));
          row.append(rowMain, cta);
          row.setAttribute(
            "aria-label",
            "Turn " + cp.turn + (cp.preview ? ": " + cp.preview : "") +
              (cp.fileCount > 0 ? ", " + cp.fileCount + (cp.fileCount === 1 ? " file changed" : " files changed") : ", no file changes"),
          );
          row.onclick = guarded(() => {
            selected = cp;
            restoreFiles = cp.fileCount > 0;
            renderConfirm();
          });
          listNode.append(row);
        }
      }
      nodes.push(listNode);

      const closeBtn = btn("Close", guarded(close), "pill");
      closeBtn.dataset.action = "close-checkpoints";
      nodes.push(line("modal-foot", closeBtn));

      wrap.append(section("dialog checkpoints-dialog", ...nodes));
      closeBtn.focus({ preventScroll: true });
    }

    function renderConfirm() {
      opened = performance.now();
      wrap.replaceChildren();
      const latest = items(t).find((c) => c.id === selected?.id) || selected;
      if (!latest) {
        renderList();
        return;
      }
      selected = latest;
      const activeRun = isActiveRun(t);
      const isOnline = online(t);
      const timeText = formatTime(latest.capturedAt);

      const summary = el("div", "checkpoint-summary");
      summary.append(
        line(
          "checkpoint-row-head",
          el("span", "checkpoint-turn", "Turn " + latest.turn),
          ...(timeText ? [el("span", "checkpoint-time", timeText)] : []),
          diffstat(latest),
        ),
        el("p", "checkpoint-summary-preview", latest.preview || "Captured turn checkpoint"),
      );

      const modes = el("div", "checkpoint-modes");
      modes.setAttribute("role", "radiogroup");
      modes.setAttribute("aria-label", "Rollback mode");

      const filesBtn = btn(
        "Restore files & conversation",
        () => {
          if (rollingBack) return;
          restoreFiles = true;
          updateModeUI();
        },
        "pill checkpoint-mode",
        null,
        rollingBack,
      );
      filesBtn.dataset.mode = "files";
      filesBtn.setAttribute("role", "radio");

      const convBtn = btn(
        "Conversation only",
        () => {
          if (rollingBack) return;
          restoreFiles = false;
          updateModeUI();
        },
        "pill checkpoint-mode",
        null,
        rollingBack,
      );
      convBtn.dataset.mode = "conversation";
      convBtn.setAttribute("role", "radio");
      modes.append(filesBtn, convBtn);

      const warning = el("p", "checkpoint-warning");
      const guardNote = el("p", "checkpoint-banner");
      guardNote.setAttribute("role", "status");
      if (activeRun) {
        guardNote.textContent = "Stop the active run before rolling back.";
        guardNote.hidden = false;
      } else if (!isOnline) {
        guardNote.textContent = (env(t)?.name || t.environmentId) + " is offline. Reconnect to roll back.";
        guardNote.hidden = false;
      } else {
        guardNote.hidden = true;
      }

      const backBtn = btn("Back", () => { if (!rollingBack) renderList(); }, "pill", null, rollingBack);
      backBtn.dataset.action = "back-checkpoints";

      const confirmBtn = btn(
        rollingBack ? "Rolling back…" : "Roll back to Turn " + latest.turn,
        guarded(() => executeRollback(latest)),
        "pill primary checkpoint-confirm",
        "undo",
        rollingBack || state.busy || !isOnline || activeRun,
      );
      confirmBtn.dataset.action = "confirm-rollback";

      function updateModeUI() {
        filesBtn.classList.toggle("selected", restoreFiles);
        filesBtn.setAttribute("aria-checked", String(restoreFiles));
        convBtn.classList.toggle("selected", !restoreFiles);
        convBtn.setAttribute("aria-checked", String(!restoreFiles));
        warning.textContent = restoreFiles
          ? "Rolling back discards all turns after Turn " + latest.turn + " and restores workspace files to this checkpoint."
          : "Rolling back discards all turns after Turn " + latest.turn + " while keeping your current workspace files.";
      }
      updateModeUI();

      wrap.append(
        section(
          "dialog checkpoints-dialog checkpoints-confirm-dialog",
          el("h2", "", "Roll back to Turn " + latest.turn),
          summary,
          modes,
          warning,
          guardNote,
          line("modal-foot", backBtn, confirmBtn),
        ),
      );
      backBtn.focus({ preventScroll: true });
    }

    wrap.onclick = (event) => {
      if (event.target === wrap) guarded(close)();
    };
    wrap.syncCheckpoints = () => {
      if (rollingBack) return;
      if (selected) renderConfirm();
      else renderList();
    };

    document.body.append(wrap);
    document.addEventListener("keydown", onKeyDown, true);
    renderList();
  }

  function sync(t) {
    document.getElementById("checkpoints-sheet")?.syncCheckpoints?.();
  }

  return { open, count, sync };
})();
