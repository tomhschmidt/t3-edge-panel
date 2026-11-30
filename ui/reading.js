// The transcript can contain thousands of T3 events. Only the current page needs DOM nodes.
const transcriptPageSize = 48;
const readingPositions = new Map();
function nearLatest(scroller) {
  return !scroller.hasNewer && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 22;
}
function syncHistoryScrollCue(scroller) {
  if (!scroller) return;
  const canUp = scroller.scrollTop > 4;
  if (scroller.classList.contains("can-scroll-up") !== canUp) {
    scroller.classList.toggle("can-scroll-up", canUp);
  }
}
function detailsKey(d) {
  if (d.dataset.workGroupId) return "wg:" + d.dataset.workGroupId;
  const id = d.closest("article")?.dataset.messageId;
  return id != null ? "msg:" + id : null;
}
function rememberReading(scroller, threadKey) {
  if (!scroller || !threadKey || !scroller.querySelector("article")) return;
  const latest = nearLatest(scroller);
  const edge = scroller.getBoundingClientRect().top;
  let anchor = null;
  if (!latest) {
    for (const node of scroller.querySelectorAll("article[data-message-id], details.work-group[data-work-group-id]")) {
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0 && rect.width <= 0) continue;
      if (rect.bottom > edge) {
        anchor = node.dataset.workGroupId
          ? { workGroupId: node.dataset.workGroupId, offset: rect.top - edge }
          : { id: node.dataset.messageId, offset: rect.top - edge };
        break;
      }
    }
  }
  readingPositions.set(threadKey, {
    latest, top:scroller.scrollTop, anchor,
    first:scroller.querySelector("article")?.dataset.messageId,
    pageSize:scroller.hasNewer ? scroller.articles.length : transcriptPageSize,
    partialTail:scroller.transcriptPage.start > 0 && !scroller.hasNewer && scroller.articles.length < transcriptPageSize,
    open:new Set([...scroller.querySelectorAll("details[open]")].map(detailsKey).filter(Boolean)),
  });
}
function messageArticle(t, m) {
  const article = el("article", "msg");
  if (m.id != null) article.dataset.messageId = String(m.id);
  if (m.role === "tool") {
    article.classList.add("tool-message");
    article.append(toolActivity(t, m));
  } else if (m.role === "reasoning") {
    article.classList.add("tool-message", "reasoning-message");
    article.append(reasoningActivity(t, m));
  } else {
    if (m.role === "user") article.classList.add("msg-user");
    else if (m.role === "assistant" || m.role === "agent") article.classList.add("msg-assistant");
    else if (m.role === "system") article.classList.add("msg-system");
    if (m.queued) article.classList.add("queued-message");
    if (m.streaming && m.role !== "user") liveSync(article).classList.add("streaming");
    article.append(PanelTimelinePolish.messageHeader(m), panelMarkdown.render(m.text || ""));
    const attachments = PanelTimelinePolish.renderAttachments(t, m);
    if (attachments) article.append(attachments);
  }
  return article;
}
// One indicator node per transcript, reused across renders so its dots keep their phase.
function typingIndicator(scroller, activity) {
  let node = scroller.typingNode;
  if (!node) {
    node = liveSync(el("div", "agent-typing"));
    node.setAttribute("role", "status");
    const dots = el("span", "typing-dots");
    dots.setAttribute("aria-hidden", "true");
    dots.append(el("i"), el("i"), el("i"));
    node.append(dots, el("span", "typing-label"));
    scroller.typingNode = node;
  }
  node.dataset.activity = activity;
  node.lastChild.textContent = activity === "waiting" ? "Agent waiting" : "Agent working";
  return node;
}
function scrollMessageIntoView(scroller, node) {
  if (!scroller || !node) return;
  for (let p = node.parentElement; p && p !== scroller; p = p.parentElement) {
    if (p.tagName === "DETAILS") p.open = true;
  }
  const sr = scroller.getBoundingClientRect();
  const nr = node.getBoundingClientRect();
  const offset = Math.max(12, Math.min(sr.height * 0.25, (sr.height - nr.height) / 2));
  scroller.scrollTop += nr.top - sr.top - offset;
}
function updateTimeline(scroller, thread, detail) {
  const messages = detail?.messages;
  const total = messages?.length || 0;
  scroller.transcriptMessages = messages || [];
  scroller.jumpToMessage = (messageId) => {
    const targetId = String(messageId ?? "");
    if (!targetId) return null;
    const list = scroller.transcriptMessages || [];
    const idx = list.findIndex(m => m && m.id != null && String(m.id) === targetId);
    if (idx < 0) return null;
    const existing = scroller.querySelector('[data-message-id="' + CSS.escape(targetId) + '"]');
    if (existing) {
      scrollMessageIntoView(scroller, existing);
      scroller.onscroll?.();
      return existing;
    }
    const half = Math.floor(transcriptPageSize / 2);
    const maxStart = Math.max(0, list.length - transcriptPageSize);
    const nextStart = Math.max(0, Math.min(maxStart, idx - half));
    scroller.pageRequest = { start: nextStart, align: "message", messageId: targetId, pageSize: transcriptPageSize };
    render();
    return scroller.querySelector('[data-message-id="' + CSS.escape(targetId) + '"]');
  };
  const latestStart = Math.max(0, total - transcriptPageSize);
  const previous = scroller.transcriptPage;
  const saved = readingPositions.get(key(thread));
  const request = scroller.pageRequest;
  delete scroller.pageRequest;
  let start = latestStart;
  let pageSize = transcriptPageSize;
  if (request) {
    start = request.start ?? latestStart;
    pageSize = request.pageSize;
  }
  else if (latestStart && saved && (!saved.latest || saved.partialTail) && saved.first != null) {
    const first = messages.findIndex(m => m.id != null && String(m.id) === saved.first);
    const anchor = first === -1 && saved.anchor
      ? messages.findIndex(m => String(m.id) === saved.anchor.id) : first;
    if (anchor >= 0) {
      start = saved.latest ? Math.max(anchor,latestStart) : anchor;
      pageSize = saved.pageSize;
    }
  }
  const warning = detail?.error || (!online(thread) ? "Environment offline · showing the last update" : "");
  const emptyText = total ? "" : detail ? "No messages yet." : online(thread) ? "Loading conversation…" : "History is unavailable offline.";
  const page = messages?.slice(start, start + pageSize) || [];
  const entries = page.map((message, index) => {
    const id = message.id == null ? "position:" + (start + index) : "id:" + message.id;
    const old = previous?.rows.get(id);
    if (old?.message === message) return [id, old];
    const signature = JSON.stringify(message);
    const node = old?.signature === signature ? old.node : messageArticle(thread, message);
    // A streaming thought re-renders with each delta; keep it open if the reader opened it.
    if (message.role === "reasoning" && node !== old?.node && old?.node.querySelector("details")?.open)
      node.querySelector("details").open = true;
    return [id, {signature, message, node}];
  });
  const hasNewer = start + page.length < total;
  const activity = hasNewer || !detail ? null : agentActivity(thread, detail);
  const grouped = PanelTimelinePolish.buildNodes(entries, {
    thread, detail, hasNewer, previousGroups: previous?.workGroups,
  });
  scroller.transcriptPage = {
    start, warning, emptyText, activity,
    groupSignature: grouped.signature,
    workGroups: grouped.workGroups,
    rows: new Map(entries),
  };
  if (!request && previous && previous.start === start && previous.warning === warning && previous.emptyText === emptyText &&
      previous.activity === activity && previous.groupSignature === grouped.signature &&
      previous.rows.size === entries.length && scroller.hasNewer === hasNewer &&
      entries.every(([, value], i) => scroller.articles[i] === value.node)) {
    syncHistoryScrollCue(scroller);
    return;
  }
  scroller.hasNewer = hasNewer;
  scroller.articles = entries.map(([, value]) => value.node);
  function turn(nextStart, align, pageSize = transcriptPageSize) {
    scroller.pageRequest = {start:nextStart, align, pageSize};
    render();
  }
  const nodes = [];
  if (warning) nodes.push(el("p","row-error",warning));
  if (start) nodes.push(btn("Earlier messages", () => turn(Math.max(0, start - transcriptPageSize),"end",Math.min(start,transcriptPageSize)),"pill"));
  nodes.push(...grouped.nodes);
  if (hasNewer) nodes.push(btn("Newer messages", () => turn(start + page.length,"start"),"pill"));
  if (!total) nodes.push(empty(emptyText));
  if (activity) nodes.push(typingIndicator(scroller, activity));
  // Leave unchanged messages connected while a streaming row or its neighbors update.
  const retained = new Set(nodes);
  for (const child of Array.from(scroller.children)) if (!retained.has(child)) child.remove();
  let cursor = scroller.firstChild;
  for (const node of nodes) {
    if (node === cursor) cursor = cursor.nextSibling;
    else scroller.insertBefore(node, cursor);
  }
  scroller.restorePosition = request?.align || "saved";
  scroller.restoreMessageId = request?.align === "message" ? String(request.messageId || "") : "";
  scroller.showLatest = () => {
    if (scroller.hasNewer) turn(undefined,"end");
    else { scroller.scrollTop = scroller.scrollHeight; scroller.onscroll?.(); }
  };
}
function restoreReading(scroller, threadKey) {
  const saved = readingPositions.get(threadKey);
  const align = scroller.restorePosition;
  scroller.restorePosition = "";
  for (const d of scroller.querySelectorAll("details")) {
    const k = detailsKey(d);
    if (k) d.open = Boolean(saved?.open.has(k));
  }
  if (align === "message" && scroller.restoreMessageId) {
    const targetId = scroller.restoreMessageId;
    scroller.restoreMessageId = "";
    const targetNode = scroller.querySelector('[data-message-id="' + CSS.escape(targetId) + '"]');
    if (targetNode) scrollMessageIntoView(scroller, targetNode);
  } else if (align === "start") scroller.scrollTop = 0;
  else if (align === "end") scroller.scrollTop = scroller.scrollHeight;
  else if (!saved || saved.latest) {
    const msgs = scroller.querySelectorAll(".msg");
    const lastMsg = msgs.length ? msgs[msgs.length - 1] : null;
    if (lastMsg && scroller.clientHeight > 0 && lastMsg.getBoundingClientRect().height > scroller.clientHeight - 8) {
      scroller.scrollTop = Math.max(0, scroller.scrollTop + lastMsg.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 4);
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
  } else {
    scroller.scrollTop = saved.top;
    if (saved.anchor) {
      const sel = saved.anchor.workGroupId
        ? '[data-work-group-id="' + CSS.escape(saved.anchor.workGroupId) + '"]'
        : '[data-message-id="' + CSS.escape(saved.anchor.id) + '"]';
      const a = scroller.querySelector(sel);
      if (a) scroller.scrollTop += a.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.anchor.offset;
    }
  }
  const jump = document.getElementById("jump-latest");
  if (jump) jump.onclick = () => scroller.showLatest();
  scroller.onscroll = () => {
    syncHistoryScrollCue(scroller);
    if (jump) jump.hidden = nearLatest(scroller);
  };
  scroller.onscroll();
  requestAnimationFrame(() => syncHistoryScrollCue(scroller));
}
