"use strict";
// Git branch/worktree badges, linked pull requests, live CI checks, PR watch toggle,
// and linked issues, matching first-party T3 Code thread headers and PR drawer.
const PanelPullRequests = (() => {
  const numFmt = new Intl.NumberFormat();
  const settleMs = 300;
  // Thread+PR key -> { loading, data, error, fetchedAt }
  const checksCache = new Map();
  let openState = null; // { scope, prKey, tabMode: "pr" | "issues", watchingBusy: false, openedAt }

  function prsOf(t) {
    return Array.isArray(t?.pullRequests) ? t.pullRequests : [];
  }
  function issuesOf(t) {
    return Array.isArray(t?.issues) ? t.issues : [];
  }
  function prId(pr) {
    return JSON.stringify([
      String(pr?.host || "").toLowerCase(),
      String(pr?.repository || "").toLowerCase(),
      pr?.number ?? 0,
    ]);
  }
  function cacheKey(t, pr) {
    return JSON.stringify([t.environmentId, t.id, prId(pr)]);
  }
  function primaryPr(t) {
    const list = prsOf(t);
    if (!list.length) return null;
    return list.find((pr) => pr.watching) || list.find((pr) => pr.state === "open") || list[0];
  }
  function safeUrl(url) {
    if (typeof url !== "string" || !url) return null;
    try {
      const u = new URL(url);
      if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname && !u.username && !u.password)
        return u.href;
    } catch {}
    return null;
  }
  function openExternal(url) {
    const valid = safeUrl(url);
    if (!valid) {
      notification("Link unavailable.");
      return;
    }
    native("link.open", { url: valid });
  }

  function prTone(pr) {
    if (!pr) return "open";
    if (pr.state === "merged") return "merged";
    if (pr.state === "closed") return "closed";
    if (pr.checksState === "failing" || pr.mergeability === "conflicting") return "failing";
    if (pr.rebaseRequired || pr.reviewDecision === "changes-requested") return "warn";
    if (pr.isDraft) return "draft";
    if (pr.checksState === "passing") return "passing";
    if (pr.checksState === "pending") return "pending";
    return "open";
  }

  function stateBadgeText(pr) {
    if (pr.state === "merged") return "Merged";
    if (pr.state === "closed") return "Closed";
    if (pr.isDraft) return "Draft";
    return "Open";
  }

  function stateBadgeClass(pr) {
    if (pr.state === "merged") return "pr-tone-merged";
    if (pr.state === "closed") return "pr-tone-closed";
    if (pr.isDraft) return "pr-tone-draft";
    return "pr-state-open";
  }

  function shortStatusText(pr, cachedChecks) {
    if (pr.state === "merged") return "Merged";
    if (pr.state === "closed") return "Closed";
    if (pr.mergeability === "conflicting") return "Conflicts";
    if (cachedChecks?.supported && Array.isArray(cachedChecks.checks) && cachedChecks.checks.length) {
      const counts = summarizeChecks(cachedChecks.checks);
      if (counts.failing > 0) return counts.failing + " failing";
      if (counts.pending > 0) return counts.pending + " pending";
      if (counts.passing > 0) return "Passing";
    }
    if (pr.checksState === "failing") return "Failing";
    if (pr.checksState === "pending") return "Pending";
    if (pr.checksState === "passing") return "Passing";
    if (pr.isDraft) return "Draft";
    if (pr.rebaseRequired) return "Rebase";
    return "Open";
  }

  function reviewLabel(decision) {
    return (
      {
        approved: "Review approved",
        "changes-requested": "Changes requested",
        "review-required": "Review required",
      }[decision] || null
    );
  }

  function summarizeChecks(checks) {
    let passing = 0,
      failing = 0,
      pending = 0,
      skipped = 0;
    for (const c of checks || []) {
      if (c.placeholder) continue;
      if (c.status === "failure" || c.status === "cancelled") failing++;
      else if (c.status === "pending" || c.status === "action-required") pending++;
      else if (c.status === "skipped" || c.status === "neutral") skipped++;
      else passing++;
    }
    return { passing, failing, pending, skipped };
  }

  function checkStatusLabel(status) {
    return (
      {
        success: "Passed",
        failure: "Failed",
        pending: "Pending",
        "action-required": "Action required",
        cancelled: "Cancelled",
        skipped: "Skipped",
        neutral: "Neutral",
      }[status] || "Pending"
    );
  }

  function checkStatusTone(status) {
    if (status === "success") return "passing";
    if (status === "failure" || status === "cancelled") return "failing";
    if (status === "pending" || status === "action-required") return "pending";
    return "muted";
  }

  // Compact PR pill in the thread list row metadata.
  function rowBadge(t) {
    const list = prsOf(t);
    if (!list.length) return null;
    const pr = primaryPr(t);
    const tone = prTone(pr);
    const anyWatching = list.some((p) => p.watching);
    const pill = el("span", "row-pr pr-tone-" + tone + (anyWatching ? " is-watching" : ""));
    pill.append(icon("pr"), el("span", "row-pr-num", "#" + pr.number));
    if (list.length > 1) pill.append(el("span", "row-pr-more", "+" + (list.length - 1)));
    if (anyWatching) {
      const watchMark = icon("eye");
      watchMark.classList.add("pr-watch-icon", "row-pr-watch");
      pill.append(watchMark);
    }
    const summary = [
      "PR #" + pr.number,
      shortStatusText(pr),
      list.length > 1 ? list.length + " linked" : null,
      anyWatching ? "Watching" : null,
    ]
      .filter(Boolean)
      .join(" · ");
    pill.title = summary;
    pill.setAttribute("aria-label", summary);
    return pill;
  }

  // Interactive Branch + optional Worktree button in the thread title card header.
  function branchChip(t) {
    if (!t?.branch) return null;
    const isOnline = online(t);
    const chip = el("button", "branch-chip" + (t.isWorktree ? " is-worktree" : ""));
    chip.type = "button";
    chip.id = "branch-chip";
    chip.disabled = state.busy || !isOnline;
    const slash = t.branch.lastIndexOf("/");
    const nameEl = el("span", "branch-name");
    if (slash > 0 && t.branch.length > 16 && slash < t.branch.length - 1) {
      nameEl.append(
        el("span", "branch-prefix", t.branch.slice(0, slash + 1)),
        t.branch.slice(slash + 1),
      );
    } else {
      nameEl.textContent = t.branch;
    }
    chip.append(icon("branch"), nameEl);
    if (t.isWorktree) {
      const wt = el("span", "worktree-tag", "WT");
      wt.setAttribute("aria-hidden", "true");
      chip.append(wt);
    }
    const labelText = "Branch " + t.branch + (t.isWorktree ? " (worktree)" : "") + (isOnline ? " · Open Git & Files" : "");
    chip.title = labelText;
    chip.setAttribute("aria-label", labelText);
    chip.onclick = () => {
      if (typeof PanelWorkspaceTools !== "undefined") PanelWorkspaceTools.openGit(t);
    };
    return chip;
  }

  // Interactive PR chip beside the thread title.
  function prChip(t) {
    const list = prsOf(t);
    if (!list.length) return null;
    const pr = primaryPr(t);
    const cached = checksCache.get(cacheKey(t, pr))?.data;
    const tone = prTone(pr);
    const anyWatching = list.some((p) => p.watching);
    const statusText = shortStatusText(pr, cached);
    const b = el("button", "pr-chip pr-tone-" + tone + (anyWatching ? " is-watching" : ""));
    b.type = "button";
    b.id = "pr-chip";
    b.disabled = state.busy;
    b.setAttribute("aria-haspopup", "dialog");
    const chipWatch = anyWatching ? icon("eye") : null;
    if (chipWatch) chipWatch.classList.add("pr-watch-icon", "pr-chip-watch");
    const top = line(
      "pr-chip-top",
      icon("pr"),
      el("span", "pr-chip-num", "PR #" + pr.number),
      ...(list.length > 1 ? [el("span", "pr-chip-count", "+" + (list.length - 1))] : []),
      ...(chipWatch ? [chipWatch] : []),
    );
    const sub = el("span", "pr-chip-status", statusText);
    b.append(top, sub);
    const desc = [
      "Inspect pull request #" + pr.number,
      pr.title,
      statusText,
      list.length > 1 ? list.length + " pull requests linked" : null,
      anyWatching ? "Watching" : null,
    ]
      .filter(Boolean)
      .join(" · ");
    b.title = desc;
    b.setAttribute("aria-label", desc);
    b.onclick = () => openSheet(t, prId(pr), "pr");
    return b;
  }

  // Compact Issue chip beside the thread title.
  function issueChip(t) {
    const issues = issuesOf(t);
    if (!issues.length) return null;
    const first = issues[0];
    const prs = prsOf(t);
    const directUrl = issues.length === 1 && !prs.length ? safeUrl(first.url) : null;
    const b = el("button", "issue-chip");
    b.type = "button";
    b.id = "issue-chip";
    b.disabled = state.busy;
    b.append(
      icon("issue"),
      el("span", "issue-chip-key", first.displayKey),
      ...(issues.length > 1 ? [el("span", "issue-chip-count", "+" + (issues.length - 1))] : []),
    );
    const desc = [
      issues.length === 1 ? "Issue " + first.displayKey : issues.length + " linked issues",
      first.title,
    ]
      .filter(Boolean)
      .join(" · ");
    b.title = desc;
    b.setAttribute("aria-label", desc);
    b.onclick = () => {
      if (directUrl) openExternal(directUrl);
      else openSheet(t, prs.length ? prId(primaryPr(t)) : null, "issues");
    };
    return b;
  }

  function closeSheet() {
    openState = null;
    const existing = document.getElementById("pr-sheet");
    if (existing) existing.remove();
    document.removeEventListener("keydown", onEscape, true);
  }

  function onEscape(event) {
    if (event.key === "Escape") closeSheet();
  }

  function openSheet(t, selectedPrKey = null, tabMode = "pr") {
    if (!t || state.busy) return;
    const prs = prsOf(t);
    const issues = issuesOf(t);
    if (!prs.length && !issues.length) return;
    const chosen =
      prs.find((p) => prId(p) === selectedPrKey) || primaryPr(t) || null;
    openState = {
      scope: key(t),
      prKey: chosen ? prId(chosen) : null,
      tabMode,
      watchingBusy: false,
      openedAt: performance.now(),
    };
    document.addEventListener("keydown", onEscape, true);
    renderSheet();
    if (chosen && online(t)) loadChecks(t, chosen, false);
    if (tabMode === "issues") {
      requestAnimationFrame(() => {
        document.querySelector("#pr-sheet .pr-issues-section")?.scrollIntoView({ block: "start" });
      });
    }
  }

  async function loadChecks(t, pr, force = false) {
    if (!t || !pr) return;
    const ck = cacheKey(t, pr);
    const existing = checksCache.get(ck);
    if (existing?.loading) return;
    if (!force && existing?.data && Date.now() - existing.fetchedAt < 15000) return;
    if (!online(t)) {
      checksCache.set(ck, {
        loading: false,
        data: existing?.data || null,
        error: (env(t)?.name || t.environmentId) + " is offline. Reconnect to load live checks.",
        fetchedAt: existing?.fetchedAt || 0,
      });
      renderSheet();
      return;
    }
    checksCache.set(ck, {
      loading: true,
      data: existing?.data || null,
      error: "",
      fetchedAt: existing?.fetchedAt || 0,
    });
    renderSheet();
    try {
      const result = await rpc("pr.checks", {
        ...target(t),
        ...(pr.host ? { host: pr.host } : {}),
        repository: pr.repository,
        number: pr.number,
      });
      checksCache.set(ck, {
        loading: false,
        data: result,
        error: "",
        fetchedAt: Date.now(),
      });
    } catch (e) {
      checksCache.set(ck, {
        loading: false,
        data: existing?.data || null,
        error: err(e),
        fetchedAt: existing?.fetchedAt || 0,
      });
    }
    if (openState?.scope === key(t)) renderSheet();
    if (state.page === "live" && state.selected === key(t)) render();
  }

  async function toggleWatch(t, pr, watching, until) {
    if (!openState || openState.watchingBusy || !t || !pr || t.readOnly || !online(t)) return;
    openState.watchingBusy = true;
    renderSheet();
    let message = "";
    try {
      const reply = await rpc("pr.watch", {
        ...target(t),
        ...(pr.host ? { host: pr.host } : {}),
        repository: pr.repository,
        number: pr.number,
        watching,
        ...(watching && until ? { until } : {}),
      });
      if (reply?.status === "updated") {
        // Optimistically reflect watch change in local row until snapshot arrives.
        pr.watching = Boolean(reply.watching);
        pr.watchUntil = reply.watching ? (reply.watchUntil || until || "checks") : null;
        message = reply.watching
          ? "Watching PR #" + pr.number + (pr.watchUntil === "merged" ? " until merged." : " for checks.")
          : "Stopped watching PR #" + pr.number + ".";
      } else if (reply?.status === "rejected") {
        message = reply.error || "Could not update pull request watch.";
      } else {
        message = "Watch update unconfirmed. Check the thread before trying again.";
      }
    } catch (e) {
      message = err(e);
    } finally {
      if (openState) openState.watchingBusy = false;
    }
    notification(message, 5000, key(t));
    if (openState) renderSheet();
    if (state.page === "live") render();
    scheduleRefresh();
  }

  function renderChecksSection(t, pr) {
    const sectionNode = el("div", "pr-checks-section");
    const ck = cacheKey(t, pr);
    const entry = checksCache.get(ck) || { loading: false, data: null, error: "" };
    const data = entry.data;
    const head = line("pr-section-head", label("CI Checks"));

    if (entry.loading && !data) {
      head.append(el("span", "pr-section-meta", "Loading…"));
      sectionNode.append(head, el("p", "pr-status-note", "Loading live CI checks…"));
      return sectionNode;
    }

    if (entry.error && !data) {
      const retry = btn("Retry", () => loadChecks(t, pr, true), "pill pr-retry", "retry", !online(t));
      sectionNode.append(
        head,
        line("pr-error-row", el("p", "pr-error-text", entry.error), retry),
      );
      return sectionNode;
    }

    if (data && data.supported === false) {
      const snapLabel = pr.checksState
        ? { passing: "Passing", failing: "Failing", pending: "Pending" }[pr.checksState]
        : "Unknown";
      head.append(el("span", "pr-section-meta", "Snapshot: " + snapLabel));
      sectionNode.append(
        head,
        el("p", "pr-status-note", "Live CI checks are unavailable on this server. Showing last known status (" + snapLabel + ")."),
      );
      return sectionNode;
    }

    if (data?.unavailable) {
      const snapLabel = pr.checksState
        ? { passing: "Passing", failing: "Failing", pending: "Pending" }[pr.checksState]
        : "Unavailable";
      head.append(el("span", "pr-section-meta", snapLabel));
      sectionNode.append(head, el("p", "pr-status-note", "CI check details are not currently available for this pull request."));
      return sectionNode;
    }

    const checks = Array.isArray(data?.checks) ? data.checks : [];
    const counts = summarizeChecks(checks);
    const summaryParts = [];
    if (counts.failing) summaryParts.push(counts.failing + " failing");
    if (counts.pending) summaryParts.push(counts.pending + " pending");
    if (counts.passing) summaryParts.push(counts.passing + " passing");
    if (counts.skipped) summaryParts.push(counts.skipped + " skipped");
    if (entry.loading) summaryParts.push("Updating…");
    if (summaryParts.length) head.append(el("span", "pr-section-meta", summaryParts.join(" · ")));
    if (online(t)) {
      const refreshBtn = btn("Refresh", () => loadChecks(t, pr, true), "pill pr-refresh-btn", "retry", entry.loading);
      refreshBtn.setAttribute("aria-label", "Refresh CI checks");
      head.append(refreshBtn);
    }
    sectionNode.append(head);

    if (entry.error && data) {
      sectionNode.append(el("p", "pr-error-text", entry.error));
    }

    if (data?.workflowApprovalsRequired > 0) {
      const n = data.workflowApprovalsRequired;
      sectionNode.append(
        el("div", "pr-banner warn", n + (n === 1 ? " workflow run requires approval." : " workflow runs require approval.")),
      );
    }

    if (!checks.length) {
      const note = !online(t) && !data
        ? (env(t)?.name || t.environmentId) + " is offline. Reconnect to load live CI checks."
        : "No CI checks reported for this pull request.";
      sectionNode.append(el("p", "pr-status-note", note));
      return sectionNode;
    }

    const checkRank = (c) => {
      const fail = c.status === "failure" || c.status === "cancelled";
      const pend = c.status === "pending" || c.status === "queued" || c.status === "in_progress";
      if (fail && c.required) return 0;
      if (pend && c.required) return 1;
      if (fail) return 2;
      if (pend) return 3;
      if (c.status === "success") return 4;
      return 5;
    };
    const sortedChecks = checks.slice().sort((a, b) => checkRank(a) - checkRank(b));
    const list = el("div", "pr-check-list");
    for (const check of sortedChecks) {
      const tone = checkStatusTone(check.status);
      const url = safeUrl(check.url);
      const row = el(url ? "button" : "div", "pr-check-row check-tone-" + tone + (url ? " is-link" : ""));
      if (url) {
        row.type = "button";
        row.onclick = () => openExternal(url);
        row.setAttribute("aria-label", check.name + " · " + checkStatusLabel(check.status) + ". Open check in browser");
      }
      const glyph = el("span", "pr-check-mark");
      glyph.setAttribute("aria-hidden", "true");
      if (check.status === "success") glyph.append(icon("ok"));
      else if (check.status === "failure" || check.status === "cancelled") glyph.append(icon("no"));
      else glyph.append(icon("clock"));

      const textCol = el("span", "pr-check-text");
      const nameRow = el("span", "pr-check-name-row");
      nameRow.append(el("span", "pr-check-name", check.name));
      if (check.required) nameRow.append(el("span", "pr-check-req", "Required"));
      textCol.append(nameRow);
      if (check.description) textCol.append(el("span", "pr-check-desc", check.description));

      const right = el("span", "pr-check-right", checkStatusLabel(check.status));
      if (url) right.append(icon("external"));
      row.append(glyph, textCol, right);
      list.append(row);
    }
    sectionNode.append(list);

    if (data?.truncated) {
      sectionNode.append(
        el("p", "pr-status-note", "Showing first " + checks.length + " of " + data.totalChecks + " checks. Open PR to see all."),
      );
    }
    return sectionNode;
  }

  function renderIssuesSection(issues) {
    const sectionNode = el("div", "pr-issues-section");
    sectionNode.append(
      line("pr-section-head", label("Linked Issues"), el("span", "pr-section-meta", String(issues.length))),
    );
    const list = el("div", "pr-issue-list");
    for (const issue of issues) {
      const url = safeUrl(issue.url);
      const row = el(url ? "button" : "div", "pr-issue-row" + (url ? " is-link" : ""));
      if (url) {
        row.type = "button";
        row.onclick = () => openExternal(url);
        row.setAttribute("aria-label", "Open issue " + issue.displayKey + (issue.title ? " " + issue.title : "") + " in browser");
      }
      row.append(icon("issue"), el("span", "pr-issue-key", issue.displayKey));
      if (issue.title) row.append(el("span", "pr-issue-title", issue.title));
      if (issue.tracker) row.append(el("span", "pr-issue-tracker", issue.tracker));
      if (url) row.append(icon("external"));
      list.append(row);
    }
    sectionNode.append(list);
    return sectionNode;
  }

  function renderSheet() {
    if (!openState) return;
    const t = state.threads.find((th) => key(th) === openState.scope);
    if (!t || state.page !== "live") {
      closeSheet();
      return;
    }
    const prs = prsOf(t);
    const issues = issuesOf(t);
    if (!prs.length && !issues.length) {
      closeSheet();
      return;
    }

    let pr = prs.find((p) => prId(p) === openState.prKey) || prs[0] || null;
    if (pr) openState.prKey = prId(pr);

    const prevBody = document.querySelector("#pr-sheet .pr-body");
    const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

    let wrap = document.getElementById("pr-sheet");
    if (!wrap) {
      wrap = el("div", "dialog-wrap");
      wrap.id = "pr-sheet";
      wrap.role = "dialog";
      wrap.setAttribute("aria-modal", "true");
      wrap.onclick = (event) => {
        if (event.target === wrap && performance.now() - openState.openedAt >= settleMs) closeSheet();
      };
      document.body.append(wrap);
    }

    const dialog = section("dialog pr-dialog");

    // Multi-PR switcher bar (e.g. stacked PRs) sits cleanly in the modal header.
    let tabs = null;
    if (prs.length > 1) {
      tabs = el("div", "pr-tabs");
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", "Linked pull requests");
      const stackOrder = pr?.stack?.layers?.map((l) => l.number) || [];
      const orderedPrs = stackOrder.length > 1
        ? prs.slice().sort((a, b) => {
            const ia = stackOrder.indexOf(a.number);
            const ib = stackOrder.indexOf(b.number);
            return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
          })
        : prs;
      for (const item of orderedPrs) {
        const active = pr && prId(item) === prId(pr);
        const tone = prTone(item);
        const tab = el("button", "pr-tab pr-tone-" + tone + (active ? " selected" : ""));
        tab.type = "button";
        tab.role = "tab";
        tab.dataset.prNumber = String(item.number);
        tab.setAttribute("aria-selected", String(active));
        tab.append(dot(), el("span", "", "#" + item.number));
        if (item.watching) {
          const tabWatch = icon("eye");
          tabWatch.classList.add("pr-watch-icon", "pr-tab-watch");
          tab.append(tabWatch);
        }
        tab.onclick = () => {
          if (!openState || prId(item) === openState.prKey) return;
          openState.prKey = prId(item);
          renderSheet();
          if (online(t)) loadChecks(t, item, false);
        };
        tabs.append(tab);
      }
    }

    const body = el("div", "pr-body scroll");

    if (pr) {
      const cached = checksCache.get(cacheKey(t, pr))?.data;
      const summary = cached?.summary;
      const title = pr.title || summary?.title || "Pull request #" + pr.number;
      const prState = cached?.state || summary?.state || pr.state || "open";
      const isDraft = pr.isDraft || Boolean(summary?.isDraft);
      const headBranch = pr.headBranch || summary?.headBranch;
      const baseBranch = pr.baseBranch || summary?.baseBranch;
      const mergeability = pr.mergeability || summary?.mergeability;
      const rebaseRequired = pr.rebaseRequired || Boolean(summary?.rebaseRequired);
      const reviewDecision = pr.reviewDecision || summary?.reviewDecision;
      const additions = pr.additions ?? summary?.additions;
      const deletions = pr.deletions ?? summary?.deletions;
      const changedFiles = pr.changedFiles ?? summary?.changedFiles;
      const prUrl = safeUrl(pr.url || summary?.url);

      const effectivePr = {
        ...pr,
        title,
        state: prState,
        isDraft,
        mergeability,
        rebaseRequired,
        reviewDecision,
      };
      wrap.setAttribute("aria-label", "Pull request #" + pr.number + ": " + title);

      const modalHead = line(
        "pr-modal-head",
        el("h2", "", "Pull request"),
        ...(tabs ? [tabs] : []),
        ...(pr.repository ? [el("span", "pr-modal-sub", pr.repository)] : []),
      );
      dialog.append(modalHead);

      const headTop = line(
        "pr-head-top",
        el("span", "pr-badge " + stateBadgeClass(effectivePr), stateBadgeText(effectivePr)),
        ...(prs.length <= 1 ? [el("span", "pr-head-num", "#" + pr.number)] : []),
      );
      if (pr.watching) {
        const pillWatch = icon("eye");
        pillWatch.classList.add("pr-watch-icon");
        const watchPill = line(
          "pr-watching-pill",
          pillWatch,
          el("span", "", pr.watchUntil === "merged" ? "Watching until merge" : "Watching checks"),
        );
        headTop.append(watchPill);
      }
      if (pr.stack?.layers?.length > 1) {
        const idx = pr.stack.layers.findIndex((l) => l.number === pr.number);
        const stackText = idx >= 0
          ? "Stack " + (idx + 1) + "/" + pr.stack.layers.length
          : "Stack · " + pr.stack.layers.length + " PRs";
        headTop.append(el("span", "pr-stack-pill", stackText));
      }

      const heading = el("h3", "pr-title", title);

      const meta = line("pr-meta-row");
      if (headBranch || baseBranch) {
        const branches = el("span", "pr-branches", (headBranch || "?") + " → " + (baseBranch || "?"));
        branches.title = branches.textContent;
        meta.append(branches);
      }
      if (additions !== null && additions !== undefined || deletions !== null && deletions !== undefined || changedFiles !== null && changedFiles !== undefined) {
        const stat = el("span", "pr-diffstat");
        if (additions !== null && additions !== undefined)
          stat.append(el("span", "changes-add", "+" + numFmt.format(additions)));
        if (deletions !== null && deletions !== undefined)
          stat.append(el("span", "changes-del", "−" + numFmt.format(deletions)));
        if (changedFiles !== null && changedFiles !== undefined)
          stat.append(el("span", "pr-files-count", "· " + numFmt.format(changedFiles) + (changedFiles === 1 ? " file" : " files")));
        meta.append(stat);
      }
      const reviewText = reviewLabel(reviewDecision);
      if (reviewText) {
        meta.append(el("span", "pr-review-pill review-" + reviewDecision, reviewText));
      }

      const header = el("div", "pr-head");
      header.append(headTop, heading);
      if (meta.childElementCount) header.append(meta);

      if (mergeability === "conflicting" || rebaseRequired) {
        const alertText =
          mergeability === "conflicting" && rebaseRequired
            ? "Merge conflicts detected and rebase onto base branch is required."
            : mergeability === "conflicting"
              ? "Merge conflicts must be resolved before merging."
              : "Branch needs rebase onto base branch.";
        const banner = el("div", "pr-banner " + (mergeability === "conflicting" ? "conflict" : "warn"), alertText);
        banner.setAttribute("role", "status");
        header.append(banner);
      }

      dialog.append(header);
      body.append(renderChecksSection(t, effectivePr));
      if (issues.length) {
        body.classList.add("pr-body-split");
        body.append(renderIssuesSection(issues));
      }
      dialog.append(body);

      const foot = line("modal-foot pr-foot");
      const closeBtn = btn("Close", () => {
        if (performance.now() - openState.openedAt < settleMs) return;
        closeSheet();
      }, "pill");
      foot.append(closeBtn);

      if (prState === "open" && !t.readOnly) {
        const disabled = !online(t) || openState.watchingBusy;
        if (pr.watching) {
          const unwatchBtn = btn(
            openState.watchingBusy ? "Updating…" : "Unwatch PR",
            () => toggleWatch(t, pr, false),
            "pill pr-watch-btn",
            "eye",
            disabled,
          );
          unwatchBtn.id = "pr-unwatch-btn";
          foot.append(unwatchBtn);
        } else {
          const watchChecksBtn = btn(
            openState.watchingBusy ? "Updating…" : "Watch checks",
            () => toggleWatch(t, pr, true, "checks"),
            "pill pr-watch-btn",
            "eye",
            disabled,
          );
          watchChecksBtn.id = "pr-watch-checks-btn";
          const watchMergeBtn = btn(
            openState.watchingBusy ? "Updating…" : "Watch merge",
            () => toggleWatch(t, pr, true, "merged"),
            "pill pr-watch-btn",
            "eye",
            disabled,
          );
          watchMergeBtn.id = "pr-watch-merge-btn";
          foot.append(watchChecksBtn, watchMergeBtn);
        }
      } else if (prState === "open" && t.readOnly) {
        foot.append(el("span", "pr-readonly-note", "Subagents are read-only"));
      }

      if (prUrl) {
        const openBtn = btn("Open PR", () => openExternal(prUrl), "pill primary pr-open-btn", "external");
        openBtn.id = "pr-open-btn";
        foot.append(openBtn);
      }
      dialog.append(foot);
    } else {
      // Issues-only sheet when thread has multiple linked issues and no PRs.
      wrap.setAttribute("aria-label", "Linked issues");
      const modalHead = line(
        "pr-modal-head",
        el("h2", "", "Linked issues"),
        ...(t.title ? [el("span", "pr-modal-sub", t.title)] : []),
      );
      dialog.append(modalHead);
      body.append(renderIssuesSection(issues));
      dialog.append(body);
      const foot = line(
        "modal-foot pr-foot",
        btn("Close", () => {
          if (performance.now() - openState.openedAt < settleMs) return;
          closeSheet();
        }, "pill"),
      );
      dialog.append(foot);
    }

    wrap.replaceChildren(dialog);
    body.scrollTop = prevScrollTop;
    syncScrollFade(body);
  }

  function sync() {
    if (openState) renderSheet();
  }

  return {
    rowBadge,
    branchChip,
    prChip,
    issueChip,
    open: openSheet,
    close: closeSheet,
    sync,
  };
})();
