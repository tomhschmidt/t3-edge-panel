"use strict";
// Read state follows T3's own watermark. The backend reports whether a row is unread
// (a completed run newer than the thread's lastVisitedAt) and sends thread.visit for the
// thread on screen. Rows read here stay clear until T3 echoes the new watermark.
const PanelUnread = (() => {
  const seen = new Map();
  const markedUnread = new Set();
  let opened = "", sent = "", viewing = false;
  function read(t) {
    const at = seen.get(key(t));
    return Boolean(at) && Date.parse(at) >= Date.parse(t.updatedAt);
  }
  function isUnread(t) {
    if (!t?.unread || !online(t)) return false;
    const k = key(t);
    if (markedUnread.has(k)) return true;
    return k !== state.selected && !read(t);
  }
  function stop() {
    if (!viewing) return;
    viewing = false;
    sent = "";
    rpc("visit", {viewing: false}).catch(() => {});
  }
  // Called after each render and visibility change. Cheap when nothing changed.
  function sync() {
    const t = current();
    if (!t || !dashboardAwake() || !["live", "review", "question"].includes(state.page) || !online(t)) {
      stop();
      return;
    }
    const k = key(t);
    if (markedUnread.has(k)) {
      if (!t.unread) markedUnread.delete(k);
      else return;
    }
    seen.set(k, t.updatedAt);
    const open = opened !== k;
    const signature = JSON.stringify([k, t.updatedAt, t.unread]);
    if (!open && signature === sent) return;
    opened = k;
    sent = signature;
    viewing = true;
    // Visiting is best effort and never delays the conversation.
    rpc("visit", {...target(t), ...(open ? {opened: true, openId: guid()} : {})}).then(result => {
      // The host was not ready: record the open on the next pass instead.
      if (open && result?.status === "skipped" && opened === k) { opened = ""; sent = ""; }
    }, () => {});
  }
  // A tap on a thread is a new open, even when it was already selected.
  function open(t) {
    if (t) {
      const k = key(t);
      markedUnread.delete(k);
      seen.set(k, t.updatedAt);
    }
    opened = "";
  }
  // Manual mark-unread clears the local read watermark and holds auto-visit until the next open.
  function markUnread(t) {
    if (!t) return;
    const k = key(t);
    seen.delete(k);
    markedUnread.add(k);
    if (k === state.selected) {
      opened = k;
      sent = JSON.stringify([k, t.updatedAt, true]);
    }
  }
  return {isUnread, sync, open, markUnread};
})();
