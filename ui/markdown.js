// The parser is bundled with the panel. Markdown never loads scripts, styles or remote images.
(() => {
  "use strict";
  const parser = window.markdownit({
    html: false,
    linkify: true,
    typographer: false,
  });
  const pendingCopies = new Map();
  const cached = new Map();
  let cachedCharacters = 0;
  const cacheLimit = 300_000;
  const escape = parser.utils.escapeHtml;

  function webURL(value) {
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
        ? url.href
        : "";
    } catch {
      return "";
    }
  }

  // An image reference may open on tap. Simply reading a message makes no image request.
  parser.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const description = renderer.renderInlineAsText(
      token.children || [],
      options,
      env,
    );
    const url = webURL(token.attrGet("src"));
    if (!url) return escape(description || "Image");
    return (
      '<a class="md-image" href="' +
      escape(url) +
      '">' +
      escape(description || "Open image") +
      "</a>"
    );
  };
  function status(button, label) {
    button.textContent = label;
    button.setAttribute("aria-label", label === "Copy" ? button.dataset.copyLabel || "Copy code" : label);
  }
  function finishCopy(id, ok) {
    const entry = pendingCopies.get(id);
    if (!entry) return;
    pendingCopies.delete(id);
    clearTimeout(entry.timeout);
    status(entry.button, ok ? "Copied" : "Copy failed");
    entry.button.disabled = false;
    setTimeout(() => {
      if (!entry.button.disabled && entry.button.isConnected)
        status(entry.button, "Copy");
    }, 1800);
  }
  window.addEventListener("panel-native", ({ detail }) => {
    if (detail?.type === "clipboard")
      finishCopy(detail.requestId, detail.ok === true);
  });
  function copy(button, value) {
    const text = value ?? button
      .closest(".md-code-block")
      ?.querySelector("pre code")?.textContent;
    if (text === undefined || button.disabled) return;
    const id = crypto.randomUUID();
    button.disabled = true;
    status(button, "Copying…");
    pendingCopies.set(id, {
      button,
      timeout: setTimeout(() => finishCopy(id, false), 3500),
    });
    const channel = window.webkit?.messageHandlers?.panel;
    if (channel) {
      try {
        channel.postMessage({ op: "clipboard.copy", requestId: id, text });
      } catch {
        finishCopy(id, false);
      }
    } else if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => finishCopy(id, true),
        () => finishCopy(id, false),
      );
    } else finishCopy(id, false);
  }
  function handleClick(event) {
    const target =
      event.target instanceof Element && event.target.closest("a, button");
    if (!target || !event.currentTarget.contains(target)) return;
    if (target.matches(".md-copy")) {
      copy(target);
      return;
    }
    if (!target.matches("a")) return;
    const value = target.getAttribute("href");
    if (value?.startsWith("#")) {
      event.preventDefault();
      let fragment;
      try {
        fragment = decodeURIComponent(value.slice(1));
      } catch {
        return;
      }
      const heading = Array.from(
        event.currentTarget.querySelectorAll("[data-fragment]"),
      ).find((el) => el.dataset.fragment === fragment);
      heading?.scrollIntoView({ block: "nearest" });
      return;
    }
    const url = webURL(value);
    if (!url) {
      event.preventDefault();
      return;
    }
    const native = window.webkit?.messageHandlers?.panel;
    if (native) {
      event.preventDefault();
      native.postMessage({ op: "link.open", url });
    }
  }

  function prepare(root) {
    const headingSlugs = new Map();
    for (const heading of root.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
      const slug = heading.textContent
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s+/g, "-");
      const count = headingSlugs.get(slug) || 0;
      heading.dataset.fragment = count ? slug + "-" + count : slug;
      headingSlugs.set(slug, count + 1);
    }
    for (const link of root.querySelectorAll("a")) {
      const raw = link.getAttribute("href");
      if (raw?.startsWith("#")) continue;
      const url = webURL(raw);
      if (url) {
        link.href = url;
        link.rel = "noopener noreferrer";
        link.target = "_blank";
        continue;
      }
      // Relative paths in an agent's repo are not paths inside the panel app.
      const text = document.createElement("span");
      text.className = "md-path";
      text.title = raw || "";
      text.append(...Array.from(link.childNodes));
      link.replaceWith(text);
    }
    for (const li of root.querySelectorAll("li")) {
      const container = li.firstElementChild?.matches("p:first-child")
        ? li.firstElementChild
        : li;
      const first = container.firstChild;
      if (first?.nodeType !== Node.TEXT_NODE) continue;
      const marker = /^\[([xX ])\](?:\s+|$)/.exec(first.textContent);
      if (!marker) continue;
      const done = marker[1] !== " ";
      const box = document.createElement("span");
      box.className = "md-task-box";
      box.setAttribute("role", "img");
      box.setAttribute("aria-label", done ? "Completed" : "Incomplete");
      box.textContent = done ? "✓" : "";
      li.classList.add("md-task");
      first.textContent = first.textContent.slice(marker[0].length);
      container.prepend(box);
    }
    for (const table of root.querySelectorAll("table")) {
      const wrap = document.createElement("div");
      wrap.className = "md-table-scroll";
      table.replaceWith(wrap);
      wrap.append(table);
    }
    for (const pre of root.querySelectorAll("pre")) {
      const code = pre.querySelector("code");
      if (!code) continue;
      const language =
        Array.from(code.classList)
          .find((t) => t.startsWith("language-"))
          ?.slice(9) || "Code";
      const block = document.createElement("div");
      block.className = "md-code-block";
      const bar = document.createElement("div");
      bar.className = "md-code-bar";
      const lang = document.createElement("span");
      lang.textContent = language;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "md-copy";
      button.setAttribute("aria-live", "polite");
      status(button, "Copy");
      pre.replaceWith(block);
      bar.append(lang, button);
      block.append(bar, pre);
    }
  }

  function render(text) {
    const source = String(text ?? "");
    const root = document.createElement("div");
    root.className = "markdown-body";
    let template = cached.get(source);
    if (!template) {
      template = document.createElement("template");
      // markdown-it escapes all raw HTML; only its own markup is parsed. Its image
      // renderer above removes remote resources before the browser sees any HTML.
      template.innerHTML = parser.render(source);
      prepare(template.content);
      if (source.length <= cacheLimit) {
        cached.set(source, template);
        cachedCharacters += source.length;
        while (cachedCharacters > cacheLimit || cached.size > 128) {
          const oldest = cached.keys().next().value;
          cached.delete(oldest);
          cachedCharacters -= oldest.length;
        }
      }
    }
    root.append(template.content.cloneNode(true));
    root.addEventListener("click", handleClick);
    return root;
  }
  window.panelMarkdown = Object.freeze({ render, copy });
})();
