"""Playwright WebKit acceptance test for context window meter, goal status, and rich approvals."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"

bridge = r'''
window.calls = [];
const threads = [
  {
    id: "t-normal",
    environmentId: "mac",
    project: "Panel",
    projectId: "p1",
    projectIcon: { kind: "emoji", emoji: "🧩" },
    title: "Context meter & goal parity",
    state: "needs_input",
    provider: "codex",
    providerLabel: "Codex",
    modelId: "gpt-5.4",
    modelLabel: "GPT-5.4",
    updatedAt: "2026-11-29T19:00:00Z",
    goal: {
      objective: "Verify context meter thresholds and multi-option approvals across viewports",
      status: "active",
      tokensUsed: 42000,
      tokenBudget: 150000,
      timeUsedSeconds: 185,
      checks: 3,
      lastCheck: "All backend tests green; checking UI next.",
    },
  },
  {
    id: "t-warn",
    environmentId: "mac",
    project: "Panel",
    projectId: "p1",
    title: "High context warning",
    state: "idle",
    updatedAt: "2026-11-29T18:50:00Z",
    goal: {
      objective: "Finish docs review",
      status: "complete",
      tokensUsed: 18000,
      tokenBudget: null,
      timeUsedSeconds: 90,
      checks: 1,
      lastCheck: "Docs updated.",
    },
  },
  {
    id: "t-crit",
    environmentId: "mac",
    project: "Panel",
    projectId: "p1",
    title: "Critical context usage",
    state: "idle",
    updatedAt: "2026-11-29T18:40:00Z",
    goal: {
      objective: "Wait for token budget reset",
      status: "budget_limited",
      tokensUsed: 100000,
      tokenBudget: 100000,
      timeUsedSeconds: 3660,
      checks: 5,
      lastCheck: "Budget reached.",
    },
  },
  {
    id: "t-nomax",
    environmentId: "mac",
    project: "Panel",
    projectId: "p1",
    title: "Token count without max",
    state: "idle",
    updatedAt: "2026-11-29T18:30:00Z",
    goal: {
      objective: "Paused refactor goal",
      status: "paused",
      tokensUsed: null,
      tokenBudget: null,
      timeUsedSeconds: 45,
      checks: 0,
      lastCheck: null,
    },
  },
];

const richOptions = [
  { id: "accept", label: "Allow once" },
  { id: "acceptForSession", label: "Allow for session", warning: "Applies to matching commands this session" },
  { id: "acceptAlways", label: "Always allow", warning: "Applies to all future runs" },
  { id: "decline", label: "Deny" },
  { id: "cancel", label: "Cancel" },
];

window.approvalsByThread = {
  "t-normal": [
    {
      id: "req-1",
      title: "Run integration suite",
      detail: "npm run test:integration",
      options: richOptions,
      kind: "command",
      revision: "rev-1",
    },
    {
      id: "req-2",
      title: "Deploy staging build",
      detail: "npm run deploy:staging",
      options: richOptions,
      kind: "command",
      revision: "rev-2",
    },
    {
      id: "req-3",
      title: "Push git tags",
      detail: "git push --tags",
      options: richOptions,
      kind: "command",
      revision: "rev-3",
    },
  ],
};

const usageByThread = {
  "t-normal": {
    usedTokens: 128400,
    maxTokens: 200000,
    percent: 64,
    inputTokens: 92000,
    cachedInputTokens: 31000,
    outputTokens: 5400,
    reasoningOutputTokens: 1800,
    totalProcessedTokens: 265000,
    toolUses: 14,
  },
  "t-warn": {
    usedTokens: 164000,
    maxTokens: 200000,
    percent: 82,
    inputTokens: 150000,
    cachedInputTokens: 0,
    outputTokens: 14000,
    reasoningOutputTokens: null,
    totalProcessedTokens: null,
    toolUses: null,
  },
  "t-crit": {
    usedTokens: 188000,
    maxTokens: 200000,
    percent: 94,
    inputTokens: 170000,
    cachedInputTokens: null,
    outputTokens: 18000,
    reasoningOutputTokens: null,
    totalProcessedTokens: null,
    toolUses: 8,
  },
  "t-nomax": {
    usedTokens: 48000,
    maxTokens: null,
    percent: null,
    inputTokens: 42000,
    cachedInputTokens: null,
    outputTokens: 6000,
    reasoningOutputTokens: null,
    totalProcessedTokens: null,
    toolUses: null,
  },
};

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op !== "rpc") return;
        calls.push(m);
        let result = null;
        if (m.method === "snapshot") {
          result = {
            environments: [{ id: "mac", name: "MacBook", online: true }],
            threads,
          };
        } else if (m.method === "thread") {
          const id = m.args.threadId;
          const row = threads.find((t) => t.id === id);
          result = {
            messages: [{ id: "m-" + id, role: "assistant", text: "Status ready for " + id }],
            approvals: approvalsByThread[id] || [],
            contextUsage: usageByThread[id] || null,
            goal: row?.goal || null,
          };
        } else if (m.method === "approval") {
          const list = approvalsByThread[m.args.threadId] || [];
          approvalsByThread[m.args.threadId] = list.filter((r) => r.id !== m.args.requestId);
          result = { ok: true };
        } else {
          result = { ok: true };
        }
        setTimeout(
          () =>
            dispatchEvent(
              new CustomEvent("panel-native", {
                detail: { type: "rpc", id: m.id, result: structuredClone(result) },
              }),
            ),
          10,
        );
      },
    },
  },
};
'''


def assert_touch_target(locator, name):
    box = locator.bounding_box()
    assert box and box["height"] >= 43.5 and box["width"] >= 43.5, (name, box)


def assert_no_overflow(pg, ctx=""):
    issues = pg.evaluate(
        """() => {
          const bad = [];
          if (document.documentElement.scrollWidth > innerWidth + 1)
            bad.push('doc-x:' + document.documentElement.scrollWidth + '>' + innerWidth);
          const card = document.querySelector('.title-card');
          if (card && card.scrollWidth > card.clientWidth + 1)
            bad.push('card-x:' + card.scrollWidth + '>' + card.clientWidth);
          const dlg = document.querySelector('#approval-inspector[open], #context-usage-sheet .dialog');
          if (dlg) {
            const r = dlg.getBoundingClientRect();
            if (r.right > innerWidth + 1 || r.left < -1)
              bad.push('dlg-x:' + r.left + '..' + r.right + ' vs ' + innerWidth);
            if (r.bottom > innerHeight + 1)
              bad.push('dlg-y:' + r.bottom + '>' + innerHeight);
            if (dlg.scrollWidth > dlg.clientWidth + 1)
              bad.push('dlg-scroll-x:' + dlg.scrollWidth + '>' + dlg.clientWidth);
          }
          return bad;
        }"""
    )
    assert issues == [], (ctx, issues)


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())

        # 1. Context usage chip (normal 64%) + Goal chip (Running)
        cu_chip = pg.locator("#context-usage-chip")
        goal_chip = pg.locator("#goal-chip")
        cu_chip.wait_for()
        goal_chip.wait_for()
        assert cu_chip.inner_text().strip() == "64%", cu_chip.inner_text()
        assert cu_chip.get_attribute("data-tone") == "normal"
        assert cu_chip.locator("svg.cu-ring circle.cu-ring-fill").count() == 1
        assert goal_chip.inner_text().strip() == "Goal · Running", goal_chip.inner_text()
        assert goal_chip.get_attribute("data-status") == "active"
        assert_touch_target(cu_chip, f"context-usage-chip-{width}")
        assert_touch_target(goal_chip, f"goal-chip-{width}")
        assert_no_overflow(pg, f"title-card-{width}")

        # 2. Open breakdown modal from context usage chip; verify metrics & double-tap guard
        cu_chip.click()
        sheet = pg.locator("#context-usage-sheet")
        sheet.wait_for()
        text = sheet.inner_text()
        for expected in ["128.4k / 200k", "64%", "92k", "31k", "5.4k", "1.8k", "265k", "14"]:
            assert expected in text, (expected, text)
        assert_touch_target(sheet.get_by_role("button", name="Close"), f"cu-close-{width}")
        assert_no_overflow(pg, f"cu-sheet-{width}")
        # Double-tap guard: immediate click on Close is ignored
        sheet.get_by_role("button", name="Close").click()
        assert sheet.is_visible()
        pg.wait_for_timeout(340)
        # Escape closes cleanly
        pg.keyboard.press("Escape")
        sheet.wait_for(state="detached")

        # 3. Open modal from goal chip; verify goal details & backdrop close
        goal_chip.click()
        sheet.wait_for()
        goal_sec = sheet.locator("#cu-goal-section")
        goal_sec.wait_for()
        gtext = goal_sec.inner_text()
        for expected in [
            "Pursuing goal",
            "Verify context meter thresholds and multi-option approvals across viewports",
            "42k / 150k",
            "3m 5s",
            "3",
            "All backend tests green; checking UI next.",
        ]:
            assert expected in gtext, (expected, gtext)
        pg.wait_for_timeout(340)
        # Backdrop click closes
        pg.mouse.click(4, 4)
        sheet.wait_for(state="detached")

        # 4. Rich multi-option approvals: Allow for session, Always allow, Deny with feedback
        def approval_calls():
            return pg.evaluate("calls.filter(c => c.method === 'approval').map(c => c.args)")

        pg.locator('[data-request-id="req-1"]').click()
        dlg = pg.locator("#approval-inspector")
        dlg.wait_for()
        assert pg.evaluate("document.activeElement.textContent") == "Back"
        assert "Applies to all future runs" in dlg.locator(".approval-warnings").inner_text()
        for label_text in ["Cancel", "Deny", "Allow once", "Allow for session", "Always allow"]:
            btn_loc = dlg.get_by_role("button", name=label_text)
            assert btn_loc.is_visible(), label_text
            assert_touch_target(btn_loc, f"approval-{label_text}-{width}")
        assert_no_overflow(pg, f"approval-dialog-{width}")

        dlg.get_by_role("button", name="Allow for session").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Allowed for session')")
        assert approval_calls()[-1] == {
            "environmentId": "mac",
            "threadId": "t-normal",
            "requestId": "req-1",
            "decision": "acceptForSession",
            "expectedRevision": "rev-1",
        }

        # Second request: Always allow
        pg.locator('[data-request-id="req-2"]').click()
        dlg.wait_for()
        dlg.get_by_role("button", name="Always allow").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Always allowed')")
        assert approval_calls()[-1]["decision"] == "acceptAlways"
        assert "feedback" not in approval_calls()[-1]

        # Third request: Deny with optional feedback note (both inline textarea and Keyboard flow)
        pg.locator('[data-request-id="req-3"]').click()
        dlg.wait_for()
        toggle = dlg.locator("#approval-feedback-toggle")
        assert_touch_target(toggle, f"feedback-toggle-{width}")
        toggle.click()
        textarea = dlg.locator("#approval-feedback-input")
        textarea.wait_for()
        textarea.fill("Wait for CI first")
        # Test on-screen Keyboard roundtrip preserves and edits the feedback note
        dlg.locator("#approval-feedback-keyboard").click()
        keyinput = pg.locator("#keyinput")
        keyinput.wait_for()
        assert keyinput.input_value() == "Wait for CI first"
        keyinput.fill("Wait for CI before tagging")
        pg.get_by_role("button", name="Done", exact=True).click()
        dlg.wait_for()
        assert dlg.locator("#approval-feedback-input").input_value() == "Wait for CI before tagging"
        assert_no_overflow(pg, f"approval-feedback-open-{width}")

        dlg.get_by_role("button", name="Deny").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Denied')")
        assert approval_calls()[-1] == {
            "environmentId": "mac",
            "threadId": "t-normal",
            "requestId": "req-3",
            "decision": "decline",
            "expectedRevision": "rev-3",
            "feedback": "Wait for CI before tagging",
        }

        # 5. Switch threads to verify warning (82%), critical (94%), and no-max (48k) tones + goal statuses
        pg.get_by_role("button", name="All threads", exact=True).click()

        pg.evaluate("selectThread(state.threads.find(t => t.id === 't-warn'))")
        pg.wait_for_function("document.querySelector('#context-usage-chip')?.textContent.trim() === '82%'")
        assert cu_chip.get_attribute("data-tone") == "warning"
        assert goal_chip.inner_text().strip() == "Goal · Complete"
        assert_no_overflow(pg, f"warn-thread-{width}")

        pg.evaluate("selectThread(state.threads.find(t => t.id === 't-crit'))")
        pg.wait_for_function("document.querySelector('#context-usage-chip')?.textContent.trim() === '94%'")
        assert cu_chip.get_attribute("data-tone") == "critical"
        assert goal_chip.inner_text().strip() == "Goal · Limited"
        assert_no_overflow(pg, f"crit-thread-{width}")

        pg.evaluate("selectThread(state.threads.find(t => t.id === 't-nomax'))")
        pg.wait_for_function("document.querySelector('#context-usage-chip')?.textContent.trim() === '48k'")
        assert cu_chip.get_attribute("data-tone") == "normal"
        assert goal_chip.inner_text().strip() == "Goal · Paused"
        assert_no_overflow(pg, f"nomax-thread-{width}")

        assert errors == [], errors
        context.close()
        print(width, height, "passed context usage meter, goal status, and rich approval feedback")
    browser.close()
print("context usage ok")
