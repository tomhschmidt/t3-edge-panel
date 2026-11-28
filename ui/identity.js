(() => {
  "use strict";
  const colors = [
    "gray",
    "red",
    "orange",
    "amber",
    "yellow",
    "lime",
    "green",
    "emerald",
    "teal",
    "cyan",
    "sky",
    "blue",
    "indigo",
    "violet",
    "purple",
    "fuchsia",
    "pink",
    "rose",
  ];
  const images = new Map();
  const svgNamespace = "http://www.w3.org/2000/svg";
  const drivers = new Map([
    ["codex", "codex"],
    ["openai", "codex"],
    ["claudeAgent", "claudeAgent"],
    ["antigravity", "antigravity"],
    ["anthropic", "anthropic"],
    ["openrouter", "openrouter"],
    ["ollama", "ollama"],
  ]);
  function tile() {
    const node = document.createElement("span");
    node.className = "t3-identity";
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  function derive(name) {
    // Same normalization, color order and monogram as T3's projectIdentity.
    const value = (name || "").normalize("NFKC").trim();
    const words = value.match(/[\p{L}\p{N}]+/gu) ?? [];
    const glyphs = Array.from(words[0] || "");
    const first = glyphs[0];
    const second =
      glyphs.slice(1).find((c) => /\p{N}/u.test(c)) ??
      (words.length > 1 ? Array.from(words.at(-1))[0] : glyphs.at(-1)) ??
      first;
    const text = !first
      ? "PR"
      : /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(
            first,
          )
        ? first
        : Array.from((first + second).toUpperCase())
            .slice(0, 2)
            .join("");
    let hash = 0;
    for (const char of value.toLocaleLowerCase("en-US") || "project")
      hash = (hash * 31 + char.codePointAt(0)) % colors.length;
    return { text, color: colors[hash] };
  }
  function colorNode(node, color) {
    node.classList.add("t3-color-" + (colors.includes(color) ? color : "gray"));
  }
  function image(node, src) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.onload = () => {
      node.replaceChildren(img);
      node.classList.add("t3-identity-image");
    };
    img.src = src;
  }
  let lucideLoaded;
  function lucideGlyphs() {
    if (!lucideLoaded)
      lucideLoaded = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "identity-lucide.js";
        script.onload = () => resolve(window.T3LucideGlyphs);
        script.onerror = () => {
          lucideLoaded = null;
          reject(new Error("Could not load project glyphs."));
        };
        document.head.append(script);
      });
    return lucideLoaded;
  }
  function lucide(node, name) {
    const svg = document.createElementNS(svgNamespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    // WKWebView disallows cross-file SVG <use>. Import only the selected
    // packaged glyph, keeping the other Lucide paths out of the live DOM.
    lucideGlyphs()
      .then((glyphs) => {
        const paths = Object.hasOwn(glyphs, name)
          ? glyphs[name]
          : glyphs["folder-code"];
        const doc = new DOMParser().parseFromString(
          '<svg xmlns="http://www.w3.org/2000/svg">' + paths + "</svg>",
          "image/svg+xml",
        );
        svg.append(
          ...Array.from(doc.documentElement.children, (el) =>
            document.importNode(el, true),
          ),
        );
        node.replaceChildren(svg);
      })
      .catch(() => {
        node.textContent = "◇";
      });
  }
  function load(node, t) {
    if (!node.isConnected || !window.panelRPC) return;
    const key = JSON.stringify([
      t.environmentId,
      t.projectId,
      t.projectRevision,
    ]);
    let entry = images.get(key);
    if (!entry || entry.expires < Date.now()) {
      const p = window
        .panelRPC("projectIcon", {
          environmentId: t.environmentId,
          projectId: t.projectId,
        })
        .then((v) => v?.data ?? null)
        .catch(() => {
          const failed = images.get(key);
          if (failed?.p === p) failed.expires = Date.now() + 6000;
          return null;
        });
      entry = { p, expires: Date.now() + 60000 };
      images.set(key, entry);
      if (images.size > 256) images.delete(images.keys().next().value);
    }
    entry.p.then((src) => {
      if (
        typeof src === "string" &&
        src.startsWith("data:image/png;base64,") &&
        node.isConnected
      )
        image(node, src);
    });
  }
  function projectIcon(t) {
    const node = tile();
    const icon = t?.projectIcon;
    const fallback = derive(t?.project);
    colorNode(node, icon?.color ?? fallback.color);
    if (icon?.kind === "emoji") {
      node.classList.add("t3-identity-emoji");
      node.textContent = icon.emoji;
      return node;
    }
    if (icon?.kind === "lucide" && /^[a-z0-9-]+$/.test(icon.name)) {
      node.classList.add("t3-identity-glyph");
      lucide(node, icon.name);
      return node;
    }
    node.textContent = icon?.kind === "monogram" ? icon.text : fallback.text;
    if (!icon && t?.environmentId && t.projectId) {
      queueMicrotask(() => load(node, t));
    }
    return node;
  }
  function modelIcon(t) {
    const node = tile();
    // Instance IDs and display names may match third-party brands by coincidence.
    const driver = t?.providerDriver;
    const asset = drivers.get(driver);
    if (asset) {
      node.classList.add("t3-provider-mark");
      const img = document.createElement("img");
      img.alt = "";
      img.draggable = false;
      img.src = "identity-" + asset + ".svg";
      node.append(img);
    } else {
      // Unknown/custom providers have no registered brand. Name-derived initials mirror T3.
      node.textContent = t?.providerLabel ? derive(t.providerLabel).text : "?";
      node.classList.add("t3-provider-fallback");
    }
    return node;
  }
  window.T3Identity = { projectIcon, modelIcon };
})();
