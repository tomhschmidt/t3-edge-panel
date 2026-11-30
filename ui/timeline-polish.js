"use strict";
// Conversation timeline parity: message headers (timestamps + one-tap copy),
// message attachments & inline image lightbox, and completed-turn work collapsing.
const PanelTimelinePolish = (() => {
  const MAX_IMAGE_CACHE = 24;
  const ALLOWED_IMAGE_MIME = /^image\/(png|jpeg|webp|gif|avif)(?:;|$)/i;
  const imageCache = new Map();
  const inFlight = new Map();
  const numFmt = new Intl.NumberFormat();
  let observer = null;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "";
    if (bytes < 1024) return Math.round(bytes) + " B";
    if (bytes < 1024 * 1024) {
      const kb = bytes / 1024;
      return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, "")) + " KB";
    }
    const mb = bytes / (1024 * 1024);
    return (mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, "")) + " MB";
  }

  function formatTimestamp(iso, cls = "msg-time") {
    if (!iso || !Number.isFinite(Date.parse(iso))) return null;
    const date = new Date(iso);
    const stamp = el("time", cls, date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    stamp.dateTime = date.toISOString();
    stamp.title = date.toLocaleString();
    return stamp;
  }

  function messageHeader(m) {
    const labels = { user: "You", assistant: "Agent", agent: "Agent", system: "System" };
    const isAgent = m.role === "assistant" || m.role === "agent";
    const speaker = el(
      "div",
      "label" + (isAgent ? " agent" : ""),
      (labels[m.role] || m.role || "Update") + (m.queued ? " · Queued, not sent" : ""),
    );
    const meta = line("msg-head-meta");
    const stamp = formatTimestamp(m.createdAt, "msg-time");
    if (stamp) meta.append(stamp);
    if (typeof m.text === "string" && m.text.trim()) {
      const copyBtn = el("button", "msg-copy", "Copy");
      copyBtn.type = "button";
      copyBtn.dataset.copyLabel = "Copy message";
      copyBtn.setAttribute("aria-label", "Copy message");
      copyBtn.setAttribute("aria-live", "polite");
      copyBtn.onclick = () => panelMarkdown.copy(copyBtn, m.text);
      meta.append(copyBtn);
    }
    return line("msg-head", speaker, meta);
  }

  function cacheKey(t, att) {
    return JSON.stringify([t.environmentId, t.id, att.id]);
  }

  function getCachedImage(ck) {
    const hit = imageCache.get(ck);
    if (!hit) return null;
    // Refresh LRU order.
    imageCache.delete(ck);
    imageCache.set(ck, hit);
    return hit;
  }

  function setCachedImage(ck, value) {
    imageCache.delete(ck);
    imageCache.set(ck, value);
    while (imageCache.size > MAX_IMAGE_CACHE) {
      const oldest = imageCache.keys().next().value;
      imageCache.delete(oldest);
    }
  }

  function fetchImage(t, att, ck) {
    const cached = getCachedImage(ck);
    if (cached) return Promise.resolve(cached);
    let pending = inFlight.get(ck);
    if (!pending) {
      pending = rpc("attachment.image", {
        environmentId: t.environmentId,
        threadId: t.id,
        attachmentId: att.id,
      })
        .then((res) => {
          if (typeof res?.dataUrl !== "string" || !/^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(res.dataUrl)) {
            throw new Error("Invalid image preview response.");
          }
          const entry = {
            dataUrl: res.dataUrl,
            mimeType: res.mimeType || att.mimeType || "",
            name: res.name || att.name || "Image",
            sizeBytes: Number.isFinite(res.sizeBytes) ? res.sizeBytes : att.sizeBytes,
          };
          setCachedImage(ck, entry);
          return entry;
        })
        .finally(() => {
          inFlight.delete(ck);
        });
      inFlight.set(ck, pending);
    }
    return pending;
  }

  function ensureObserver() {
    if (observer || typeof IntersectionObserver !== "function") return observer;
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const node = entry.target;
          observer.unobserve(node);
          node._loadAttachment?.();
        }
      },
      { rootMargin: "240px" },
    );
    return observer;
  }

  function openLightbox(data, att) {
    const existing = document.getElementById("attachment-lightbox");
    if (existing) {
      if (existing.open) existing.close();
      existing.remove();
    }
    const title = data.name || att.name || "Image attachment";
    const sizeText = formatBytes(data.sizeBytes ?? att.sizeBytes);
    const dialog = el("dialog", "attachment-lightbox");
    dialog.id = "attachment-lightbox";
    dialog.setAttribute("aria-label", title);
    const meta = line("lightbox-meta", el("strong", "lightbox-title", title));
    if (sizeText) meta.append(el("span", "lightbox-size", sizeText));
    const closeBtn = btn("Close", () => dialog.close(), "pill lightbox-close", "no");
    closeBtn.setAttribute("aria-label", "Close image preview");
    const head = line("lightbox-head", meta, closeBtn);
    const img = el("img", "lightbox-img");
    img.src = data.dataUrl;
    img.alt = title;
    const stage = line("lightbox-stage", img);
    dialog.append(head, stage);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target === stage) dialog.close();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    closeBtn.focus({ preventScroll: true });
  }

  function renderAttachments(t, m) {
    if (!Array.isArray(m.attachments) || !m.attachments.length) return null;
    const strip = el("div", "msg-attachments");
    for (const att of m.attachments) {
      if (!att || typeof att !== "object") continue;
      const name = String(att.name || (att.type === "image" ? "Image" : "File"));
      const sizeText = formatBytes(att.sizeBytes);
      const previewableImage =
        att.type === "image" &&
        typeof att.id === "string" &&
        att.id.length > 0 &&
        (!att.mimeType || ALLOWED_IMAGE_MIME.test(String(att.mimeType).trim()));

      if (!previewableImage) {
        const chip = el("div", "msg-attachment-chip");
        if (att.id) chip.dataset.attachmentId = String(att.id);
        chip.append(icon(att.type === "image" ? "image" : "file"));
        chip.append(el("span", "msg-attachment-name", name));
        if (sizeText) {
          chip.append(el("span", "msg-attachment-sep", "·"), el("span", "msg-attachment-size", sizeText));
        }
        chip.title = sizeText ? name + " (" + sizeText + ")" : name;
        strip.append(chip);
        continue;
      }

      const ck = cacheKey(t, att);
      const card = el("button", "msg-image-card");
      card.type = "button";
      card.dataset.attachmentId = String(att.id);
      card.setAttribute("aria-label", "Open image " + name);
      card.title = sizeText ? name + " (" + sizeText + ")" : name;

      const frame = el("span", "msg-image-frame");
      const placeholder = el("span", "msg-image-placeholder");
      placeholder.append(icon("image"), el("span", "", "Loading…"));
      const img = el("img", "msg-image-thumb");
      img.alt = name;
      img.decoding = "async";
      img.hidden = true;
      frame.append(placeholder, img);

      const caption = el("span", "msg-image-caption");
      caption.append(el("span", "msg-attachment-name", name));
      if (sizeText) caption.append(el("span", "msg-attachment-size", sizeText));
      card.append(frame, caption);

      let loaded = null;
      let failed = false;
      let started = false;

      function applyLoaded(data) {
        loaded = data;
        img.src = data.dataUrl;
        img.hidden = false;
        placeholder.hidden = true;
        card.classList.remove("loading", "failed");
        card.classList.add("loaded");
      }

      function applyFailed() {
        failed = true;
        card.classList.remove("loading");
        card.classList.add("failed");
        card.disabled = true;
        img.hidden = true;
        placeholder.hidden = false;
        placeholder.replaceChildren(icon("image"), el("span", "", "Preview unavailable"));
        card.setAttribute("aria-label", name + " preview unavailable");
      }

      function startLoad(openOnLoad = false) {
        if (loaded) {
          if (openOnLoad) openLightbox(loaded, att);
          return;
        }
        if (failed) return;
        const hit = getCachedImage(ck);
        if (hit) {
          applyLoaded(hit);
          if (openOnLoad) openLightbox(hit, att);
          return;
        }
        if (started && !openOnLoad) return;
        started = true;
        card.classList.add("loading");
        fetchImage(t, att, ck).then(
          (data) => {
            applyLoaded(data);
            if (openOnLoad && card.isConnected) openLightbox(data, att);
          },
          () => {
            applyFailed();
          },
        );
      }

      card.onclick = () => {
        if (loaded) openLightbox(loaded, att);
        else if (!failed) startLoad(true);
      };

      const cached = getCachedImage(ck);
      if (cached) {
        applyLoaded(cached);
      } else {
        card._loadAttachment = () => startLoad(false);
        const io = ensureObserver();
        if (io) io.observe(card);
        else startLoad(false);
      }
      strip.append(card);
    }
    return strip.childElementCount ? strip : null;
  }

  function isWorkItem(m) {
    return m.role === "tool" || m.role === "reasoning";
  }

  function isActiveOrFailed(m) {
    return (
      m.streaming === true ||
      m.status === "running" ||
      m.status === "waiting" ||
      m.status === "pending" ||
      m.status === "failed"
    );
  }

  function buildWorkSummary(toolCount, thoughtCount, hasDiff, additions, deletions, lastTime) {
    const parts = ["Worked"];
    if (toolCount) parts.push(toolCount + (toolCount === 1 ? " tool" : " tools"));
    if (thoughtCount) parts.push(thoughtCount + (thoughtCount === 1 ? " thought" : " thoughts"));
    const summary = el("summary", "work-group-summary");
    const head = line("work-group-head", el("span", "work-group-label", parts.join(" · ")));
    const meta = line("work-group-meta");
    if (hasDiff) {
      const counts = line(
        "tool-diffstat",
        el("span", "diff-add", "+" + numFmt.format(additions)),
        el("span", "diff-del", "\u2212" + numFmt.format(deletions)),
      );
      counts.setAttribute("role", "group");
      counts.setAttribute("aria-label", additions + " additions, " + deletions + " deletions");
      for (const part of counts.children) part.setAttribute("aria-hidden", "true");
      meta.append(counts);
    }
    const stamp = formatTimestamp(lastTime, "tool-time");
    if (stamp) meta.append(stamp);
    if (meta.childElementCount) head.append(meta);
    summary.append(head);
    return summary;
  }

  function reconcileChildren(parent, children) {
    const retained = new Set(children);
    for (const child of Array.from(parent.children)) {
      if (!retained.has(child)) child.remove();
    }
    let cursor = parent.firstChild;
    for (const node of children) {
      if (node === cursor) cursor = cursor.nextSibling;
      else parent.insertBefore(node, cursor);
    }
  }

  function buildNodes(entries, { thread, detail, hasNewer, previousGroups }) {
    const nodes = [];
    const workGroups = new Map();
    const sigParts = [];
    const activeRunId = detail?.activeRunId || thread?.activeRunId || null;
    const threadActive = Boolean(activeRunId) || thread?.state === "running" || thread?.state === "waiting";

    let i = 0;
    while (i < entries.length) {
      const [id, entry] = entries[i];
      if (!isWorkItem(entry.message)) {
        nodes.push(entry.node);
        sigParts.push("m:" + id);
        i++;
        continue;
      }
      let j = i + 1;
      let runId = entry.message.runId || null;
      while (j < entries.length && isWorkItem(entries[j][1].message)) {
        const nextRunId = entries[j][1].message.runId || null;
        if (runId && nextRunId && runId !== nextRunId) break;
        if (!runId && nextRunId) runId = nextRunId;
        j++;
      }
      const slice = entries.slice(i, j);
      const followedByMessage = j < entries.length || hasNewer;
      const completedTurn = runId
        ? activeRunId
          ? runId !== activeRunId
          : !threadActive || followedByMessage
        : !threadActive;
      const canCollapse =
        slice.length >= 2 &&
        completedTurn &&
        !slice.some(([, v]) => isActiveOrFailed(v.message));

      if (!canCollapse) {
        for (const [sid, v] of slice) {
          nodes.push(v.node);
          sigParts.push("w:" + sid);
        }
        i = j;
        continue;
      }

      const groupId = (runId ? "run:" + runId + ":" : "items:") + slice[0][0];
      let toolCount = 0;
      let thoughtCount = 0;
      let additions = 0;
      let deletions = 0;
      let hasDiff = false;
      let lastTime = null;
      for (const [, { message: m }] of slice) {
        if (m.role === "reasoning") thoughtCount++;
        else toolCount++;
        if (m.kind === "file_change" && Number.isInteger(m.additions) && Number.isInteger(m.deletions)) {
          hasDiff = true;
          additions += m.additions;
          deletions += m.deletions;
        }
        if (m.createdAt && Number.isFinite(Date.parse(m.createdAt))) lastTime = m.createdAt;
      }
      const summaryKey = JSON.stringify([toolCount, thoughtCount, hasDiff, additions, deletions, lastTime]);
      const childNodes = slice.map(([, v]) => v.node);
      const existing = previousGroups?.get(groupId);
      let groupNode;
      let body;
      if (existing) {
        groupNode = existing.node;
        body = existing.body;
        if (existing.summaryKey !== summaryKey) {
          const nextSummary = buildWorkSummary(toolCount, thoughtCount, hasDiff, additions, deletions, lastTime);
          groupNode.firstElementChild.replaceWith(nextSummary);
        }
        reconcileChildren(body, childNodes);
      } else {
        groupNode = el("details", "work-group");
        groupNode.dataset.workGroupId = groupId;
        const summary = buildWorkSummary(toolCount, thoughtCount, hasDiff, additions, deletions, lastTime);
        body = el("div", "work-group-items");
        body.append(...childNodes);
        groupNode.append(summary, body);
      }
      workGroups.set(groupId, { node: groupNode, body, summaryKey });
      nodes.push(groupNode);
      sigParts.push("g:" + groupId + ":" + summaryKey + ":" + slice.map(([sid]) => sid).join(","));
      i = j;
    }

    return { nodes, workGroups, signature: sigParts.join("|") };
  }

  return Object.freeze({
    formatBytes,
    messageHeader,
    renderAttachments,
    buildNodes,
    openLightbox,
  });
})();
