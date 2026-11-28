// Keep an anchor per conversation so new messages never pull a reader out of history.
const readingPositions = new Map();
function nearLatest(scroller) {
  return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 22;
}
function rememberReading(scroller, threadKey) {
  if (!scroller || !threadKey || !scroller.querySelector("article")) return;
  const edge = scroller.getBoundingClientRect().top;
  let anchor = null;
  if (!nearLatest(scroller)) {
    for (const node of scroller.querySelectorAll("article[data-message-id]")) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > edge) { anchor = {id:node.dataset.messageId, offset:rect.top-edge}; break; }
    }
  }
  readingPositions.set(threadKey, {
    latest: nearLatest(scroller), top:scroller.scrollTop, anchor,
    open: new Set([...scroller.querySelectorAll("details[open]")].map(d => d.closest("article")?.dataset.messageId))
  });
}
function restoreReading(scroller, threadKey) {
  const saved = readingPositions.get(threadKey);
  for (const d of scroller.querySelectorAll("details")) d.open = Boolean(saved?.open.has(d.closest("article")?.dataset.messageId));
  if (!saved || saved.latest) scroller.scrollTop = scroller.scrollHeight;
  else {
    scroller.scrollTop = saved.top;
    if (saved.anchor) {
      const a = scroller.querySelector('[data-message-id="' + CSS.escape(saved.anchor.id) + '"]');
      if (a) scroller.scrollTop += a.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.anchor.offset;
    }
  }
  const jump = document.getElementById("jump-latest");
  if (!jump) return;
  const update = () => { jump.hidden = nearLatest(scroller); };
  jump.onclick = () => { scroller.scrollTop = scroller.scrollHeight; update(); };
  scroller.addEventListener("scroll", update, {passive:true});
  update();
}
