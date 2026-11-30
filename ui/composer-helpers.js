"use strict";

// Prompt suggestions (one-tap follow-ups into Review) and Slash Commands & Skills
// quick-picker for the Review and New Thread composers.
const PanelComposerHelpers = (() => {
  const settleMs = 250;
  const dismissed = new Set();
  let requestSeq = 0;
  let active = null;

  function suggestionKey(t, s) {
    return JSON.stringify([key(t), s.runId || "", s.text]);
  }

  function validSuggestion(t, detail) {
    if (!t || !online(t) || t.readOnly) return null;
    if (state.busy || isBusy(t) || isWorking(t)) return null;
    if (
      pendingApprovals(t).length ||
      Questions.pending(t).length ||
      ProposedPlan.pending(t) ||
      detail?.approvals?.length ||
      detail?.questions?.length ||
      detail?.proposedPlan
    ) {
      return null;
    }
    const saved = loadDraft(key(t));
    if (saved.uncertain || saved.text.trim()) return null;
    const raw = detail?.promptSuggestion;
    const text = typeof raw?.text === "string" ? raw.text.trim() : "";
    if (!text) return null;
    const item = { runId: typeof raw.runId === "string" ? raw.runId : "", text };
    if (dismissed.has(suggestionKey(t, item))) return null;
    return item;
  }

  function useSuggestion(t, item) {
    const liveThread = current();
    if (
      !liveThread ||
      key(liveThread) !== key(t) ||
      !online(liveThread) ||
      liveThread.readOnly ||
      state.busy
    ) {
      return;
    }
    const saved = loadDraft(key(liveThread));
    if (saved.uncertain) return;
    editDraft(item.text);
    state.caret = [item.text.length, item.text.length];
    openReview(liveThread);
  }

  function suggestion(t, detail) {
    const item = validSuggestion(t, detail);
    if (!item) return null;

    const body = el("button", "ps-body");
    body.type = "button";
    body.setAttribute("aria-label", "Use suggested follow-up: " + item.text);
    body.onclick = () => useSuggestion(t, item);

    const kicker = line("ps-kicker", icon("sparkle"), el("span", "", "Suggested follow-up"));
    const text = el("span", "ps-text", item.text);
    body.append(kicker, text);

    const useBtn = btn(
      "Use suggestion",
      () => useSuggestion(t, item),
      "pill primary ps-use",
      null,
      false,
    );
    useBtn.id = "use-suggestion";

    const dismissBtn = btn(
      "",
      () => {
        dismissed.add(suggestionKey(t, item));
        render();
      },
      "pill ps-dismiss",
      "no",
      false,
    );
    dismissBtn.id = "dismiss-suggestion";
    dismissBtn.setAttribute("aria-label", "Dismiss suggestion");

    const actions = line("ps-actions", useBtn, dismissBtn);
    const node = section("prompt-suggestion", body, actions);
    node.id = "prompt-suggestion";
    node.setAttribute("aria-label", "Suggested follow-up");
    return node;
  }

  // Called from live() after PanelLimitRecovery.place(conv, t). Sits directly below
  // #history (above any limit/error banner) and keeps #jump-latest clear of it.
  function place(conv, t, detail) {
    const history = conv.querySelector("#history");
    const old = conv.querySelector(":scope > .prompt-suggestion");
    const node = history ? suggestion(t, detail) : null;
    const before = old?.offsetHeight || 0;
    const latest = conv.isConnected && Boolean(history) && nearLatest(history);
    old?.remove();
    if (node) history.after(node);
    conv.classList.toggle("has-suggestion-slot", Boolean(node));
    const measure = () => {
      const height = node?.isConnected ? node.offsetHeight : 0;
      conv.style.setProperty("--suggestion-slot-space", height + "px");
      if (latest && height !== before) history.scrollTop = history.scrollHeight;
    };
    if (conv.isConnected) measure();
    else queueMicrotask(measure);
  }

  function insertToken(text, range, kind, name) {
    const source = typeof text === "string" ? text : "";
    const token = (kind === "skill" ? "$" : "/") + name + " ";
    if (kind === "command") {
      if (!source.trim()) return { text: token, caret: [token.length, token.length] };
      const rest = source.replace(/^\s+/, "");
      const next = token + rest;
      return { text: next, caret: [token.length, token.length] };
    }
    const rawStart = Array.isArray(range) ? Number(range[0]) : source.length;
    const rawEnd = Array.isArray(range) ? Number(range[1]) : rawStart;
    const start = Math.max(0, Math.min(source.length, Number.isFinite(rawStart) ? rawStart : source.length));
    const end = Math.max(start, Math.min(source.length, Number.isFinite(rawEnd) ? rawEnd : start));
    const left = source.slice(0, start);
    const right = source.slice(end);
    const pre = left && !/\s$/.test(left) ? " " : "";
    const trimmedRight = right.replace(/^\s+/, "");
    const next = left + pre + token + trimmedRight;
    const pos = left.length + pre.length + token.length;
    return { text: next, caret: [pos, pos] };
  }

  function filteredItems(session) {
    const commands = session.catalog?.commands || [];
    const skills = session.catalog?.skills || [];
    const items = [];
    if (session.tab === "all" || session.tab === "commands") {
      for (const cmd of commands) items.push({ kind: "command", ...cmd });
    }
    if (session.tab === "all" || session.tab === "skills") {
      for (const skill of skills) items.push({ kind: "skill", ...skill });
    }
    const q = session.query.trim().toLowerCase().replace(/^[$\/]+/, "");
    if (!q) return items;
    return items.filter((item) => {
      const fields = [item.name, item.displayName, item.description, item.hint];
      return fields.some((v) => typeof v === "string" && v.toLowerCase().includes(q));
    });
  }

  async function loadCatalog(session) {
    const seq = ++requestSeq;
    session.loading = true;
    session.error = "";
    drawSheet(session);
    try {
      const payload = {
        environmentId: session.opts.environmentId,
        ...(session.opts.threadId ? { threadId: session.opts.threadId } : {}),
        ...(session.opts.projectId ? { projectId: session.opts.projectId } : {}),
        ...(session.opts.instanceId ? { instanceId: session.opts.instanceId } : {}),
      };
      const catalog = await rpc("composer.commands", payload);
      if (seq !== requestSeq || active !== session) return;
      session.catalog = {
        commands: Array.isArray(catalog?.commands) ? catalog.commands : [],
        skills: Array.isArray(catalog?.skills) ? catalog.skills : [],
      };
      session.loading = false;
      drawSheet(session);
    } catch (e) {
      if (seq !== requestSeq || active !== session) return;
      session.catalog = null;
      session.loading = false;
      session.error = err(e);
      drawSheet(session);
    }
  }

  function openFilterKeyboard(session) {
    const origin = state.page;
    session.wrap.hidden = true;
    openKeyboard("Filter commands", session.query, (value) => {
      state.page = origin;
      render();
      if (active !== session) return;
      session.query = String(value || "");
      session.wrap.hidden = false;
      drawSheet(session);
    });
  }

  function drawSheet(session) {
    const { wrap, opts, catalog, loading, error, tab, query } = session;
    const prevBody = wrap.querySelector(".cc-body");
    const scrollTop = prevBody ? prevBody.scrollTop : 0;

    const head = line(
      "cc-head",
      el("h2", "", "Commands & skills"),
      ...(opts.title ? [el("span", "cc-subtitle", opts.title)] : []),
    );

    const commandsCount = catalog?.commands?.length || 0;
    const skillsCount = catalog?.skills?.length || 0;
    const totalCount = commandsCount + skillsCount;

    const toolbar = line("cc-toolbar");
    const tabs = line("cc-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Filter by type");
    const tabDefs = [
      ["all", catalog ? "All · " + totalCount : "All"],
      ["commands", catalog ? "Commands · " + commandsCount : "Commands"],
      ["skills", catalog ? "Skills · " + skillsCount : "Skills"],
    ];
    for (const [id, text] of tabDefs) {
      const b = btn(
        text,
        () => {
          if (session.tab === id) return;
          session.tab = id;
          drawSheet(session);
        },
        "pill cc-tab",
        null,
        loading,
      );
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(tab === id));
      b.dataset.tab = id;
      tabs.append(b);
    }
    toolbar.append(tabs);

    if (catalog && (totalCount > 0 || query)) {
      const searchControls = line("cc-search-group");
      const searchBtn = btn(
        query ? "Filter: " + query : "Search",
        () => openFilterKeyboard(session),
        "pill cc-search" + (query ? " primary" : ""),
        "search",
        false,
      );
      searchBtn.id = "composer-commands-search";
      searchControls.append(searchBtn);
      if (query) {
        const clearBtn = btn(
          "",
          () => {
            session.query = "";
            drawSheet(session);
          },
          "pill cc-search-clear",
          "no",
          false,
        );
        clearBtn.setAttribute("aria-label", "Clear search");
        searchControls.append(clearBtn);
      }
      toolbar.append(searchControls);
    }

    const body = el("div", "cc-body scroll");
    if (loading) {
      const status = el("p", "cc-status", "Loading commands and skills…");
      status.setAttribute("role", "status");
      body.append(status);
    } else if (!catalog) {
      body.append(
        el("p", "error cc-error", error || "Could not load commands and skills."),
        line(
          "cc-retry-row",
          btn("Retry", () => loadCatalog(session), "pill primary", "retry"),
        ),
      );
    } else if (totalCount === 0) {
      body.append(
        el("p", "cc-status", "No commands or skills available for this provider."),
        line(
          "cc-retry-row",
          btn("Retry", () => loadCatalog(session), "pill", "retry"),
        ),
      );
    } else {
      const items = filteredItems(session);
      if (!items.length) {
        const msg = query
          ? "No commands or skills match “" + query.trim() + "”."
          : tab === "commands"
            ? "No slash commands available for this provider."
            : "No skills available for this provider.";
        body.append(el("p", "cc-status", msg));
        if (query) {
          body.append(
            line(
              "cc-retry-row",
              btn(
                "Clear search",
                () => {
                  session.query = "";
                  drawSheet(session);
                },
                "pill",
              ),
            ),
          );
        }
      } else {
        const list = el("div", "cc-list" + (items.length === 1 ? " cc-list-single" : ""));
        for (const item of items) {
          const isSkill = item.kind === "skill";
          const token = (isSkill ? "$" : "/") + item.name + " ";
          const row = el("button", "cc-item");
          row.type = "button";
          row.dataset.kind = item.kind;
          row.dataset.name = item.name;
          row.onclick = () => {
            session.close();
            opts.onInsert?.({ kind: item.kind, name: item.name, token });
          };

          const primaryLabel = isSkill
            ? item.displayName || "$" + item.name
            : "/" + item.name;
          const top = line("cc-item-head", el("span", "cc-item-name", primaryLabel));
          if (isSkill && item.displayName && item.displayName !== item.name) {
            top.append(el("span", "cc-item-token", "$" + item.name));
          } else if (!isSkill && item.hint) {
            top.append(el("span", "cc-item-hint", item.hint));
          }
          if (tab === "all") {
            top.append(
              el(
                "span",
                "cc-kind-badge " + (isSkill ? "cc-kind-skill" : "cc-kind-command"),
                isSkill ? "Skill" : "Command",
              ),
            );
          }
          row.append(top);
          if (item.description) {
            row.append(el("span", "cc-item-desc", item.description));
          }
          list.append(row);
        }
        body.append(list);
      }
    }

    const closeBtn = btn("Close", () => session.close(), "pill cc-close");
    const foot = line("modal-foot", closeBtn);
    const dialog = section("dialog cc-dialog", head, toolbar, body, foot);
    wrap.replaceChildren(dialog);
    if (scrollTop) body.scrollTop = scrollTop;
  }

  function openCommands(opts) {
    if (!opts?.environmentId) return;
    if (active) active.close();
    document.getElementById("composer-commands-sheet")?.remove();
    const wrap = el("div", "dialog-wrap");
    wrap.id = "composer-commands-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Commands and skills");

    const session = {
      opts,
      wrap,
      opened: performance.now(),
      catalog: null,
      loading: true,
      error: "",
      tab: "all",
      query: "",
      close: null,
    };
    const onEscape = (event) => {
      if (event.key === "Escape" && !wrap.hidden) session.close();
    };
    session.close = () => {
      if (active === session) active = null;
      requestSeq++;
      wrap.remove();
      document.removeEventListener("keydown", onEscape, true);
    };
    wrap.onclick = (event) => {
      if (event.target === wrap && performance.now() - session.opened >= settleMs) {
        session.close();
      }
    };
    active = session;
    document.body.append(wrap);
    document.addEventListener("keydown", onEscape, true);
    drawSheet(session);
    void loadCatalog(session);
  }

  function commandsButton(opts = {}) {
    const button = act(
      "Commands",
      "commands",
      () => {
        opts.beforeOpen?.();
        openCommands(opts);
      },
      "commands-btn" + (opts.className ? " " + opts.className : ""),
      Boolean(opts.disabled),
    );
    button.id = "composer-commands-btn";
    button.setAttribute("aria-haspopup", "dialog");
    return button;
  }

  return {
    suggestion,
    place,
    commandsButton,
    openCommands,
    insertToken,
  };
})();
