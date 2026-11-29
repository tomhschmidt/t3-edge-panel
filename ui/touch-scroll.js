// Vardek's direct-mode EDGE driver emits a mouse press, drags and a release.
// Handle that gesture inside the panel. Real touch and wheel scrolling stay native.
(() => {
  "use strict";
  if (window.panelDragActive) return;
  let press = null;
  let releasePending = false;
  let suppressClick = false;
  let cancelling = false;
  let releaseTimer;

  window.panelDragActive = () => Boolean(press || releasePending);
  // Vardek can hide the WKWebView before the matching pointerup is delivered.
  window.resetPanelPointer = () => {
    clearTimeout(releaseTimer);
    if (press || releasePending) suppressClick = true;
    press = null;
    releasePending = false;
  };
  const capture = { capture: true, passive: false };
  const reserved = [
    "input", "select", "option", "[contenteditable]:not([contenteditable=false])",
    "[role=slider]", "[role=scrollbar]", "[role=separator]", "[draggable=true]",
    "[data-panel-resize-handle-id]", "[data-slot=scroll-area-scrollbar]",
    ".cm-editor", ".monaco-editor", ".xterm", "[data-native-drag]",
  ].join(",");
  const threshold = 6;

  function scrollChain(path) {
    const result = [];
    const root = document.scrollingElement;
    for (const el of path) {
      if (!(el instanceof Element)) continue;
      const style = getComputedStyle(el);
      const isRoot = el === root;
      const allowed = (overflow) => /^(auto|scroll|overlay)$/.test(overflow) ||
        (isRoot && overflow === "visible");
      const x = allowed(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
      const y = allowed(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      if (x || y) result.push({ el, x, y, stopX: style.overscrollBehaviorX, stopY: style.overscrollBehaviorY });
    }
    return result;
  }
  function consume(event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }
  function afterRelease() {
    const edit = press?.axis && press.textarea;
    const selection = press?.selection;
    press = null;
    releasePending = true;
    clearTimeout(releaseTimer);
    // Let the browser deliver the genuine tap/click against its original node.
    releaseTimer = setTimeout(() => {
      if (edit?.isConnected) {
        // WebKit's native textarea selection can finish after pointerup.
        const top = edit.scrollTop, left = edit.scrollLeft;
        edit.setSelectionRange(...selection);
        edit.scrollTop = top;
        edit.scrollLeft = left;
      }
      releasePending = false;
      window.dispatchEvent(new Event("panel-drag-ended"));
    }, 0);
  }
  function advance(axis, amount) {
    const field = axis === "x" ? "scrollLeft" : "scrollTop";
    for (const item of press.chain) {
      if (!item[axis] || !item.el.isConnected) continue;
      const before = item.el[field];
      const options = axis === "x" ? { left: amount } : { top: amount };
      item.el.scrollBy({ ...options, behavior: "instant" });
      amount -= item.el[field] - before;
      const behavior = axis === "x" ? item.stopX : item.stopY;
      if (Math.abs(amount) < 1 || behavior === "contain" || behavior === "none") break;
    }
  }
  function move(event) {
    if (!press || press.id !== event.pointerId || press.native) return;
    const dx = press.x - event.clientX;
    const dy = press.y - event.clientY;
    if (!press.axis) {
      if (Math.hypot(dx, dy) < threshold) return;
      const axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      // Hold before dragging to select/copy text or move a draggable row.
      if (performance.now() - press.started > 420 || !press.chain.some((item) => item[axis]) ||
          (press.textarea && (axis !== "y" || !press.chain.some((s) => s.el === press.textarea && s.y)))) {
        press.native = true;
        return;
      }
      press.axis = axis;
      // A scroll should release any pressed state or pending drag on its target.
      cancelling = true;
      try {
        press.target.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, composed: true,
          pointerId: press.id, pointerType: "mouse", isPrimary: true, clientX: event.clientX, clientY: event.clientY }));
      } finally { cancelling = false; }
      if (press.textarea) {
        const [from, to, direction] = press.selection;
        press.textarea.setSelectionRange(from, to, direction);
      } else {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) selection.removeAllRanges();
      }
    }
    advance(press.axis, press.axis === "x" ? dx : dy);
    press.x = event.clientX;
    press.y = event.clientY;
    suppressClick = true;
    consume(event);
  }

  window.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType !== "mouse" || !event.isPrimary) return;
    clearTimeout(releaseTimer);
    releasePending = false;
    suppressClick = false;
    const path = event.composedPath();
    const target = path.find((node) => node instanceof Element);
    if (!target) return;
    const textarea = target.closest("textarea");
    const native = event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
      path.some((node) => node instanceof Element && node.matches(reserved));
    press = { id: event.pointerId, target, textarea, x: event.clientX, y: event.clientY,
      selection: textarea ? [textarea.selectionStart, textarea.selectionEnd, textarea.selectionDirection] : null,
      started: performance.now(), native, axis: null, chain: native ? [] : scrollChain(path) };
  }, capture);
  window.addEventListener("pointermove", move, capture);
  window.addEventListener("pointerup", (event) => {
    if (!press || press.id !== event.pointerId) return;
    // The driver can coalesce a quick swipe to a single changed release position.
    move(event);
    if (press.axis) consume(event);
    afterRelease();
  }, capture);
  window.addEventListener("pointercancel", (event) => {
    if (!cancelling && press?.id === event.pointerId) afterRelease();
  }, capture);
  window.addEventListener("blur", (event) => { if (event.target === window && press) afterRelease(); }, true);
  window.addEventListener("pagehide", () => { if (press) afterRelease(); }, true);
  window.addEventListener("dragstart", (event) => {
    if (press && !press.native && press.chain.length && performance.now() - press.started < 420) event.preventDefault();
  }, capture);
  window.addEventListener("selectstart", (event) => {
    if (press && !press.native && !press.textarea && press.chain.length && performance.now() - press.started < 420) event.preventDefault();
  }, capture);
  for (const name of ["mousemove", "mouseup"]) {
    window.addEventListener(name, (event) => { if (press?.axis || (releasePending && suppressClick)) consume(event); }, capture);
  }
  window.addEventListener("click", (event) => {
    if (suppressClick && event.detail !== 0) { suppressClick = false; consume(event); }
  }, capture);
})();
