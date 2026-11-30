"use strict";
// Queued replies on a busy thread: anyone's queued message, removable or editable before it starts.
// T3 addresses both commands by the queued run id. An edit reuses the review screen with its own
// in-memory text, so the thread's saved draft and its send identity are never touched.
const QueuedReplies = (() => {
  const senders = {panel:"Queued from this panel", user:"Queued in T3", agent:"Queued by an agent",
    scheduled:"Scheduled task", guest:"Queued by a guest"};
  function items(t) {
    return t ? state.histories.get(key(t))?.queued || [] : [];
  }
  function editing(k = state.selected) {
    const q = state.queuedEdit;
    return q && q.key === k ? q : null;
  }
  function draftFor(k) {
    return editing(k) || loadDraft(k);
  }
  function stopEditing() {
    if (!state.queuedEdit) return;
    state.queuedEdit = null;
    state.undo = [];
    state.caret = null;
  }
  function position(item, all) {
    const at = all.findIndex(v => v.runId === item.runId);
    return "Queued reply " + (at + 1) + " of " + all.length + " · not sent";
  }
  function beginEdit(t, item) {
    if (!t || state.busy || state.voice || !online(t) || t.readOnly || !item.editable) return;
    state.queuedEdit = {key:key(t), runId:item.runId, messageId:item.messageId, baseText:item.text,
      text:item.text, editId:guid(), uncertain:false, clientId:null};
    state.undo = [];
    state.caret = [item.text.length, item.text.length];
    go("review");
  }
  // T3's web client keeps a changed edit as the thread's draft when that draft is empty, and
  // otherwise drops it so it never overwrites other work (resolveQueuedEditExit).
  function leftQueue(t, q, reason) {
    stopEditing();
    const changed = q.text !== q.baseText && q.text.trim();
    const d = loadDraft(q.key);
    if (!changed) {
      notification(reason || "This reply already left the queue.", 6000);
      go("live");
    } else if (!d.text && !d.uncertain) {
      d.text = q.text;
      d.clientId = null;
      d.messageId = null;
      persist(q.key);
      notification((reason || "This reply already left the queue.") + " Your edit is now a draft.", 6000);
      go("review");
    } else {
      notification((reason || "This reply already left the queue.") + " Your edit was discarded; this thread already has a draft.", 7000);
      go("live");
    }
  }
  async function save(t) {
    const q = editing();
    if (!q || !t || key(t) !== q.key || state.busy || !online(t) || !q.text.trim()) return;
    const text = q.text;
    state.busy = true;
    render();
    try {
      const r = await rpc("queued.edit", {...target(t), runId:q.runId, editId:q.editId, baseText:q.baseText, text});
      if (r?.status === "saved" || r?.status === "accepted") {
        stopEditing();
        go("live");
        notification("Queued reply updated.");
      } else if (r?.status === "changed") {
        const latest = String(r.text ?? "");
        modal("Changed elsewhere", "This queued reply now reads: " + latest, [
          ["Keep my edit", () => { q.baseText = latest; q.editId = guid(); render(); }],
          ["Use latest", () => { q.baseText = q.text = latest; q.editId = guid(); state.undo = []; render(); }, true],
        ]);
      } else if (["started", "missing", "cancelled"].includes(r?.status)) {
        leftQueue(t, q, r.error);
      } else {
        notification("Save unconfirmed. Check the queued reply before saving again.", 6000);
      }
    } catch (e) {
      notification("Save unconfirmed. " + err(e), 6000);
    } finally {
      state.busy = false;
      render();
      refreshDetail(t);
    }
  }
  async function remove(t, item) {
    if (!t || state.busy || !online(t)) return;
    state.busy = true;
    render();
    try {
      const r = await rpc("queued.cancel", {...target(t), runId:item.runId, messageId:item.messageId});
      if (r?.status === "cancelled" || r?.status === "accepted") notification("Removed from queue.", 4000, key(t));
      else if (r?.error) notification(r.error, 6000, key(t));
      else notification("Removal unconfirmed. Check the thread before trying again.", 6000, key(t));
    } catch (e) {
      notification("Removal unconfirmed. " + err(e), 6000, key(t));
    } finally {
      state.busy = false;
      await refreshDetail(t);
      render();
      scheduleRefresh();
    }
  }
  // Resume queue releases every held reply (queue.resume), as in T3 mobile's queue sheet.
  async function resumeQueue(t) {
    if (!t || state.busy || !online(t)) return;
    state.busy = true;
    render();
    document.getElementById("queued-inspector")?.checkQueue();
    try {
      const r = await rpc("queued.resume", target(t));
      if (r?.status === "resumed" || r?.status === "accepted") notification("Queue resumed.", 4000, key(t));
      else notification("Resume unconfirmed. Check the thread before trying again.", 6000, key(t));
    } catch (e) {
      notification(err(e), 7000, key(t));
    } finally {
      state.busy = false;
      await refreshDetail(t);
      render();
      document.getElementById("queued-inspector")?.checkQueue();
      scheduleRefresh();
    }
  }
  // T3's Send now: start a turn when nothing runs, otherwise steer into the run the user saw.
  const sendPrompts = {
    start: "Start a turn with this reply now?",
    steer: "Send this reply into the current turn now?",
    "skip-compaction": "Skip compaction and send this reply now?",
    "command-first": "Move this command to the front of the queue?",
  };
  async function sendNow(t, item) {
    if (!t || state.busy || !online(t) || !item.sendMode) return;
    state.busy = true;
    render();
    try {
      const r = await rpc("queued.sendNow", {...target(t), runId:item.runId, messageId:item.messageId,
        expectedRunId:item.targetRunId ?? null});
      const done = {
        sent: "Started a turn with the queued reply.",
        steered: "Sent into the current turn.",
        waiting: "The reply goes into the turn once it is running.",
        accepted: item.sendMode === "command-first" ? "Moved to the front of the queue." : "Send now requested.",
        started: "This reply already started.",
      }[r?.status];
      notification(done || r?.error || "Send unconfirmed. Check the thread before trying again.", done ? 4000 : 6000, key(t));
    } catch (e) {
      notification(err(e), 7000, key(t));
    } finally {
      state.busy = false;
      await refreshDetail(t);
      render();
      scheduleRefresh();
    }
  }
  async function reorder(t, item, direction) {
    const pending = items(t);
    const at = pending.findIndex(v => v.runId === item.runId);
    if (!t || state.busy || !online(t) || t.readOnly || at < 0) return;
    if (direction < 0 && at <= 0) return;
    if (direction > 0 && at >= pending.length - 1) return;
    const beforeRunId = direction < 0
      ? pending[at - 1].runId
      : (at + 2 < pending.length ? pending[at + 2].runId : null);
    state.busy = true;
    render();
    document.getElementById("queued-inspector")?.checkQueue();
    try {
      const r = await rpc("queued.reorder", { ...target(t), runId: item.runId, beforeRunId });
      if (r?.status === "reordered") {
        const detail = state.histories.get(key(t));
        if (detail && Array.isArray(r.queued)) detail.queued = r.queued;
        notification(direction < 0 ? "Moved up in queue." : "Moved down in queue.", 3500, key(t));
      } else if (r?.error) {
        notification(r.error, 6000, key(t));
      } else {
        notification("Reorder unconfirmed. Check the queue before trying again.", 6000, key(t));
      }
    } catch (e) {
      notification("Reorder unconfirmed. " + err(e), 6000, key(t));
    } finally {
      state.busy = false;
      await refreshDetail(t);
      render();
      document.getElementById("queued-inspector")?.checkQueue();
      scheduleRefresh();
    }
  }
  function inspect(t, runId) {
    const all = items(t);
    let item = all.find(v => v.runId === runId) || all[0];
    if (!item || state.busy) return;
    const dialog = el("dialog", "approval-dialog queued-dialog");
    dialog.id = "queued-inspector";
    const head = el("h2", "", "Queued reply");
    head.id = "queued-title";
    dialog.setAttribute("aria-labelledby", head.id);
    const moveUp = btn("↑", () => reorder(t, item, -1), "pill queued-move");
    moveUp.setAttribute("aria-label", "Move up");
    moveUp.title = "Move up";
    moveUp.dataset.action = "move-up";
    const moveDown = btn("↓", () => reorder(t, item, 1), "pill queued-move");
    moveDown.setAttribute("aria-label", "Move down");
    moveDown.title = "Move down";
    moveDown.dataset.action = "move-down";
    const reorderControls = line("queued-reorder", moveUp, moveDown);
    const headRow = line("queued-head-row", head, reorderControls);
    const kicker = el("span", "approval-kicker queued-kicker");
    const scope = line("approval-scope", kicker, el("span", "", [env(t)?.name || t.environmentId, t.project, t.title].filter(Boolean).join(" / ")));
    const previous = btn("‹", () => step(-1), "approval-step");
    const next = btn("›", () => step(1), "approval-step");
    previous.setAttribute("aria-label", "Previous queued reply");
    next.setAttribute("aria-label", "Next queued reply");
    const pager = line("approval-pagination", previous, next);
    scope.prepend(pager);
    const from = el("p", "queued-from");
    const body = el("pre", "approval-body queued-body");
    body.tabIndex = 0;
    const note = el("p", "approval-offline");
    note.setAttribute("role", "status");
    const controls = line("approval-controls");
    const back = btn("Back", () => dialog.close());
    back.autofocus = true;
    const removeButton = btn("Remove from queue", () => confirmRemove(), "pill approval-decision approval-deny", "no");
    const editButton = btn("Edit", () => { dialog.close(); beginEdit(t, item); }, "pill primary approval-decision", "keyboard");
    const keep = btn("Keep queued", () => show(), "pill");
    const confirm = btn("Remove", () => { dialog.close(); remove(t, item); }, "pill approval-decision approval-deny", "no");
    const sendButton = btn("Send now", () => confirmSend(), "pill approval-decision queued-send", "send");
    const confirmSendButton = btn("Send now", () => { dialog.close(); sendNow(t, item); }, "pill primary approval-decision", "send");
    // After Stop, T3 holds the queue: nothing starts until it is resumed.
    const holdText = el("span", "queued-hold-text");
    const resumeButton = btn("Resume queue", () => resumeQueue(t), "pill approval-decision queued-resume", "retry");
    const hold = line("queued-hold", holdText, resumeButton);
    hold.setAttribute("role", "status");
    function step(direction) {
      const pending = items(t);
      const at = pending.findIndex(v => v.runId === item.runId);
      if (at >= 0 && pending[at + direction]) { item = pending[at + direction]; show(); }
    }
    function show() {
      const pending = items(t);
      const at = pending.findIndex(v => v.runId === item.runId);
      kicker.textContent = position(item, pending);
      pager.hidden = pending.length < 2;
      previous.disabled = at <= 0;
      next.disabled = at === pending.length - 1;
      from.textContent = senders[item.from] || "Queued";
      body.textContent = item.text;
      const offline = !online(t);
      const canReorder = pending.length >= 2 && !t.readOnly;
      reorderControls.hidden = !canReorder;
      moveUp.disabled = offline || state.busy || at <= 0;
      moveDown.disabled = offline || state.busy || at === pending.length - 1;
      note.hidden = !offline && item.editable;
      note.textContent = offline ? (env(t)?.name || t.environmentId) + " is offline. Reconnect to change the queue."
        : item.from === "guest" ? "A guest’s reply can be removed but not rewritten."
          : "Edit this reply in Full workspace.";
      removeButton.disabled = offline;
      editButton.disabled = offline || !item.editable;
      editButton.setAttribute("aria-label", "Edit queued reply " + (at + 1));
      removeButton.setAttribute("aria-label", "Remove queued reply " + (at + 1) + " from queue");
      head.textContent = item.attachments ? "Queued reply · " + item.attachments + (item.attachments === 1 ? " attachment" : " attachments") : "Queued reply";
      const held = pending.some(v => v.held);
      hold.hidden = !held;
      holdText.textContent = state.busy && held ? "Resuming the queue…" : "Queue paused. Nothing starts until you resume it.";
      resumeButton.disabled = offline || state.busy;
      removeButton.disabled ||= state.busy;
      editButton.disabled ||= state.busy;
      sendButton.disabled = offline || state.busy;
      sendButton.setAttribute("aria-label", "Send now, queued reply " + (at + 1));
      controls.replaceChildren(back, removeButton, editButton, ...(item.sendMode ? [sendButton] : []));
    }
    function confirmSend() {
      if (!online(t) || !item.sendMode) return;
      moveUp.disabled = true;
      moveDown.disabled = true;
      note.hidden = false;
      note.textContent = sendPrompts[item.sendMode] +
        (item.sendMode === "start" && items(t).some(v => v.held) ? " The rest of the queue resumes after it." : "");
      controls.replaceChildren(keep, confirmSendButton);
      keep.focus({preventScroll:true});
    }
    // A second, separate tap keeps a mis-touch on the EDGE from discarding a reply.
    function confirmRemove() {
      if (!online(t)) return;
      moveUp.disabled = true;
      moveDown.disabled = true;
      note.hidden = false;
      note.textContent = "Remove this reply from the queue? It will not be sent.";
      controls.replaceChildren(keep, confirm);
      keep.focus({preventScroll:true});
    }
    dialog.append(scope, headRow, hold, from, body, note, controls);
    dialog.addEventListener("close", () => dialog.remove(), {once:true});
    dialog.checkQueue = () => {
      const pending = items(t);
      const latest = pending.find(v => v.runId === item.runId);
      if (state.page !== "live" || key(t) !== state.selected || !latest) {
        dialog.close();
        if (!latest) notification("That queued reply already left the queue.", 4000, key(t));
        return;
      }
      const confirming = controls.contains(confirm) || controls.contains(confirmSendButton);
      const changed = JSON.stringify(latest) !== JSON.stringify(item);
      item = latest;
      if (!confirming) show();
      else if (changed) show();
    };
    show();
    document.body.append(dialog);
    dialog.showModal();
  }
  function rail(t) {
    const all = items(t);
    if (!all.length || t.readOnly) return null;
    const held = all.some(v => v.held);
    const entry = btn("Queued replies", () => inspect(t), "approval-entry queued-entry" + (held ? " queued-held" : ""), null, state.busy);
    const count = el("span", "queued-count", String(all.length));
    entry.firstElementChild.append(count);
    const preview = el("small", "approval-preview");
    if (held) preview.append(el("span", "queued-paused", "Queue paused"), " · ");
    preview.append(all[0].text.split("\n")[0]);
    entry.append(preview);
    entry.setAttribute("aria-label", all.length + (all.length === 1 ? " queued reply" : " queued replies") +
      (held ? ", queue paused" : ", not sent"));
    return entry;
  }
  // Called after each thread detail refresh.
  function sync(t) {
    document.getElementById("queued-inspector")?.checkQueue();
    const q = editing(key(t));
    if (!q || state.busy || state.page !== "review") return;
    if (!items(t).some(v => v.runId === q.runId)) {
      leftQueue(t, q, "This reply already started or was removed.");
    }
  }
  function reviewSide(side, t, ready) {
    const q = editing();
    const all = items(t);
    const item = all.find(v => v.runId === q.runId);
    side.append(el("span", "meta", item ? position(item, all) : "Checking the queue…"));
    const save = act(state.busy ? "Saving…" : "Save queued reply", "send", () => QueuedReplies.save(t), "primary hero", !ready || !q.text.trim());
    save.id = "commit";
    side.append(save,
      buttonRow(
        act("Discard changes", "no", () => { stopEditing(); go("live"); }, "", state.busy),
        act("Back to Vardek", "back", backToVardek, "", state.busy),
      ));
  }
  return {editing, draftFor, stopEditing, rail, sync, save, reviewSide, inspect, resumeQueue, sendNow, reorder};
})();
