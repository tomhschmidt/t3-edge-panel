"use strict";
// Context window usage meter and thread goal status pills + inspector sheet,
// matching T3 Code's ThreadTokenUsageSnapshot and OrchestrationV2ProviderGoal UI.
const PanelContextUsage = (() => {
  const numFmt = new Intl.NumberFormat();
  const settleMs = 300;
  const ringRadius = 9;
  const ringCircumference = 2 * Math.PI * ringRadius;
  let openState = null; // { scope, focus: "usage" | "goal", openedAt }

  function formatTokens(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
    if (value < 1000) return String(Math.round(value));
    if (value < 999950) return (value / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return (value / 1000000).toFixed(2).replace(/\.?0+$/, "") + "m";
  }

  function formatDuration(seconds) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
    const total = Math.round(seconds);
    if (total < 60) return total + "s";
    if (total < 3600) {
      const mins = Math.floor(total / 60);
      const secs = total % 60;
      return secs ? mins + "m " + secs + "s" : mins + "m";
    }
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    return mins ? hrs + "h " + mins + "m" : hrs + "h";
  }

  function usageOf(t) {
    if (!t) return null;
    const u = state.histories.get(key(t))?.contextUsage;
    return u && typeof u === "object" && typeof u.usedTokens === "number" ? u : null;
  }

  function goalOf(t) {
    if (!t) return null;
    const g = state.histories.get(key(t))?.goal || t.goal;
    return g && typeof g === "object" && g.objective ? g : null;
  }

  function usageTone(usage) {
    if (!usage || typeof usage.percent !== "number") return "normal";
    if (usage.percent >= 90) return "critical";
    if (usage.percent >= 75) return "warning";
    return "normal";
  }

  function goalStatusInfo(status) {
    return (
      {
        active: { short: "Running", title: "Pursuing goal", tone: "active" },
        complete: { short: "Complete", title: "Goal complete", tone: "complete" },
        paused: { short: "Paused", title: "Goal paused", tone: "paused" },
        blocked: { short: "Blocked", title: "Goal blocked", tone: "warn" },
        usage_limited: { short: "Limited", title: "Goal hit a usage limit", tone: "warn" },
        budget_limited: { short: "Limited", title: "Goal reached its token budget", tone: "warn" },
      }[status] || { short: "Active", title: "Thread goal", tone: "paused" }
    );
  }

  function ringSvg(percent, cls = "cu-ring") {
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", cls);
    const track = document.createElementNS(svgNS, "circle");
    track.setAttribute("class", "cu-ring-track");
    track.setAttribute("cx", "12");
    track.setAttribute("cy", "12");
    track.setAttribute("r", String(ringRadius));
    const fill = document.createElementNS(svgNS, "circle");
    fill.setAttribute("class", "cu-ring-fill");
    fill.setAttribute("cx", "12");
    fill.setAttribute("cy", "12");
    fill.setAttribute("r", String(ringRadius));
    fill.setAttribute("stroke-dasharray", ringCircumference.toFixed(2));
    const pct =
      typeof percent === "number" && Number.isFinite(percent)
        ? Math.max(0, Math.min(100, percent))
        : 25;
    const offset = ringCircumference * (1 - pct / 100);
    fill.setAttribute("stroke-dashoffset", offset.toFixed(2));
    svg.append(track, fill);
    return svg;
  }

  function usageChip(t) {
    const usage = usageOf(t);
    if (!usage) return null;
    const tone = usageTone(usage);
    const text =
      usage.percent !== null && usage.percent !== undefined
        ? usage.percent + "%"
        : formatTokens(usage.usedTokens);
    const b = el("button", "cu-chip cu-tone-" + tone);
    b.type = "button";
    b.id = "context-usage-chip";
    b.dataset.tone = tone;
    b.disabled = state.busy;
    b.setAttribute("aria-haspopup", "dialog");
    const desc =
      usage.maxTokens != null
        ? "Context window: " +
          usage.percent +
          "% (" +
          formatTokens(usage.usedTokens) +
          " / " +
          formatTokens(usage.maxTokens) +
          " tokens)"
        : "Context window: " + formatTokens(usage.usedTokens) + " tokens used";
    b.title = desc;
    b.setAttribute("aria-label", desc);
    b.append(ringSvg(usage.percent, "cu-ring"), el("span", "cu-chip-label", text));
    b.onclick = () => openSheet(t, "usage");
    return b;
  }

  function goalChip(t) {
    const goal = goalOf(t);
    if (!goal) return null;
    const info = goalStatusInfo(goal.status);
    const b = el(
      "button",
      "goal-chip goal-tone-" + info.tone + (goal.status === "active" ? " live" : ""),
    );
    b.type = "button";
    b.id = "goal-chip";
    b.dataset.status = goal.status;
    b.disabled = state.busy;
    b.setAttribute("aria-haspopup", "dialog");
    const desc = info.title + ": " + goal.objective;
    b.title = desc;
    b.setAttribute("aria-label", "Goal · " + info.short + " · " + goal.objective);
    b.append(dot(), el("span", "goal-chip-label", "Goal · " + info.short));
    b.onclick = () => openSheet(t, "goal");
    return goal.status === "active" ? liveSync(b) : b;
  }

  function closeSheet() {
    openState = null;
    const existing = document.getElementById("context-usage-sheet");
    if (existing) existing.remove();
    document.removeEventListener("keydown", onEscape, true);
  }

  function onEscape(event) {
    if (event.key === "Escape") closeSheet();
  }

  function openSheet(t, focus = "usage") {
    if (!t || state.busy) return;
    if (!usageOf(t) && !goalOf(t)) return;
    openState = {
      scope: key(t),
      focus,
      openedAt: performance.now(),
    };
    document.addEventListener("keydown", onEscape, true);
    renderSheet();
  }

  function metricCard(title, value, detailTitle = "") {
    const card = el("div", "cu-metric");
    card.append(el("span", "cu-metric-label", title), el("strong", "cu-metric-value", value));
    if (detailTitle) card.title = detailTitle;
    return card;
  }

  function renderUsageSection(usage) {
    const tone = usageTone(usage);
    const sec = el("section", "cu-section cu-usage-section cu-tone-" + tone);
    sec.id = "cu-usage-section";
    const head = line("cu-section-head", label("Context window"));
    if (usage.percent !== null && usage.percent !== undefined) {
      head.append(el("span", "cu-percent-badge cu-tone-" + tone, usage.percent + "%"));
    }
    sec.append(head);

    const primaryText =
      usage.maxTokens != null
        ? formatTokens(usage.usedTokens) + " / " + formatTokens(usage.maxTokens)
        : formatTokens(usage.usedTokens) + " tokens";
    const exactText =
      usage.maxTokens != null
        ? numFmt.format(usage.usedTokens) + " of " + numFmt.format(usage.maxTokens) + " tokens"
        : numFmt.format(usage.usedTokens) + " tokens used";

    const hero = line(
      "cu-hero",
      ringSvg(usage.percent, "cu-ring cu-ring-lg"),
      line(
        "cu-hero-text",
        el("strong", "cu-hero-primary", primaryText),
        el("span", "cu-hero-sub", exactText),
      ),
    );
    sec.append(hero);

    const grid = el("div", "cu-grid");
    grid.append(
      metricCard(
        usage.maxTokens != null ? "Used / Max" : "Used",
        usage.maxTokens != null
          ? formatTokens(usage.usedTokens) + " / " + formatTokens(usage.maxTokens)
          : formatTokens(usage.usedTokens),
        exactText,
      ),
    );
    const tokenRows = [
      ["Input", usage.inputTokens],
      ["Cached", usage.cachedInputTokens],
      ["Output", usage.outputTokens],
      ["Reasoning", usage.reasoningOutputTokens],
      ["Total processed", usage.totalProcessedTokens],
    ];
    for (const [name, val] of tokenRows) {
      if (typeof val === "number") {
        grid.append(metricCard(name, formatTokens(val), numFmt.format(val) + " tokens"));
      }
    }
    if (typeof usage.toolUses === "number") {
      grid.append(metricCard("Tool uses", numFmt.format(usage.toolUses)));
    }
    sec.append(grid);
    return sec;
  }

  function renderGoalSection(goal) {
    const info = goalStatusInfo(goal.status);
    const sec = el("section", "cu-section cu-goal-section goal-tone-" + info.tone);
    sec.id = "cu-goal-section";
    sec.append(
      line(
        "cu-section-head",
        label("Goal"),
        el("span", "goal-status-badge goal-tone-" + info.tone, info.title),
      ),
      el("p", "goal-objective", goal.objective),
    );

    const grid = el("div", "cu-grid goal-grid");
    if (typeof goal.tokensUsed === "number") {
      const tokenVal =
        typeof goal.tokenBudget === "number"
          ? formatTokens(goal.tokensUsed) + " / " + formatTokens(goal.tokenBudget)
          : formatTokens(goal.tokensUsed);
      const tokenTitle =
        typeof goal.tokenBudget === "number"
          ? numFmt.format(goal.tokensUsed) + " / " + numFmt.format(goal.tokenBudget) + " tokens"
          : numFmt.format(goal.tokensUsed) + " tokens";
      grid.append(metricCard("Tokens", tokenVal, tokenTitle));
    } else if (typeof goal.tokenBudget === "number") {
      grid.append(
        metricCard(
          "Token budget",
          formatTokens(goal.tokenBudget),
          numFmt.format(goal.tokenBudget) + " tokens",
        ),
      );
    }
    const elapsed = formatDuration(goal.timeUsedSeconds);
    if (elapsed) grid.append(metricCard("Elapsed", elapsed));
    if (typeof goal.checks === "number") {
      grid.append(metricCard("Checks", numFmt.format(goal.checks)));
    }
    if (grid.childElementCount) sec.append(grid);

    if (goal.lastCheck) {
      const checkBox = el("div", "goal-last-check");
      checkBox.append(
        el("span", "cu-metric-label", "Last check"),
        el("p", "goal-last-check-text", goal.lastCheck),
      );
      sec.append(checkBox);
    }
    return sec;
  }

  function renderSheet() {
    if (!openState) return;
    const t = state.threads.find((th) => key(th) === openState.scope);
    if (!t || state.page !== "live") {
      closeSheet();
      return;
    }
    const usage = usageOf(t);
    const goal = goalOf(t);
    if (!usage && !goal) {
      closeSheet();
      return;
    }

    const prevBody = document.querySelector("#context-usage-sheet .cu-body");
    const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

    let wrap = document.getElementById("context-usage-sheet");
    if (!wrap) {
      wrap = el("div", "dialog-wrap");
      wrap.id = "context-usage-sheet";
      wrap.role = "dialog";
      wrap.setAttribute("aria-modal", "true");
      wrap.onclick = (event) => {
        if (event.target === wrap && performance.now() - openState.openedAt >= settleMs)
          closeSheet();
      };
      document.body.append(wrap);
    }

    const titleText =
      usage && goal ? "Context & goal" : usage ? "Context window" : "Thread goal";
    wrap.setAttribute("aria-label", titleText);

    const dialog = section("dialog cu-dialog");
    const head = el("div", "cu-head");
    head.append(
      el("h2", "cu-title", titleText),
      el("span", "cu-thread-sub", t.title || "Untitled thread"),
    );
    dialog.append(head);

    const body = el("div", "cu-body scroll");
    const sections =
      openState.focus === "goal"
        ? [goal ? renderGoalSection(goal) : null, usage ? renderUsageSection(usage) : null]
        : [usage ? renderUsageSection(usage) : null, goal ? renderGoalSection(goal) : null];
    body.append(...sections.filter(Boolean));
    dialog.append(body);

    const closeBtn = btn(
      "Close",
      () => {
        if (performance.now() - openState.openedAt < settleMs) return;
        closeSheet();
      },
      "pill primary",
    );
    dialog.append(line("modal-foot cu-foot", closeBtn));

    wrap.replaceChildren(dialog);
    body.scrollTop = prevScrollTop;
  }

  function sync() {
    if (openState) renderSheet();
  }

  return {
    usageChip,
    goalChip,
    open: openSheet,
    close: closeSheet,
    sync,
    formatTokens,
    formatDuration,
  };
})();
