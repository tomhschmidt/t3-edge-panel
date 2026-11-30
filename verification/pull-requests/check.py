"""Git branch/worktree indicators, linked PRs & CI checks drawer, PR watch toggle,
and linked issues in WebKit against a mocked bridge at 2560x720 and 1280x360.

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
  project: "Relay",
  projectId: "relay",
  projectIcon: { kind: "monogram", text: "RE", color: "green" },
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

const stackObj = {
  number: 7,
  base: "main",
  url: "https://github.com/acme/relay/pull/42",
  layers: [
    { number: 41, headBranch: "feat/base-types", state: "merged" },
    { number: 42, headBranch: "feat/pr-drawer", state: "open" },
  ],
};

window.envOnline = { mac: true, offlineHost: false };
window.rows = [
  row("stacked", "Implement PR drawer & CI checks", {
    branch: "feat/pr-drawer",
    isWorktree: true,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/relay",
        number: 42,
        url: "https://github.com/acme/relay/pull/42",
        title: "Add PR checks drawer and watch toggle",
        state: "open",
        isDraft: false,
        headBranch: "feat/pr-drawer",
        baseBranch: "feat/base-types",
        checksState: "failing",
        reviewDecision: "changes-requested",
        mergeability: "conflicting",
        rebaseRequired: true,
        additions: 320,
        deletions: 18,
        changedFiles: 7,
        watching: false,
        watchUntil: null,
        stack: stackObj,
      },
      {
        host: "github.com",
        repository: "acme/relay",
        number: 41,
        url: "https://github.com/acme/relay/pull/41",
        title: "Base schema types for PR links",
        state: "merged",
        isDraft: false,
        headBranch: "feat/base-types",
        baseBranch: "main",
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
        rebaseRequired: false,
        additions: 95,
        deletions: 4,
        changedFiles: 3,
        watching: false,
        watchUntil: null,
        stack: stackObj,
      },
    ],
    issues: [
      {
        displayKey: "ENG-401",
        title: "Reach PR drawer parity on EDGE panel",
        url: "https://linear.app/acme/issue/ENG-401",
        tracker: "linear",
      },
      {
        displayKey: "#88",
        title: "Track CI checks in touch UI",
        url: "https://github.com/acme/relay/issues/88",
        tracker: "github",
      },
    ],
  }),
  row("single-issue", "Fix touch scroll inertia", {
    branch: "fix/scroll-inertia",
    isWorktree: false,
    pullRequests: [],
    issues: [
      {
        displayKey: "ENG-500",
        title: "Smooth out inertia scroll on EDGE",
        url: "https://linear.app/acme/issue/ENG-500",
        tracker: "linear",
      },
    ],
  }),
  row("legacy-server", "Check older server fallback", {
    branch: "chore/legacy-checks",
    isWorktree: false,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/relay",
        number: 77,
        url: "https://github.com/acme/relay/pull/77",
        title: "Compatibility PR on older server",
        state: "open",
        isDraft: true,
        headBranch: "chore/legacy-checks",
        baseBranch: "main",
        checksState: "passing",
        reviewDecision: "review-required",
        mergeability: "mergeable",
        rebaseRequired: false,
        additions: 12,
        deletions: 2,
        changedFiles: 1,
        watching: false,
        watchUntil: null,
        stack: null,
      },
    ],
  }),
  row("flaky-checks", "Retry flaky checks load", {
    branch: "fix/flaky-checks",
    isWorktree: false,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/relay",
        number: 83,
        url: "https://github.com/acme/relay/pull/83",
        title: "Flaky CI endpoint test",
        state: "open",
        isDraft: false,
        headBranch: "fix/flaky-checks",
        baseBranch: "main",
        checksState: "pending",
        reviewDecision: null,
        mergeability: "unknown",
        rebaseRequired: false,
        additions: 5,
        deletions: 1,
        changedFiles: 1,
        watching: false,
        watchUntil: null,
        stack: null,
      },
    ],
  }),
  row("subagent-pr", "Inspect PR checks (subagent)", {
    readOnly: true,
    parentThreadId: "stacked",
    branch: "feat/pr-drawer",
    isWorktree: true,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/relay",
        number: 42,
        url: "https://github.com/acme/relay/pull/42",
        title: "Add PR checks drawer and watch toggle",
        state: "open",
        isDraft: false,
        headBranch: "feat/pr-drawer",
        baseBranch: "feat/base-types",
        checksState: "passing",
        reviewDecision: "approved",
        mergeability: "mergeable",
        rebaseRequired: false,
        additions: 320,
        deletions: 18,
        changedFiles: 7,
        watching: false,
        watchUntil: null,
        stack: null,
      },
    ],
  }),
  row("offline-pr", "Offline remote worktree", {
    environmentId: "offlineHost",
    branch: "feat/remote-branch",
    isWorktree: true,
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/relay",
        number: 91,
        url: "https://github.com/acme/relay/pull/91",
        title: "Remote host PR while disconnected",
        state: "open",
        isDraft: false,
        headBranch: "feat/remote-branch",
        baseBranch: "main",
        checksState: "pending",
        reviewDecision: "review-required",
        mergeability: "mergeable",
        rebaseRequired: false,
        additions: 40,
        deletions: 5,
        changedFiles: 2,
        watching: false,
        watchUntil: null,
        stack: null,
      },
    ],
  }),
];

window.calls = [];
window.openedLinks = [];
window.flakyFailures = 1;

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op === "link.open") {
          openedLinks.push(m.url);
          return;
        }
        if (m.op !== "rpc") return;
        calls.push({ method: m.method, args: m.args });
        let result = null, error = null, delay = 15;

        if (m.method === "snapshot") {
          result = {
            environments: [
              { id: "mac", name: "MacBook", online: envOnline.mac },
              { id: "offlineHost", name: "Mac mini", online: envOnline.offlineHost },
            ],
            threads: rows,
          };
        } else if (m.method === "thread") {
          result = {
            messages: [
              { id: "u1", role: "user", text: "Check the pull request status." },
              { id: "a1", role: "assistant", text: "PR checks and issues are linked above." },
            ],
            approvals: [],
            questions: [],
            activeRunId: null,
          };
        } else if (m.method === "pr.checks") {
          const num = m.args.number;
          if (num === 77) {
            result = {
              supported: false,
              state: "open",
              checksState: "passing",
              observedAt: null,
              workflowApprovalsRequired: 0,
              checks: [],
              totalChecks: 0,
              truncated: false,
              summary: null,
            };
          } else if (num === 83 && flakyFailures > 0) {
            flakyFailures--;
            error = "Temporary GitHub API timeout.";
          } else if (num === 41) {
            result = {
              supported: true,
              state: "merged",
              checksState: "passing",
              observedAt: Date.now(),
              workflowApprovalsRequired: 0,
              checks: [
                { name: "Typecheck", status: "success", description: "0 errors", url: "https://github.com/acme/relay/runs/4101", required: true },
              ],
              totalChecks: 1,
              truncated: false,
              summary: null,
            };
          } else {
            result = {
              supported: true,
              state: "open",
              checksState: "failing",
              observedAt: Date.now(),
              workflowApprovalsRequired: 0,
              checks: [
                { name: "Unit tests", status: "success", description: "70 passed", url: "https://github.com/acme/relay/runs/4201", required: true },
                { name: "WebKit smoke", status: "failure", description: "1 assertion failed", url: "https://github.com/acme/relay/runs/4202", required: true },
                { name: "Build macOS app", status: "pending", description: "Running on arm64", url: null, required: false },
              ],
              totalChecks: 3,
              truncated: false,
              summary: null,
            };
          }
        } else if (m.method === "pr.watch") {
          const t = rows.find((r) => r.id === m.args.threadId);
          const pr = t?.pullRequests?.find((p) => p.number === m.args.number);
          if (pr) {
            pr.watching = Boolean(m.args.watching);
            pr.watchUntil = pr.watching ? (m.args.until || "checks") : null;
            t.state = t.pullRequests.some((p) => p.watching) ? "waiting" : "idle";
          }
          result = { status: "updated", watching: Boolean(m.args.watching), watchUntil: pr?.watchUntil ?? null };
        }

        setTimeout(
          () => dispatchEvent(new CustomEvent("panel-native", {
            detail: { type: "rpc", id: m.id, ...(error ? { error } : { result: structuredClone(result) }) },
          })),
          delay,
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


def fits(pg, selector):
    return pg.evaluate(
        """s => {
          const bad = [];
          for (const n of document.querySelectorAll(s)) {
            const r = n.getBoundingClientRect();
            if (!r.width) continue;
            const box = n.parentElement?.closest('.scroll')?.getBoundingClientRect();
            if (box && (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)) continue;
            if (r.height < 44) bad.push('short:' + n.textContent.trim() + ':' + r.height.toFixed(1));
            if (r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5 || r.left < -0.5 || r.top < -0.5)
              bad.push('offscreen:' + n.textContent.trim());
            if (n.scrollWidth > n.clientWidth + 1.5)
              bad.push('clipped:' + n.textContent.trim());
          }
          return bad;
        }""",
        selector,
    )


def no_page_overflow(pg):
    return pg.evaluate(
        "document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight"
    )


def shot(pg, name, width):
    if shots:
        pg.screenshot(path=f"{shots}/pr-{name}-{width}.png")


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
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length === 6")

        # 1. Thread row PR pill + title card branch/worktree, PR, and Issue chips.
        select(pg, "stacked")
        row_pr = pg.locator('.thread-row[data-thread-key=\'["mac","stacked"]\'] .row-pr')
        row_pr.wait_for()
        assert "#42" in row_pr.inner_text() and "+1" in row_pr.inner_text(), row_pr.inner_text()
        assert "pr-tone-failing" in row_pr.get_attribute("class")

        branch = pg.locator("#branch-chip")
        branch.wait_for()
        assert "feat/pr-drawer" in branch.inner_text()
        assert branch.locator(".worktree-tag").inner_text() == "WT"
        assert "worktree" in branch.get_attribute("aria-label")

        pr_chip = pg.locator("#pr-chip")
        issue_chip = pg.locator("#issue-chip")
        pr_chip.wait_for()
        issue_chip.wait_for()
        assert "PR #42" in pr_chip.inner_text() and "+1" in pr_chip.inner_text()
        assert "ENG-401" in issue_chip.inner_text() and "+1" in issue_chip.inner_text()
        assert fits(pg, "#pr-chip, #issue-chip, #triage-chip") == [], fits(pg, "#pr-chip, #issue-chip, #triage-chip")
        assert pg.evaluate("document.querySelector('.title-line h1').getBoundingClientRect().width") > (160 if width == 1280 else 320)
        assert no_page_overflow(pg)
        shot(pg, "header", width)

        # 2. Open PR sheet -> live checks, metadata, conflicts banner, linked issues, link.open.
        pr_chip.click()
        sheet = pg.locator("#pr-sheet")
        sheet.wait_for()
        pg.locator("#pr-sheet .pr-check-row").nth(2).wait_for()
        sheet_text = sheet.inner_text()
        assert "Add PR checks drawer and watch toggle" in sheet_text
        assert "feat/pr-drawer → feat/base-types" in sheet_text
        assert "+320" in sheet_text and "−18" in sheet_text and "7 files" in sheet_text
        assert "Changes requested" in sheet_text
        assert "Merge conflicts detected" in sheet_text
        assert "Unit tests" in sheet_text and "WebKit smoke" in sheet_text and "Build macOS app" in sheet_text
        assert "ENG-401" in sheet_text and "#88" in sheet_text
        assert fits(pg, "#pr-sheet .pr-tab, #pr-sheet .pr-foot button") == [], fits(pg, "#pr-sheet .pr-tab, #pr-sheet .pr-foot button")
        assert no_page_overflow(pg)
        shot(pg, "sheet-open", width)

        # Tap a check with a URL -> link.open
        pg.locator("#pr-sheet .pr-check-row.is-link", has_text="WebKit smoke").click()
        assert pg.evaluate("openedLinks.at(-1)") == "https://github.com/acme/relay/runs/4202"

        # Tap a linked issue inside sheet -> link.open
        pg.locator("#pr-sheet .pr-issue-row.is-link", has_text="ENG-401").click()
        assert pg.evaluate("openedLinks.at(-1)") == "https://linear.app/acme/issue/ENG-401"

        # Tap Open PR -> link.open
        pg.locator("#pr-open-btn").click()
        assert pg.evaluate("openedLinks.at(-1)") == "https://github.com/acme/relay/pull/42"

        # 3. Watch checks -> Unwatch -> Watch merge.
        pg.wait_for_timeout(320)  # past double-tap settleMs
        pg.locator("#pr-watch-checks-btn").click()
        pg.locator("#pr-unwatch-btn").wait_for()
        assert "Watching checks" in sheet.inner_text()
        watch_calls = pg.evaluate("calls.filter(c => c.method === 'pr.watch').map(c => c.args)")
        assert watch_calls[-1]["watching"] is True and watch_calls[-1]["until"] == "checks"
        assert "is-watching" in row_pr.get_attribute("class")

        pg.locator("#pr-unwatch-btn").click()
        pg.locator("#pr-watch-merge-btn").wait_for()
        watch_calls = pg.evaluate("calls.filter(c => c.method === 'pr.watch').map(c => c.args)")
        assert watch_calls[-1]["watching"] is False

        pg.locator("#pr-watch-merge-btn").click()
        pg.locator("#pr-unwatch-btn").wait_for()
        assert "Watching until merge" in sheet.inner_text()
        watch_calls = pg.evaluate("calls.filter(c => c.method === 'pr.watch').map(c => c.args)")
        assert watch_calls[-1]["watching"] is True and watch_calls[-1]["until"] == "merged"

        # 4. Stacked multi-PR tab switcher (#41 merged PR hides watch controls).
        pg.locator('#pr-sheet .pr-tab[data-pr-number="41"]').click()
        pg.wait_for_function("document.querySelector('#pr-sheet .pr-title')?.textContent === 'Base schema types for PR links'")
        pg.locator("#pr-sheet .pr-check-row", has_text="Typecheck").wait_for()
        assert pg.locator("#pr-watch-checks-btn, #pr-unwatch-btn").count() == 0
        assert pg.locator("#pr-sheet .pr-badge").text_content() == "Merged"

        # Close sheet.
        pg.locator("#pr-sheet .pr-foot button", has_text="Close").click()
        assert pg.locator("#pr-sheet").count() == 0

        # 5. Single linked issue with no PR: no WT badge, tapping issue chip opens link directly.
        select(pg, "single-issue")
        assert pg.locator("#pr-chip").count() == 0
        assert pg.locator("#branch-chip .worktree-tag").count() == 0
        assert "fix/scroll-inertia" in pg.locator("#branch-chip").inner_text()
        pg.locator("#issue-chip").click()
        assert pg.locator("#pr-sheet").count() == 0
        assert pg.evaluate("openedLinks.at(-1)") == "https://linear.app/acme/issue/ENG-500"

        # 6. Older server without pullRequests.checks falls back cleanly to snapshot status.
        select(pg, "legacy-server")
        pg.locator("#pr-chip").click()
        sheet.wait_for()
        pg.locator("#pr-sheet .pr-status-note", has_text="unavailable on this server").wait_for()
        assert "Snapshot: Passing" in sheet.inner_text()
        pg.wait_for_timeout(320)
        pg.locator("#pr-sheet .pr-foot button", has_text="Close").click()

        # 7. Error + Retry flow for checks.
        select(pg, "flaky-checks")
        pg.locator("#pr-chip").click()
        sheet.wait_for()
        pg.locator("#pr-sheet .pr-error-text", has_text="Temporary GitHub API timeout.").wait_for()
        pg.locator("#pr-sheet .pr-retry").click()
        pg.locator("#pr-sheet .pr-check-row").first.wait_for()
        pg.wait_for_timeout(320)
        pg.locator("#pr-sheet .pr-foot button", has_text="Close").click()

        # 8. Read-only subagent cannot toggle watch.
        select(pg, "subagent-pr")
        pg.locator("#pr-chip").click()
        sheet.wait_for()
        pg.locator("#pr-sheet .pr-readonly-note", has_text="Subagents are read-only").wait_for()
        assert pg.locator("#pr-watch-checks-btn, #pr-watch-merge-btn, #pr-unwatch-btn").count() == 0
        pg.wait_for_timeout(320)
        pg.locator("#pr-sheet .pr-foot button", has_text="Close").click()

        # 9. Offline thread disables watch buttons but keeps Open PR and Close usable.
        select(pg, "offline-pr")
        pg.locator("#pr-chip").click()
        sheet.wait_for()
        assert pg.locator("#pr-watch-checks-btn").is_disabled()
        assert pg.locator("#pr-watch-merge-btn").is_disabled()
        assert not pg.locator("#pr-open-btn").is_disabled()
        assert "offline" in sheet.inner_text().lower()
        assert fits(pg, "#pr-sheet .pr-foot button") == [], fits(pg, "#pr-sheet .pr-foot button")
        assert no_page_overflow(pg)
        pg.wait_for_timeout(320)
        pg.locator("#pr-sheet .pr-foot button", has_text="Close").click()

        context.close()
        print(
            width,
            height,
            "passed branch/worktree, row PR pill, PR sheet, live checks, watch/unwatch, stacked PRs, linked issues, fallback, retry, read-only and offline",
        )
    browser.close()
