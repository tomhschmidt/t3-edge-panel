// An orphaned draft is always identified by its original [environmentId, threadId].
(() => {
  "use strict";
  const prefix = "t3-edge.draft.";
  let memory;
  let activeDialog;

  function ids(key) {
    if (typeof key !== "string") return null;
    try {
      const tuple = JSON.parse(key);
      return Array.isArray(tuple) &&
        tuple.length === 2 &&
        tuple.every((id) => typeof id === "string" && id.length) &&
        JSON.stringify(tuple) === key
        ? tuple
        : null;
    } catch {
      return null;
    }
  }
  function read(key) {
    if (!ids(key)) return null;
    if (memory?.has(key)) return memory.get(key);
    try {
      return JSON.parse(localStorage.getItem(prefix + key));
    } catch {
      return null;
    }
  }
  function nonempty(draft) {
    return (
      draft &&
      typeof draft.text === "string" &&
      (draft.text.length > 0 || draft.uncertain === true)
    );
  }

  function list(threads, memoryDrafts) {
    memory = memoryDrafts instanceof Map ? memoryDrafts : null;
    const live = new Set(
      threads.map((thread) =>
        JSON.stringify([thread.environmentId, thread.id]),
      ),
    );
    const keys = new Set(memory?.keys());
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (name?.startsWith(prefix)) keys.add(name.slice(prefix.length));
      }
    } catch {
      /* In-memory drafts remain recoverable when storage is unavailable. */
    }
    const rows = [];
    for (const key of keys) {
      const tuple = ids(key);
      if (!tuple || live.has(key)) continue;
      const draft = read(key);
      if (!nonempty(draft)) continue;
      const [environmentId, threadId] = tuple;
      const meta = draft.meta || {};
      const shortId =
        threadId.length > 24
          ? threadId.slice(0, 10) + "…" + threadId.slice(-6)
          : threadId;
      rows.push({
        key,
        environmentId,
        threadId,
        title:
          typeof meta.title === "string" && meta.title
            ? meta.title
            : "Thread " + shortId,
        project: typeof meta.project === "string" ? meta.project : "",
        host:
          typeof meta.host === "string" && meta.host
            ? meta.host
            : environmentId,
        uncertain: draft.uncertain === true,
      });
    }
    rows.sort(
      (a, b) =>
        a.host.localeCompare(b.host) ||
        a.title.localeCompare(b.title) ||
        a.key.localeCompare(b.key),
    );
    return rows;
  }

  function open(orphan) {
    const draft = read(orphan?.key);
    if (!nonempty(draft)) {
      notification("This draft is no longer available.");
      return;
    }
    const [environmentId, threadId] = ids(orphan.key);
    activeDialog?.close();
    const dialog = el("dialog", "dialog recovered-draft");
    activeDialog = dialog;
    const title = el("h2", "", orphan.title || threadId);
    title.id = "recovered-draft-title";
    dialog.setAttribute("aria-labelledby", title.id);
    const address = [orphan.host || environmentId, orphan.project]
      .filter(Boolean)
      .join("  /  ");
    dialog.append(label("Saved draft"), title, el("div", "meta", address));
    if (draft.uncertain)
      dialog.append(
        el(
          "div",
          "recovered-uncertain",
          "Delivery unconfirmed. Check the original thread before reusing this reply.",
        ),
      );
    const preview = el("pre", "recovered-preview scroll", draft.text);
    preview.tabIndex = 0;
    preview.setAttribute("aria-label", "Saved reply text");
    let requestId, timer;
    const copy = btn(
      "Copy reply",
      () => {
        if (requestId) return;
        requestId = crypto.randomUUID();
        copy.disabled = true;
        copy.textContent = "Copying…";
        timer = setTimeout(() => complete(false), 4000);
        try {
          const channel = window.webkit?.messageHandlers?.panel;
          if (!channel) {
            complete(false);
            return;
          }
          channel.postMessage({
            op: "clipboard.copy",
            requestId,
            text: draft.text,
          });
        } catch {
          complete(false);
        }
      },
      "pill primary",
      undefined,
      !draft.text,
    );
    const close = btn("Close", () => dialog.close(), "pill");
    function complete(ok) {
      clearTimeout(timer);
      requestId = null;
      copy.textContent = ok ? "Copied" : "Retry copy";
      copy.disabled = !draft.text;
      if (!ok) notification("Could not copy the reply.");
    }
    function copied({ detail }) {
      if (
        requestId &&
        detail?.type === "clipboard" &&
        detail.requestId === requestId
      )
        complete(detail.ok === true);
    }
    dialog.append(preview, line("modal-foot", close, copy));
    window.addEventListener("panel-native", copied);
    dialog.addEventListener(
      "close",
      () => {
        clearTimeout(timer);
        window.removeEventListener("panel-native", copied);
        if (activeDialog === dialog) activeDialog = null;
        dialog.remove();
      },
      { once: true },
    );
    document.body.append(dialog);
    dialog.showModal();
    close.focus({ preventScroll: true });
  }

  window.panelDraftRecovery = Object.freeze({ list, open });
})();
