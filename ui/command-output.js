// Live output for an expanded running command row, like T3 0.1.13's CommandOutputPanel
// (apps/web/src/components/chat/CommandOutputPanel.tsx): subscribe only while the row is open,
// follow the end unless the reader scrolled up, mark a dropped head, and show the final output
// when the command settles. The backend relays orchestration.subscribeCommandOutput frames as
// `commandOutput` events (backend/command-output.mjs). A session outlives re-rendered rows so a
// replaced node picks up the same output; it stops when its row closes, the thread changes, the
// panel hides, or the command finishes. Any other end falls back to the one-shot toolDetail fetch.
(() => {
  "use strict";
  // isOrchestrationV2WorkActive (packages/contracts/src/orchestrationV2.ts:1089).
  const activeStatuses = new Set(["pending", "running", "waiting"]);
  // CommandOutputPanel.tsx:13.
  const followSlack = 8;
  const tail = {maxLines: 200, maxChars: 64 * 1024};
  const notice = "Earlier output not shown";
  const sessions = new Map();
  const streams = new Map();
  // Environments that do not advertise commandOutputStreaming.
  const unsupported = new Set();

  const sessionKey = (t, m) => JSON.stringify([t.environmentId, t.id, m.id]);
  const threadKey = (t) => JSON.stringify([t.environmentId, t.id]);
  const newId = () => crypto.randomUUID ? crypto.randomUUID()
    : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  const rpc = (method, args) => window.panelRPC(method, args);

  function live(m) {
    return m?.kind === "command_execution" && activeStatuses.has(m.status);
  }

  function status(view, text) {
    view.statusLine.textContent = text || "";
    view.loadingControls.hidden = !text;
    view.retry.hidden = true;
  }

  function paint(s) {
    const view = s.view;
    if (!view || !view.raw.isConnected) return;
    const pre = view.raw;
    const text = s.term.plainText();
    if (!text && !s.term.truncated) {
      pre.hidden = view.copy.hidden = true;
      status(view, s.running ? (s.received ? "" : s.started ? "Waiting for output…" : "Connecting to live output…") : "No output.");
      return;
    }
    PanelTerminal.render(pre, s.term, notice);
    view.setText(text);
    pre.hidden = view.copy.hidden = false;
    status(view, "");
    if (s.follow) pre.scrollTop = pre.scrollHeight;
  }

  function bind(s, view) {
    if (s.view === view) return;
    s.view = view;
    const pre = view.raw;
    pre.classList.add("command-output");
    pre.dataset.live = s.running ? "true" : "false";
    pre.onscroll = () => {
      if (s.view !== view) return;
      s.follow = pre.scrollHeight - pre.scrollTop - pre.clientHeight <= followSlack;
      s.top = pre.scrollTop;
    };
    paint(s);
    if (!s.follow) pre.scrollTop = s.top;
  }

  // Ends the subscription. The view keeps whatever it shows.
  function stop(s) {
    if (sessions.get(s.key) === s) sessions.delete(s.key);
    if (streams.get(s.streamId) === s) {
      streams.delete(s.streamId);
      rpc("commandOutput.stop", {streamId: s.streamId}).catch(() => {});
    }
  }

  function fallBack(s) {
    stop(s);
    const view = s.view;
    if (!view) return;
    // This row keeps the fetched output; it does not resubscribe on later renders.
    view.fellBack = true;
    if (view.details.isConnected && view.details.open) view.fallback();
  }

  function open(t, m, view) {
    const key = sessionKey(t, m);
    const existing = sessions.get(key);
    if (existing) return bind(existing, view);
    if (unsupported.has(t.environmentId) || typeof window.panelRPC !== "function") {
      view.fellBack = true;
      return view.fallback();
    }
    const s = {key, thread: threadKey(t), itemId: String(m.id), streamId: newId(),
      term: PanelTerminal.create(tail), view: null, follow: true, top: 0,
      running: true, received: false, started: false};
    sessions.set(key, s);
    streams.set(s.streamId, s);
    bind(s, view);
    rpc("commandOutput.start", {environmentId: t.environmentId, threadId: t.id, itemId: m.id, streamId: s.streamId})
      .then((result) => {
        if (streams.get(s.streamId) !== s) return;
        if (!result?.streaming) {
          unsupported.add(t.environmentId);
          return fallBack(s);
        }
        s.started = true;
        paint(s);
      }, () => {
        if (streams.get(s.streamId) === s) fallBack(s);
      });
  }

  function close(view) {
    for (const s of [...sessions.values()]) if (s.view === view) stop(s);
  }

  function frame(s, value) {
    s.received = true;
    s.term.apply(value);
    s.running = value.running;
    if (!value.running) {
      // T3 ends the stream after the final output; keep the session so a re-rendered row reuses it.
      streams.delete(s.streamId);
      if (s.view) s.view.raw.dataset.live = "false";
    }
    paint(s);
  }

  // Called after each render: re-attach sessions to replacement rows and stop the rest.
  function sync(selected, awake) {
    const history = document.getElementById("history");
    for (const s of [...sessions.values()]) {
      if (!awake || !selected || threadKey(selected) !== s.thread) { stop(s); continue; }
      if (s.view?.details.isConnected && s.view.details.open) continue;
      const article = history?.querySelector('article[data-message-id="' + CSS.escape(s.itemId) + '"]');
      const details = article?.querySelector("details.tool-activity");
      if (details?.open && details.commandOutputView) bind(s, details.commandOutputView);
      else stop(s);
    }
    // Rows left open while the panel was hidden resume streaming when it shows again.
    if (!awake || !selected || !history) return;
    for (const details of history.querySelectorAll("details.tool-activity[open]")) {
      const view = details.commandOutputView;
      if (!view || view.fellBack || threadKey(view.thread) !== threadKey(selected)) continue;
      if (![...sessions.values()].some((s) => s.view === view)) open(view.thread, view.message, view);
    }
  }

  function stopAll() {
    const any = sessions.size > 0 || streams.size > 0;
    for (const s of [...sessions.values()]) stop(s);
    streams.clear();
    // The backend also drops streams a reloaded page could not stop.
    if (any) rpc("commandOutput.stop", {}).catch(() => {});
  }

  window.addEventListener("panel-native", ({detail}) => {
    if (detail?.type !== "commandOutput") return;
    const s = streams.get(detail.streamId);
    if (!s) return;
    if (detail.frame && typeof detail.frame.text === "string") frame(s, detail.frame);
    else if (detail.error || detail.stopped) fallBack(s);
  });

  window.PanelCommandOutput = {live, open, close, sync, stopAll,
    // A finished command's fetched output, folded like the live view.
    showStatic(pre, text) {
      pre.classList.add("command-output");
      PanelTerminal.render(pre, PanelTerminal.fold(text, tail), notice);
    },
    active: () => streams.size,
  };
})();
