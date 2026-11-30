"use strict";
// Read-only Project File Explorer (files.list / files.read) and
// Git Working-Tree Status & Quick Actions (git.status / git.pull / git.action).
// Full-screen touch view (state.page === "files") matching the split-pane pattern of changes.js.
const PanelWorkspaceTools = (() => {
  const numFmt = new Intl.NumberFormat();
  const CONFIRM_MS = 5000;
  const pendingCopies = new Map();
  let session = null;
  let wrap = false;

  window.addEventListener("panel-native", (event) => {
    const d = event.detail || {};
    if (d.type !== "clipboard" || !d.requestId) return;
    const entry = pendingCopies.get(d.requestId);
    if (!entry) return;
    pendingCopies.delete(d.requestId);
    clearTimeout(entry.timer);
    entry.done(d.ok !== false);
  });

  function copyToClipboard(text, onDone) {
    const id = "wt-copy-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    const finish = (ok) => {
      const e = pendingCopies.get(id);
      if (e) {
        pendingCopies.delete(id);
        clearTimeout(e.timer);
      }
      onDone(ok);
    };
    const channel = window.webkit?.messageHandlers?.panel;
    if (channel) {
      pendingCopies.set(id, {
        done: finish,
        timer: setTimeout(() => finish(false), 3500),
      });
      try {
        channel.postMessage({ op: "clipboard.copy", requestId: id, text });
      } catch {
        finish(false);
      }
      return;
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => finish(true),
        () => finish(false),
      );
      return;
    }
    finish(false);
  }

  function formatBytes(n) {
    if (!Number.isFinite(n) || n < 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(1) + " MB";
  }

  function statusMark(status) {
    return (
      {
        added: "A",
        deleted: "D",
        renamed: "R",
        copied: "C",
        untracked: "?",
        conflicted: "U",
        staged: "S",
        modified: "M",
      }[status] || "M"
    );
  }

  function contextText(t) {
    return [env(t)?.name || t.environmentId, t.project].filter(Boolean).join(" / ");
  }

  function ensureSession(t, mode) {
    const scope = key(t);
    if (!session || session.scope !== scope) {
      clearConfirm();
      session = {
        scope,
        mode: mode || "files",
        // Files tab state
        dir: "",
        entries: [],
        entriesTruncated: false,
        entriesLoading: false,
        entriesLoaded: false,
        entriesError: "",
        listToken: 0,
        selectedFile: null,
        fileData: null,
        fileLoading: false,
        fileError: "",
        fileToken: 0,
        copied: false,
        copiedTimer: null,
        entriesTop: 0,
        codeTop: 0,
        codeLeft: 0,
        // Git tab state
        git: null,
        gitLoading: false,
        gitLoaded: false,
        gitError: "",
        gitToken: 0,
        commitMessage: "",
        confirmAction: null,
        confirmTimer: null,
        actionBusy: "",
        banner: null, // { tone: "ok"|"error"|"working", text, prUrl? }
        gitFilesTop: 0,
      };
    } else if (mode) {
      session.mode = mode;
    }
    return session;
  }

  function clearConfirm() {
    if (!session) return;
    clearTimeout(session.confirmTimer);
    session.confirmTimer = null;
    session.confirmAction = null;
  }

  function armConfirm(actionKey) {
    const s = session;
    if (!s) return;
    clearTimeout(s.confirmTimer);
    s.confirmAction = actionKey;
    s.confirmTimer = setTimeout(() => {
      if (session === s && s.confirmAction === actionKey) {
        s.confirmAction = null;
        s.confirmTimer = null;
        redraw();
      }
    }, CONFIRM_MS);
    redraw();
  }

  function redraw() {
    if (state.page === "files") render();
  }

  function open(t, mode = "files") {
    if (!t || state.busy) return;
    const s = ensureSession(t, mode);
    clearConfirm();
    go("files");
    if (mode === "git") {
      loadGit(true);
      if (!s.entriesLoaded && !s.entriesLoading) loadDir(s.dir);
    } else {
      if (!s.entriesLoaded && !s.entriesLoading) loadDir(s.dir);
      if (!s.gitLoaded && !s.gitLoading) loadGit(true);
    }
  }

  function openFiles(t) {
    open(t, "files");
  }

  function openGit(t) {
    open(t, "git");
  }

  function close() {
    clearConfirm();
    if (session) {
      session.listToken++;
      session.fileToken++;
      session.gitToken++;
    }
    if (state.page === "files") go("live");
  }

  function switchMode(mode) {
    const s = session;
    if (!s || s.mode === mode) return;
    clearConfirm();
    s.mode = mode;
    redraw();
    if (mode === "files" && !s.entriesLoaded && !s.entriesLoading) loadDir(s.dir);
    if (mode === "git" && !s.gitLoaded && !s.gitLoading) loadGit(false);
  }

  async function loadDir(dirPath) {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope) return;
    s.dir = dirPath || "";
    s.entriesTop = 0;
    if (!online(t)) {
      s.entriesLoading = false;
      s.entriesError = (env(t)?.name || t.environmentId) + " is offline. Reconnect to browse files.";
      redraw();
      return;
    }
    const token = ++s.listToken;
    s.entriesLoading = true;
    s.entriesError = "";
    redraw();
    try {
      const data = await rpc("files.list", {
        ...target(t),
        ...(s.dir ? { directoryPath: s.dir } : {}),
      });
      if (session !== s || token !== s.listToken) return;
      s.dir = typeof data?.directoryPath === "string" ? data.directoryPath : s.dir;
      s.entries = Array.isArray(data?.entries) ? data.entries : [];
      s.entriesTruncated = Boolean(data?.truncated);
      s.entriesLoaded = true;
      s.entriesError = "";
    } catch (e) {
      if (session !== s || token !== s.listToken) return;
      s.entriesError = err(e);
    } finally {
      if (session === s && token === s.listToken) {
        s.entriesLoading = false;
        redraw();
      }
    }
  }

  async function readFile(relativePath) {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope || !relativePath) return;
    s.selectedFile = relativePath;
    s.codeTop = 0;
    s.codeLeft = 0;
    s.copied = false;
    clearTimeout(s.copiedTimer);
    if (!online(t)) {
      s.fileLoading = false;
      s.fileData = null;
      s.fileError = (env(t)?.name || t.environmentId) + " is offline. Reconnect to read files.";
      redraw();
      return;
    }
    const token = ++s.fileToken;
    s.fileLoading = true;
    s.fileError = "";
    s.fileData = null;
    redraw();
    try {
      const data = await rpc("files.read", { ...target(t), relativePath });
      if (session !== s || token !== s.fileToken) return;
      s.fileData = data || null;
      s.fileError = "";
    } catch (e) {
      if (session !== s || token !== s.fileToken) return;
      s.fileError = err(e);
      s.fileData = null;
    } finally {
      if (session === s && token === s.fileToken) {
        s.fileLoading = false;
        redraw();
      }
    }
  }

  async function loadGit(quiet = false) {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope) return;
    if (!online(t)) {
      s.gitLoading = false;
      s.gitError = (env(t)?.name || t.environmentId) + " is offline. Reconnect to check Git status.";
      redraw();
      return;
    }
    const token = ++s.gitToken;
    s.gitLoading = true;
    s.gitError = "";
    if (!quiet || !s.git) redraw();
    try {
      const data = await rpc("git.status", target(t));
      if (session !== s || token !== s.gitToken) return;
      s.git = data || null;
      s.gitLoaded = true;
      s.gitError = "";
    } catch (e) {
      if (session !== s || token !== s.gitToken) return;
      s.gitError = err(e);
    } finally {
      if (session === s && token === s.gitToken) {
        s.gitLoading = false;
        redraw();
      }
    }
  }

  async function runPull() {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope || s.actionBusy) return;
    if (!online(t) || t.readOnly) return;
    clearConfirm();
    s.actionBusy = "pull";
    s.banner = { tone: "working", text: "Pulling latest changes…" };
    redraw();
    try {
      const reply = await rpc("git.pull", target(t));
      if (session !== s) return;
      if (reply?.status === "pulled") {
        if (reply.git) {
          s.git = reply.git;
          s.gitLoaded = true;
          s.gitError = "";
        }
        const msg = reply.summary || "Pulled latest changes.";
        s.banner = { tone: "ok", text: msg };
        notification(msg, 4500, s.scope);
        scheduleRefresh();
      } else {
        const msg = reply?.error || "Pull failed.";
        s.banner = { tone: "error", text: msg };
        notification(msg, 6000, s.scope);
      }
    } catch (e) {
      if (session !== s) return;
      const msg = err(e);
      s.banner = { tone: "error", text: msg };
      notification(msg, 6000, s.scope);
    } finally {
      if (session === s) {
        s.actionBusy = "";
        redraw();
      }
    }
  }

  async function runGitAction(action, labelText) {
    const t = current();
    const s = session;
    if (!s || !t || key(t) !== s.scope || s.actionBusy) return;
    if (!online(t) || t.readOnly) return;
    clearConfirm();
    s.actionBusy = action;
    s.banner = { tone: "working", text: "Running " + labelText + "…" };
    redraw();
    try {
      const msgText = s.commitMessage.trim();
      const reply = await rpc("git.action", {
        ...target(t),
        action,
        ...(msgText ? { commitMessage: msgText } : {}),
        clientId: guid(),
      });
      if (session !== s) return;
      if (reply?.status === "ok") {
        if (reply.git) {
          s.git = reply.git;
          s.gitLoaded = true;
          s.gitError = "";
        }
        if (action === "commit" || action === "commit_push" || action === "commit_push_pr") {
          s.commitMessage = "";
        }
        const summary = reply.result?.summary || labelText + " completed.";
        const prUrl = reply.result?.pr?.url || null;
        s.banner = { tone: "ok", text: summary, prUrl };
        notification(summary, 5000, s.scope);
        scheduleRefresh();
      } else {
        const msg = reply?.error || labelText + " failed.";
        s.banner = { tone: "error", text: msg };
        notification(msg, 6000, s.scope);
      }
    } catch (e) {
      if (session !== s) return;
      const msg = err(e);
      s.banner = { tone: "error", text: msg };
      notification(msg, 6000, s.scope);
    } finally {
      if (session === s) {
        s.actionBusy = "";
        redraw();
      }
    }
  }

  function handleConfirmedAction(actionKey, runner) {
    const s = session;
    if (!s || s.actionBusy) return;
    if (s.confirmAction === actionKey) {
      runner();
    } else {
      armConfirm(actionKey);
    }
  }

  function editCommitMessage() {
    const s = session;
    if (!s || s.actionBusy) return;
    clearConfirm();
    openKeyboard("Commit message", s.commitMessage || "", (value) => {
      if (session === s) {
        s.commitMessage = String(value || "").trim();
      }
      go("files");
    });
  }

  function jumpToFileFromGit(filePath) {
    const s = session;
    if (!s || !filePath) return;
    const slash = filePath.lastIndexOf("/");
    const parent = slash >= 0 ? filePath.slice(0, slash) : "";
    s.mode = "files";
    redraw();
    if (!s.entriesLoaded || s.dir !== parent) {
      void loadDir(parent);
    }
    void readFile(filePath);
  }

  function renderTopBar(t) {
    const s = session;
    const bar = section("inset wt-topbar");
    const titleBox = line(
      "wt-title-box",
      el("h1", "wt-title", t.title || "Untitled thread"),
      el("span", "wt-context", contextText(t)),
    );

    const tabs = line("wt-tabs");
    tabs.setAttribute("role", "tablist");
    const filesTab = btn("Files", () => switchMode("files"), "pill wt-tab" + (s.mode === "files" ? " active" : ""), "projects");
    filesTab.id = "wt-tab-files";
    filesTab.setAttribute("aria-pressed", String(s.mode === "files"));
    tabs.append(filesTab);

    const showGitTab = s.mode === "git" || s.git?.isRepo !== false;
    if (showGitTab) {
      const gitTab = btn("Git", () => switchMode("git"), "pill wt-tab" + (s.mode === "git" ? " active" : ""), "branch");
      gitTab.id = "wt-tab-git";
      gitTab.setAttribute("aria-pressed", String(s.mode === "git"));
      tabs.append(gitTab);
    }

    const backBtn = btn("Back", close, "pill wt-back", "back");
    backBtn.id = "wt-back-btn";
    bar.append(titleBox, tabs, backBtn);
    return bar;
  }

  function renderBreadcrumbs() {
    const s = session;
    const nav = el("nav", "wt-breadcrumbs scroll");
    nav.id = "wt-breadcrumbs";
    nav.setAttribute("aria-label", "Directory path");
    const parts = s.dir ? s.dir.split("/") : [];

    const isRootCurrent = !parts.length;
    const rootEl = el(isRootCurrent ? "span" : "button", "wt-crumb" + (isRootCurrent ? " current" : ""), "Root");
    rootEl.dataset.dir = "";
    if (isRootCurrent) {
      rootEl.setAttribute("aria-current", "location");
    } else {
      rootEl.type = "button";
      rootEl.onclick = () => {
        if (s.dir !== "") loadDir("");
      };
    }
    nav.append(rootEl);

    let acc = "";
    parts.forEach((seg, idx) => {
      acc = acc ? acc + "/" + seg : seg;
      const targetDir = acc;
      const isLast = idx === parts.length - 1;
      const sep = el("span", "wt-crumb-sep", "/");
      sep.setAttribute("aria-hidden", "true");
      const node = el(isLast ? "span" : "button", "wt-crumb" + (isLast ? " current" : ""), seg);
      node.dataset.dir = targetDir;
      if (isLast) {
        node.setAttribute("aria-current", "location");
      } else {
        node.type = "button";
        node.onclick = () => {
          if (s.dir !== targetDir) loadDir(targetDir);
        };
      }
      nav.append(sep, node);
    });
    return nav;
  }

  function renderFileLines(contents) {
    const node = el("div", "wt-lines");
    const lines = contents === "" ? [""] : contents.replace(/\r?\n$/, "").split("\n");
    node.style.setProperty("--digits", String(Math.max(1, lines.length)).length);
    for (let i = 0; i < lines.length; i++) {
      const row = el("div", "wt-row");
      const num = el("span", "wt-num", String(i + 1));
      num.setAttribute("aria-hidden", "true");
      const code = el("span", "wt-code", lines[i].replace(/\r$/, ""));
      row.append(num, code);
      node.append(row);
    }
    return node;
  }

  function renderFilesPane(t) {
    const s = session;
    const split = line("wt-split");

    // Left pane: directory browser
    const left = section("cell wt-files-rail");
    const railHead = line("wt-rail-head", renderBreadcrumbs());
    if (s.dir) {
      const slash = s.dir.lastIndexOf("/");
      const parent = slash >= 0 ? s.dir.slice(0, slash) : "";
      const upBtn = btn(".. Up", () => loadDir(parent), "pill wt-up-btn");
      upBtn.id = "wt-up-btn";
      railHead.append(upBtn);
    }
    left.append(railHead);

    const list = line("wt-entries scroll");
    list.id = "wt-entries";
    list.setAttribute("aria-label", "Project files");
    if (s.entriesLoading && !s.entries.length) {
      list.append(el("div", "wt-empty", "Loading files…"));
    } else if (s.entriesError) {
      const retry = btn("Retry", () => loadDir(s.dir), "pill", "retry", !online(t));
      list.append(line("wt-empty", el("span", "", s.entriesError), retry));
    } else if (!s.entries.length) {
      list.append(el("div", "wt-empty", "Empty directory"));
    } else {
      for (const entry of s.entries) {
        const isDir = entry.kind === "directory";
        const isSelected = !isDir && entry.path === s.selectedFile;
        const b = el(
          "button",
          "wt-entry" + (isDir ? " is-dir" : " is-file") + (isSelected ? " selected" : "") + (entry.ignored ? " is-ignored" : ""),
        );
        b.type = "button";
        b.dataset.path = entry.path;
        b.dataset.kind = entry.kind;
        b.setAttribute("aria-pressed", String(isSelected));
        b.append(icon(isDir ? "projects" : "file"), el("span", "wt-entry-name", entry.name));
        if (isDir) {
          const chev = icon("chevronRight");
          chev.classList.add("wt-entry-chev");
          b.append(chev);
        }
        b.onclick = () => (isDir ? loadDir(entry.path) : readFile(entry.path));
        list.append(b);
      }
      if (s.entriesTruncated) {
        list.append(el("p", "wt-note", "Directory listing truncated."));
      }
    }
    left.append(list);

    // Right pane: read-only file viewer
    const right = section("cell wt-viewer-pane");
    if (!s.selectedFile) {
      right.append(
        line(
          "wt-empty wt-empty-viewer",
          el("strong", "", "Select a file to view"),
          el("span", "", "Read-only preview. Tap any folder to navigate or file to inspect."),
        ),
      );
    } else {
      const slash = s.selectedFile.lastIndexOf("/");
      const dirPart = slash >= 0 ? s.selectedFile.slice(0, slash + 1) : "";
      const namePart = slash >= 0 ? s.selectedFile.slice(slash + 1) : s.selectedFile;
      const pathHeading = el("div", "wt-file-path");
      pathHeading.title = s.selectedFile;
      if (dirPart) pathHeading.append(el("span", "wt-file-dir", dirPart));
      pathHeading.append(el("strong", "wt-file-name", namePart));

      const meta = line("wt-file-meta");
      if (s.fileData && !s.fileLoading) {
        if (s.fileData.byteLength > 0) meta.append(el("span", "wt-tag", formatBytes(s.fileData.byteLength)));
        if (s.fileData.binary) meta.append(el("span", "wt-tag warn", "Binary"));
        if (s.fileData.truncated) meta.append(el("span", "wt-tag warn", "Truncated"));
      }

      const wrapBtn = btn(wrap ? "Wrap: On" : "Wrap: Off", () => {
        wrap = !wrap;
        redraw();
      }, "pill wt-viewer-btn");
      wrapBtn.id = "wt-wrap-btn";
      wrapBtn.setAttribute("aria-pressed", String(wrap));

      const canCopy = Boolean(s.fileData && !s.fileData.binary && !s.fileLoading && !s.fileError);
      const copyBtn = btn(
        s.copied ? "Copied" : "Copy",
        () => {
          if (!canCopy) return;
          copyToClipboard(s.fileData.contents || "", (ok) => {
            if (session !== s) return;
            if (ok) {
              s.copied = true;
              clearTimeout(s.copiedTimer);
              s.copiedTimer = setTimeout(() => {
                if (session === s) {
                  s.copied = false;
                  redraw();
                }
              }, 2000);
              notification("File contents copied.", 2500, s.scope);
              redraw();
            } else {
              notification("Clipboard unavailable.", 3500, s.scope);
            }
          });
        },
        "pill wt-viewer-btn" + (s.copied ? " primary" : ""),
        s.copied ? "ok" : null,
        !canCopy,
      );
      copyBtn.id = "wt-copy-btn";

      const head = section("inset wt-file-head", line("wt-file-head-left", pathHeading, meta), line("wt-file-head-actions", wrapBtn, copyBtn));
      right.append(head);

      if (s.fileData?.truncated && !s.fileData.binary) {
        const band = line(
          "wt-notice-band",
          el("strong", "", "Truncated"),
          el("span", "", "Showing first excerpt within preview size limit."),
        );
        band.setAttribute("role", "status");
        right.append(band);
      }

      const body = el("div", "wt-code-scroll scroll" + (wrap ? " wrap" : ""));
      body.id = "wt-code-scroll";
      body.setAttribute("role", "region");
      body.setAttribute("aria-label", "File contents of " + s.selectedFile);
      if (s.fileLoading) {
        body.append(el("div", "wt-empty", "Loading file…"));
      } else if (s.fileError) {
        const retry = btn("Retry", () => readFile(s.selectedFile), "pill", "retry", !online(t));
        body.append(line("wt-empty", el("span", "", s.fileError), retry));
      } else if (s.fileData?.binary) {
        body.append(
          line(
            "wt-empty wt-binary-notice",
            el("strong", "", "Binary file"),
            el("span", "", "Text preview is not available for binary files."),
          ),
        );
      } else if (s.fileData) {
        body.append(renderFileLines(s.fileData.contents || ""));
      }
      right.append(body);
    }

    split.append(left, right);
    return split;
  }

  function renderGitPane(t) {
    const s = session;
    const g = s.git;
    const isOnline = online(t);
    const isReadOnly = Boolean(t.readOnly);
    const split = line("wt-split wt-git-split");

    // Left pane: branch status + working tree files
    const left = section("cell wt-git-left");
    if (s.gitLoading && !g) {
      left.append(el("div", "wt-empty", "Checking Git status…"));
    } else if (s.gitError && !g) {
      const retry = btn("Retry", () => loadGit(false), "pill", "retry", !isOnline);
      left.append(line("wt-empty", el("span", "", s.gitError), retry));
    } else if (g && !g.isRepo) {
      left.append(
        line(
          "wt-empty",
          el("strong", "", "Not a Git repository"),
          el("span", "", "This project folder does not have Git initialized."),
          btn("Browse files", () => switchMode("files"), "pill primary", "projects"),
        ),
      );
    } else {
      const branchLabel = g?.branch || t.branch || "Detached HEAD";
      const summaryCard = section("inset wt-git-summary");
      const refreshBtn = btn(
        s.gitLoading ? "Refreshing…" : "Refresh",
        () => {
          clearConfirm();
          loadGit(false);
        },
        "pill wt-git-refresh-btn",
        "retry",
        !isOnline || Boolean(s.actionBusy) || s.gitLoading,
      );
      refreshBtn.id = "wt-git-refresh-btn";
      refreshBtn.setAttribute("aria-label", "Refresh");
      const branchLine = line(
        "wt-git-branch-line",
        icon("branch"),
        el("strong", "wt-git-branch", branchLabel),
        ...(t.isWorktree ? [el("span", "worktree-tag", "WT")] : []),
        refreshBtn,
      );
      const upstreamText = g?.upstream
        ? "Upstream: " + g.upstream
        : g?.hasUpstream
          ? "Upstream tracking active"
          : "No upstream branch";
      const pills = line("wt-git-pills");
      if (g) {
        if (g.aheadCount > 0) pills.append(el("span", "wt-pill ahead", "↑ " + numFmt.format(g.aheadCount) + " ahead"));
        if (g.behindCount > 0) pills.append(el("span", "wt-pill behind", "↓ " + numFmt.format(g.behindCount) + " behind"));
        if (g.aheadCount === 0 && g.behindCount === 0 && g.hasUpstream)
          pills.append(el("span", "wt-pill clean", "Up to date"));
        if (g.hasChanges) {
          pills.append(
            el(
              "span",
              "wt-pill dirty",
              numFmt.format(g.changedFilesCount) + (g.changedFilesCount === 1 ? " changed file" : " changed files"),
            ),
          );
          if (g.insertions > 0 || g.deletions > 0) {
            pills.append(
              line(
                "wt-git-diffstat",
                el("span", "changes-add", "+" + numFmt.format(g.insertions)),
                el("span", "changes-del", "−" + numFmt.format(g.deletions)),
              ),
            );
          }
        } else {
          pills.append(el("span", "wt-pill clean", "Clean working tree"));
        }
      }
      summaryCard.append(branchLine, el("div", "wt-git-upstream", upstreamText), pills);
      left.append(summaryCard);

      if (s.gitError) {
        left.append(line("wt-notice-band error", el("strong", "", "Status"), el("span", "", s.gitError)));
      }

      const filesBox = line("wt-git-files scroll");
      filesBox.id = "wt-git-files";
      filesBox.setAttribute("aria-label", "Working tree changed files");
      if (!g || (!g.hasChanges && !(g.files || []).length)) {
        filesBox.append(el("div", "wt-empty", "Working tree is clean."));
      } else if (!(g.files || []).length) {
        filesBox.append(el("div", "wt-empty", "Uncommitted changes present."));
      } else {
        for (const f of g.files) {
          const slash = f.path.lastIndexOf("/");
          const row = el("button", "wt-git-file");
          row.type = "button";
          row.dataset.path = f.path;
          const mark = el("span", "wt-git-mark " + (f.status || "modified"), statusMark(f.status));
          mark.setAttribute("aria-hidden", "true");
          const text = line(
            "wt-git-file-text",
            el("span", "wt-git-file-name", slash >= 0 ? f.path.slice(slash + 1) : f.path),
            ...(slash >= 0 ? [el("span", "wt-git-file-dir", f.path.slice(0, slash))] : []),
          );
          const stat = line(
            "wt-git-diffstat",
            ...(f.additions > 0 ? [el("span", "changes-add", "+" + numFmt.format(f.additions))] : []),
            ...(f.deletions > 0 ? [el("span", "changes-del", "−" + numFmt.format(f.deletions))] : []),
          );
          row.append(mark, text, stat);
          row.onclick = () => jumpToFileFromGit(f.path);
          filesBox.append(row);
        }
        if (g.filesTruncated) {
          filesBox.append(el("p", "wt-note", "Showing first " + g.files.length + " of " + g.changedFilesCount + " files."));
        }
      }
      left.append(filesBox);
    }

    // Right pane: quick actions & commit message
    const right = section("cell wt-git-right scroll");
    right.id = "wt-git-right";
    right.append(label("Quick actions"));

    if (!isOnline) {
      const note = line("wt-guard-note", el("span", "", "Environment is offline. Reconnect to run Git actions."));
      note.setAttribute("role", "status");
      right.append(note);
    } else if (isReadOnly) {
      const note = line("wt-guard-note", el("span", "", "Subagents are read-only. Run Git actions from the parent thread."));
      note.setAttribute("role", "status");
      right.append(note);
    }

    if (s.banner) {
      const banner = line("wt-git-banner " + s.banner.tone, el("span", "wt-git-banner-text", s.banner.text));
      banner.id = "wt-git-banner";
      banner.setAttribute("role", "status");
      if (s.banner.prUrl) {
        const openPr = btn("Open PR", () => native("link.open", { url: s.banner.prUrl }), "pill wt-banner-link", "external");
        banner.append(openPr);
      }
      right.append(banner);
    }

    const canMutate = Boolean(isOnline && !isReadOnly && !s.actionBusy && g?.isRepo !== false);
    const hasChanges = Boolean(g?.hasChanges);

    // Commit message input trigger
    const msgWrap = section("inset wt-commit-box");
    const msgHead = line("wt-commit-head", el("span", "wt-commit-label", "Commit message (optional)"));
    if (s.commitMessage && !s.actionBusy) {
      const clearBtn = btn("Clear", () => {
        s.commitMessage = "";
        redraw();
      }, "pill wt-commit-clear");
      clearBtn.id = "wt-commit-clear-btn";
      msgHead.append(clearBtn);
    }
    const msgBtn = el("button", "wt-commit-field" + (s.commitMessage ? " has-text" : ""));
    msgBtn.type = "button";
    msgBtn.id = "wt-commit-edit-btn";
    msgBtn.disabled = !canMutate;
    msgBtn.textContent = s.commitMessage || "Tap to enter a commit message…";
    msgBtn.onclick = editCommitMessage;
    msgWrap.append(msgHead, msgBtn);
    right.append(msgWrap);

    // Action buttons with two-tap confirmation for mutating commands, grouped into
    // single-step actions (3-col) and combined workflows (2-col).
    function actionBtn({ id, keyName, labelText, confirmText, glyph, primary, disabled, onConfirm }) {
      const armed = s.confirmAction === keyName;
      const busy = s.actionBusy === keyName;
      const b = btn(
        busy ? labelText + "…" : armed ? confirmText : labelText,
        () => handleConfirmedAction(keyName, onConfirm),
        "pill wt-git-btn" + (armed ? " confirming warn" : primary ? " primary" : ""),
        glyph,
        disabled,
      );
      b.id = id;
      b.dataset.gitAction = keyName;
      b.dataset.confirming = armed ? "true" : "false";
      return b;
    }

    const singleActions = line(
      "wt-git-actions wt-git-actions-single",
      actionBtn({
        id: "wt-git-pull-btn",
        keyName: "pull",
        labelText: g?.behindCount > 0 ? "Pull (" + g.behindCount + ")" : "Pull",
        confirmText: "Confirm Pull",
        glyph: "latest",
        primary: Boolean(canMutate && g?.behindCount > 0 && !hasChanges && !(g?.aheadCount > 0)),
        disabled: !canMutate,
        onConfirm: runPull,
      }),
      actionBtn({
        id: "wt-git-commit-btn",
        keyName: "commit",
        labelText: "Commit",
        confirmText: "Confirm Commit",
        glyph: "ok",
        primary: false,
        disabled: !canMutate || !hasChanges,
        onConfirm: () => runGitAction("commit", "Commit"),
      }),
      actionBtn({
        id: "wt-git-push-btn",
        keyName: "push",
        labelText: g?.aheadCount > 0 ? "Push (" + g.aheadCount + ")" : "Push",
        confirmText: "Confirm Push",
        glyph: "send",
        primary: false,
        disabled: !canMutate,
        onConfirm: () => runGitAction("push", "Push"),
      }),
    );

    const combinedSection = line(
      "wt-git-combined",
      el("span", "label wt-git-sublabel", "Combined"),
      line(
        "wt-git-actions wt-git-actions-combined",
        actionBtn({
          id: "wt-git-commit-push-btn",
          keyName: "commit_push",
          labelText: "Commit & Push",
          confirmText: "Confirm Commit & Push",
          glyph: "send",
          primary: Boolean(canMutate && (hasChanges || g?.aheadCount > 0)),
          disabled: !canMutate || (!hasChanges && !(g?.aheadCount > 0)),
          onConfirm: () => runGitAction("commit_push", "Commit & Push"),
        }),
        actionBtn({
          id: "wt-git-commit-push-pr-btn",
          keyName: "commit_push_pr",
          labelText: "Commit, Push & PR",
          confirmText: "Confirm Commit, Push & PR",
          glyph: "pr",
          primary: false,
          disabled: !canMutate,
          onConfirm: () => runGitAction("commit_push_pr", "Commit, Push & PR"),
        }),
      ),
    );

    right.append(singleActions, combinedSection);
    split.append(left, right);
    return split;
  }

  function draw() {
    const t = current();
    const s = session;
    if (!t || !s || s.scope !== key(t)) {
      session = null;
      state.page = "live";
      live();
      return;
    }

    const page = section("full wt-page");
    page.id = "workspace-tools-page";
    page.dataset.mode = s.mode;
    page.append(renderTopBar(t), s.mode === "git" ? renderGitPane(t) : renderFilesPane(t));
    app.append(page);

    const entriesEl = document.getElementById("wt-entries");
    if (entriesEl) {
      entriesEl.scrollTop = s.entriesTop;
      entriesEl.addEventListener("scroll", () => { if (session === s) s.entriesTop = entriesEl.scrollTop; }, { passive: true });
    }
    const codeEl = document.getElementById("wt-code-scroll");
    if (codeEl) {
      codeEl.scrollTop = s.codeTop;
      codeEl.scrollLeft = s.codeLeft;
      const updateCodeFade = () => {
        codeEl.classList.toggle(
          "can-scroll-down",
          codeEl.scrollTop + codeEl.clientHeight < codeEl.scrollHeight - 4,
        );
      };
      updateCodeFade();
      codeEl.addEventListener(
        "scroll",
        () => {
          if (session !== s) return;
          s.codeTop = codeEl.scrollTop;
          s.codeLeft = codeEl.scrollLeft;
          updateCodeFade();
        },
        { passive: true },
      );
    }
    const gitFilesEl = document.getElementById("wt-git-files");
    if (gitFilesEl) {
      gitFilesEl.scrollTop = s.gitFilesTop;
      gitFilesEl.addEventListener("scroll", () => { if (session === s) s.gitFilesTop = gitFilesEl.scrollTop; }, { passive: true });
    }
  }

  return { open, openFiles, openGit, close, render: draw };
})();
