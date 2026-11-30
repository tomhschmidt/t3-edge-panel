"""Workspace Tools (Project File Explorer + Git Status & Quick Actions) and Environment Unpair
in WebKit against a mocked bridge at 2560x720 and 1280x360.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")

bridge = r'''
const nowIso = () => new Date().toISOString();
const row = (id, title, extra = {}) => ({
  id,
  environmentId: "mac",
  title,
  project: "Panel",
  projectId: "proj-1",
  projectIcon: { kind: "monogram", text: "PA", color: "blue" },
  providerLabel: "OpenAI Codex",
  modelLabel: "GPT-5.4",
  state: "idle",
  activeRunId: null,
  updatedAt: nowIso(),
  branch: null,
  isWorktree: false,
  pullRequests: [],
  issues: [],
  ...extra,
});

window.envs = [
  { id: "mac", name: "MacBook Pro", online: true, asOf: nowIso() },
  { id: "studio", name: "Mac Studio", online: false, asOf: nowIso(), error: "Offline" },
];

window.rows = [
  row("git-thread", "Ship workspace tools & git actions", {
    branch: "feat/workspace-tools",
    isWorktree: true,
  }),
  row("nogit-thread", "Draft release notes", {
    project: "Notes",
    projectId: "proj-notes",
    branch: null,
  }),
  row("subagent-thread", "Audit paths (subagent)", {
    readOnly: true,
    parentThreadId: "git-thread",
    branch: "feat/workspace-tools",
    isWorktree: true,
  }),
  row("offline-thread", "Remote studio build", {
    environmentId: "studio",
    branch: "feat/studio-build",
    isWorktree: false,
  }),
];

window.gitByThread = {
  "git-thread": {
    isRepo: true,
    branch: "feat/workspace-tools",
    upstream: "origin/feat/workspace-tools",
    hasUpstream: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    aheadCount: 1,
    behindCount: 2,
    hasChanges: true,
    changedFilesCount: 2,
    stagedCount: 0,
    unstagedCount: 2,
    untrackedCount: 0,
    insertions: 142,
    deletions: 7,
    files: [
      { path: "backend/workspace-tools.mjs", status: "modified", additions: 110, deletions: 7 },
      { path: "ui/workspace-tools.js", status: "added", additions: 32, deletions: 0 },
    ],
    filesTruncated: false,
  },
  "nogit-thread": {
    isRepo: false,
    branch: null,
    upstream: null,
    hasUpstream: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    aheadCount: 0,
    behindCount: 0,
    hasChanges: false,
    changedFilesCount: 0,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    insertions: 0,
    deletions: 0,
    files: [],
    filesTruncated: false,
  },
  "subagent-thread": {
    isRepo: true,
    branch: "feat/workspace-tools",
    upstream: "origin/feat/workspace-tools",
    hasUpstream: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    aheadCount: 1,
    behindCount: 0,
    hasChanges: true,
    changedFilesCount: 1,
    stagedCount: 0,
    unstagedCount: 1,
    untrackedCount: 0,
    insertions: 10,
    deletions: 2,
    files: [{ path: "README.md", status: "modified", additions: 10, deletions: 2 }],
    filesTruncated: false,
  },
};

window.calls = [];
window.copied = [];
window.openedLinks = [];

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op === "clipboard.copy") {
          copied.push(m.text);
          setTimeout(
            () => dispatchEvent(new CustomEvent("panel-native", {
              detail: { type: "clipboard", requestId: m.requestId, ok: true },
            })),
            10,
          );
          return;
        }
        if (m.op === "link.open") {
          openedLinks.push(m.url);
          return;
        }
        if (m.op !== "rpc") return;
        calls.push({ method: m.method, args: m.args });
        let result = null, error = null;

        if (m.method === "snapshot") {
          result = { environments: structuredClone(envs), threads: structuredClone(rows) };
        } else if (m.method === "thread") {
          result = {
            messages: [
              { id: "u1", role: "user", text: "Inspect project files and git status." },
              { id: "a1", role: "assistant", text: "Ready to review files and push changes." },
            ],
            approvals: [],
            questions: [],
            activeRunId: null,
          };
        } else if (m.method === "files.list") {
          const dir = m.args.directoryPath || "";
          if (dir === "backend") {
            result = {
              directoryPath: "backend",
              entries: [
                { path: "backend/tests", name: "tests", kind: "directory" },
                { path: "backend/backend.mjs", name: "backend.mjs", kind: "file" },
                { path: "backend/workspace-tools.mjs", name: "workspace-tools.mjs", kind: "file" },
              ],
              truncated: false,
            };
          } else {
            result = {
              directoryPath: "",
              entries: [
                { path: "backend", name: "backend", kind: "directory" },
                { path: "ui", name: "ui", kind: "directory" },
                { path: "logo.png", name: "logo.png", kind: "file" },
                { path: "huge.log", name: "huge.log", kind: "file" },
                { path: "README.md", name: "README.md", kind: "file" },
              ],
              truncated: false,
            };
          }
        } else if (m.method === "files.read") {
          const rel = m.args.relativePath;
          if (rel === "logo.png") {
            result = { relativePath: rel, contents: "", byteLength: 4096, truncated: false, binary: true };
          } else if (rel === "huge.log") {
            result = {
              relativePath: rel,
              contents: "2026-11-29 INFO start\n2026-11-29 INFO truncated tail line",
              byteLength: 524288,
              truncated: true,
              binary: false,
            };
          } else {
            const text = "// " + rel + "\nexport function greet(name) {\n  return 'hello ' + name + ' — ' + 'x'.repeat(120);\n}\n";
            result = { relativePath: rel, contents: text, byteLength: text.length, truncated: false, binary: false };
          }
        } else if (m.method === "git.status") {
          result = structuredClone(gitByThread[m.args.threadId] || gitByThread["nogit-thread"]);
        } else if (m.method === "git.pull") {
          const g = gitByThread[m.args.threadId];
          if (g) g.behindCount = 0;
          result = {
            status: "pulled",
            pullStatus: "pulled",
            summary: "Pulled latest changes on feat/workspace-tools.",
            git: structuredClone(g),
          };
        } else if (m.method === "git.action") {
          const g = gitByThread[m.args.threadId];
          if (g) {
            g.hasChanges = false;
            g.changedFilesCount = 0;
            g.insertions = 0;
            g.deletions = 0;
            g.files = [];
            g.aheadCount = 0;
          }
          result = {
            status: "ok",
            result: {
              action: m.args.action,
              commit: { status: "created", commitSha: "def5678", subject: m.args.commitMessage || "Auto commit" },
              push: { status: "pushed", branch: "feat/workspace-tools" },
              summary: "Committed & pushed: " + (m.args.commitMessage || "Auto commit"),
            },
            git: structuredClone(g),
          };
        } else if (m.method === "unpair") {
          envs = envs.filter(e => e.id !== m.args.environmentId);
          rows = rows.filter(r => r.environmentId !== m.args.environmentId);
          result = { ok: true };
        }

        setTimeout(
          () => dispatchEvent(new CustomEvent("panel-native", {
            detail: { type: "rpc", id: m.id, ...(error ? { error } : { result: structuredClone(result) }) },
          })),
          12,
        );
      },
    },
  },
};
'''


def select(pg, thread_id):
    pg.evaluate("id => { selectThread(state.threads.find(t => t.id === id)); }", thread_id)
    pg.wait_for_function(
        "id => current()?.id === id && document.querySelector('.title-card h1')?.textContent === current().title",
        arg=thread_id,
    )


def no_page_overflow(pg):
    return pg.evaluate(
        "document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight"
    )


def shot(pg, name, width):
    if shots:
        pg.screenshot(path=f"{shots}/wt-{name}-{width}.png")


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(
        headless=True,
        **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}),
    )
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length === 4")

        # 1. Tap interactive #branch-chip -> opens Workspace Tools on Git tab.
        select(pg, "git-thread")
        branch_chip = pg.locator("#branch-chip")
        branch_chip.wait_for()
        assert not branch_chip.is_disabled()
        branch_chip.click()

        page = pg.locator("#workspace-tools-page")
        page.wait_for()
        assert page.get_attribute("data-mode") == "git"
        pg.locator(".wt-git-branch", has_text="feat/workspace-tools").wait_for()
        git_text = page.inner_text()
        assert "origin/feat/workspace-tools" in git_text
        assert "1 ahead" in git_text and "2 behind" in git_text
        assert "workspace-tools.mjs" in git_text and "workspace-tools.js" in git_text
        assert no_page_overflow(pg), f"overflow on git view at {width}x{height}"
        shot(pg, "git", width)

        # 2. Two-tap confirmed Pull updates behind count and displays banner.
        pull_btn = pg.locator("#wt-git-pull-btn")
        pull_btn.click()
        assert pull_btn.get_attribute("data-confirming") == "true"
        assert pg.evaluate("calls.filter(c => c.method === 'git.pull').length") == 0
        pull_btn.click()
        pg.locator("#wt-git-banner", has_text="Pulled latest changes").wait_for()
        assert pg.evaluate("calls.filter(c => c.method === 'git.pull').length") == 1
        assert "2 behind" not in page.inner_text()

        # 3. Edit commit message via touch keyboard, then two-tap Commit & Push.
        pg.locator("#wt-commit-edit-btn").click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("Add Files & Git view")
        pg.locator(".key-head button", has_text="Done").click()
        pg.locator("#wt-commit-edit-btn", has_text="Add Files & Git view").wait_for()

        cp_btn = pg.locator("#wt-git-commit-push-btn")
        cp_btn.click()
        assert cp_btn.get_attribute("data-confirming") == "true"
        cp_btn.click()
        pg.locator("#wt-git-banner", has_text="Committed & pushed: Add Files & Git view").wait_for()
        action_calls = pg.evaluate("calls.filter(c => c.method === 'git.action').map(c => c.args)")
        assert action_calls[-1]["action"] == "commit_push"
        assert action_calls[-1]["commitMessage"] == "Add Files & Git view"
        assert "Clean working tree" in page.inner_text()

        # 4. Switch to Files tab -> navigate into backend -> read file -> wrap & copy -> .. Up -> binary & truncated.
        pg.locator("#wt-tab-files").click()
        assert page.get_attribute("data-mode") == "files"
        pg.locator('.wt-entry[data-path="backend"]').wait_for()
        pg.locator('.wt-entry[data-path="backend"]').click()
        pg.locator("#wt-up-btn").wait_for()
        assert "Root" in pg.locator("#wt-breadcrumbs").inner_text()
        assert "backend" in pg.locator("#wt-breadcrumbs").inner_text()

        pg.locator('.wt-entry[data-path="backend/workspace-tools.mjs"]').click()
        pg.locator("#wt-code-scroll", has_text="export function greet").wait_for()
        assert no_page_overflow(pg), f"overflow on files view at {width}x{height}"
        shot(pg, "files", width)

        wrap_btn = pg.locator("#wt-wrap-btn")
        assert wrap_btn.get_attribute("aria-pressed") == "false"
        wrap_btn.click()
        assert wrap_btn.get_attribute("aria-pressed") == "true"
        assert "wrap" in pg.locator("#wt-code-scroll").get_attribute("class")

        pg.locator("#wt-copy-btn").click()
        pg.locator("#wt-copy-btn", has_text="Copied").wait_for()
        assert "export function greet" in pg.evaluate("copied.at(-1)")

        # Go back up to Root and inspect binary & truncated files.
        pg.locator("#wt-up-btn").click()
        pg.locator('.wt-entry[data-path="logo.png"]').wait_for()
        pg.locator('.wt-entry[data-path="logo.png"]').click()
        pg.locator(".wt-binary-notice", has_text="Binary file").wait_for()
        assert pg.locator("#wt-copy-btn").is_disabled()

        pg.locator('.wt-entry[data-path="huge.log"]').click()
        pg.locator(".wt-notice-band", has_text="Truncated").wait_for()
        assert no_page_overflow(pg)

        # Back to live thread view.
        pg.locator("#wt-back-btn").click()
        pg.locator(".title-card").wait_for()

        # 5. Non-Git thread: open Files & Git via Thread Actions (...) sheet.
        select(pg, "nogit-thread")
        assert pg.locator("#branch-chip").count() == 0
        pg.locator("#thread-actions-btn").click()
        pg.locator("#thread-actions-sheet").wait_for()
        pg.wait_for_timeout(450)
        pg.locator('#thread-actions-sheet [data-action="workspace-tools"]').click()
        page.wait_for()
        assert page.get_attribute("data-mode") == "files"
        pg.locator('.wt-entry[data-path="README.md"]').wait_for()
        assert no_page_overflow(pg)
        pg.locator("#wt-back-btn").click()

        # 6. Read-only subagent: Git actions disabled, Files browsing works.
        select(pg, "subagent-thread")
        pg.locator("#branch-chip").click()
        page.wait_for()
        pg.locator(".wt-guard-note", has_text="Subagents are read-only").wait_for()
        pg.wait_for_function("!document.querySelector('#wt-git-refresh-btn')?.disabled")
        assert pg.locator("#wt-git-pull-btn").is_disabled()
        assert pg.locator("#wt-git-commit-btn").is_disabled()
        assert pg.locator("#wt-git-push-btn").is_disabled()
        assert pg.locator("#wt-git-commit-push-btn").is_disabled()
        assert pg.locator("#wt-git-commit-push-pr-btn").is_disabled()
        assert not pg.locator("#wt-git-refresh-btn").is_disabled()
        pg.locator("#wt-tab-files").click()
        pg.locator('.wt-entry[data-path="README.md"]').wait_for()
        pg.locator("#wt-back-btn").click()

        # 7. Offline thread: #branch-chip is disabled.
        select(pg, "offline-thread")
        assert pg.locator("#branch-chip").is_disabled()

        # 8. Setup page -> Environment Unpair confirmation & removal.
        pg.evaluate("openSetup()")
        pg.locator(".setup").wait_for()
        remove_studio = pg.locator('.host-remove[data-env-id="studio"]')
        remove_studio.wait_for()
        assert remove_studio.bounding_box()["height"] >= 44
        assert no_page_overflow(pg), f"overflow on setup page at {width}x{height}"
        shot(pg, "setup", width)

        # Cancel modal keeps environment.
        remove_studio.click()
        dialog = pg.locator(".dialog-wrap")
        dialog.wait_for()
        assert "Remove environment?" in dialog.inner_text()
        dialog.locator("button", has_text="Cancel").click()
        assert pg.locator('.host-remove[data-env-id="studio"]').count() == 1
        assert pg.evaluate("calls.filter(c => c.method === 'unpair').length") == 0

        # Confirm modal invokes unpair and removes row.
        remove_studio.click()
        dialog.wait_for()
        dialog.locator("button", has_text="Remove").click()
        pg.wait_for_function("document.querySelectorAll('.host-remove').length === 1")
        unpair_calls = pg.evaluate("calls.filter(c => c.method === 'unpair').map(c => c.args)")
        assert unpair_calls == [{"environmentId": "studio"}]
        assert no_page_overflow(pg)
        assert errors == [], f"page errors: {errors}"

        context.close()
        print(
            width,
            height,
            "passed branch chip -> Git status/pull/commit+push, Files explorer/wrap/copy/binary/truncated, Thread Actions entry, read-only/offline guards, and environment unpair",
        )
    browser.close()
