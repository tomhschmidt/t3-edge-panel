"""Prompt suggestions and Slash Commands & Skills quick-picker in WebKit at 2560x720 and 1280x360.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")

bridge = r'''
const at = m => new Date(Date.now() + m * 60000).toISOString();

const row = (id, title, extra = {}) => ({
  id,
  environmentId: "mac",
  title,
  project: "Relay",
  projectId: "relay",
  projectIcon: { kind: "monogram", text: "RE", color: "blue" },
  provider: "codex-1",
  providerLabel: "OpenAI Codex",
  providerDriver: "codex",
  modelId: "gpt-5.4",
  modelLabel: "GPT-5.4",
  modelOptions: [],
  runtimeMode: "auto-accept-edits",
  interactionMode: "default",
  state: "idle",
  activeRunId: null,
  latestRunId: "r1",
  updatedAt: at(-5),
  settled: false,
  settledAt: null,
  snoozedUntil: null,
  snoozeWoken: false,
  snoozeBlocked: null,
  ...extra,
});

window.envs = [
  { id: "mac", name: "MacBook", online: true },
  { id: "off", name: "Studio", online: false },
];

window.rows = [
  row("idle-sug", "Refactor composer suggestions"),
  row("busy", "Running backend build", { state: "running", activeRunId: "r2", latestRunId: "r2" }),
  row("approval", "Needs approval thread", { state: "needs_input" }),
  row("sub", "Subagent: check suggestions", { readOnly: true, parentThreadId: "idle-sug", state: "finished" }),
  row("offline", "Cached offline thread", { environmentId: "off", state: "offline" }),
];

window.suggestions = {
  "idle-sug": {
    runId: "r1",
    text: "Run the full verification suite and confirm there are no layout regressions on 1280x360.",
  },
  busy: { runId: "r2", text: "Should never appear while busy" },
  approval: { runId: "r1", text: "Should never appear during pending approval" },
  sub: { runId: "r1", text: "Should never appear on read-only subagent" },
  offline: { runId: "r1", text: "Should never appear offline" },
};

window.commandCatalog = {
  commands: [
    { name: "compact", description: "Compact conversation context to free space", hint: "[focus]" },
    { name: "plan", description: "Switch thread into planning mode", hint: null },
    { name: "goal", description: "Run thoroughly until the goal is achieved", hint: "<target>" },
  ],
  skills: [
    {
      name: "deploy",
      displayName: "Deploy App",
      description: "Deploy the current branch to staging",
      userInvocationOnly: true,
    },
    {
      name: "review-pr",
      displayName: null,
      description: "Inspect pull request diff and checks",
      userInvocationOnly: false,
    },
  ],
};

window.calls = [];
window.commandsFailOnce = false;
window.commandsEmptyOnce = false;
window.commandsDelay = 60;

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op !== "rpc") return;
        const respond = (payload, delay = 0) =>
          setTimeout(
            () =>
              dispatchEvent(
                new CustomEvent("panel-native", {
                  detail: { type: "rpc", id: m.id, ...payload },
                }),
              ),
            delay,
          );
        const id = m.args?.threadId;
        const r = rows.find(item => item.id === id && item.environmentId === m.args?.environmentId);
        if (m.method === "snapshot") {
          return respond({ result: { environments: structuredClone(envs), threads: structuredClone(rows) } });
        }
        if (m.method === "thread") {
          const sug = window.suggestions[id] || null;
          return respond({
            result: {
              messages: [
                { id: "u1", role: "user", text: "Add prompt suggestions and a commands picker." },
                { id: "a1", role: "assistant", text: "Done — the backend stream and UI controls are wired up." },
              ],
              approvals:
                id === "approval"
                  ? [
                      {
                        id: "req-1",
                        title: "Run shell command",
                        detail: "npm test",
                        kind: "command",
                        options: [
                          { id: "accept", label: "Allow once" },
                          { id: "decline", label: "Deny" },
                        ],
                      },
                    ]
                  : [],
              questions: [],
              activeRunId: r?.activeRunId ?? null,
              ...(sug ? { promptSuggestion: structuredClone(sug) } : {}),
            },
          });
        }
        if (m.method === "composer.commands") {
          calls.push({ method: m.method, args: m.args });
          if (window.commandsFailOnce) {
            window.commandsFailOnce = false;
            return respond({ error: "Commands catalog temporarily unavailable." }, window.commandsDelay);
          }
          if (window.commandsEmptyOnce) {
            window.commandsEmptyOnce = false;
            return respond({ result: { commands: [], skills: [] } }, window.commandsDelay);
          }
          return respond({ result: structuredClone(window.commandCatalog) }, window.commandsDelay);
        }
        if (m.method === "creationOptions") {
          return respond({
            result: {
              projects: [{ id: "relay", title: "Relay" }],
              projectId: "relay",
              providers: [
                {
                  id: "codex-1",
                  label: "OpenAI Codex",
                  driver: "codex",
                  plan: true,
                  runtimeModes: ["approval-required", "auto-accept-edits", "full-access"],
                  models: [{ id: "gpt-5.4", label: "GPT-5.4", isDefault: true, options: [] }],
                },
              ],
              defaults: {
                instanceId: "codex-1",
                model: "gpt-5.4",
                options: [],
                runtimeMode: "auto-accept-edits",
                interactionMode: "default",
                workspace: "local",
                baseRef: "main",
                startFromOrigin: false,
              },
              refs: [{ name: "main", current: true, isDefault: true }],
              nextCursor: null,
              isRepo: true,
            },
          });
        }
        if (m.method === "send") {
          calls.push({ method: m.method, args: m.args });
          return respond({ result: { id: "sent-1", status: "sent" } });
        }
        respond({ result: null });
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


def no_overflow(pg):
    issues = pg.evaluate(
        """() => {
          const bad = [];
          if (document.documentElement.scrollWidth > innerWidth + 1)
            bad.push('doc-x:' + document.documentElement.scrollWidth + '>' + innerWidth);
          const conv = document.querySelector('.conversation');
          if (conv && conv.scrollWidth > conv.clientWidth + 1)
            bad.push('conv-x:' + conv.scrollWidth + '>' + conv.clientWidth);
          const sug = document.querySelector('#prompt-suggestion');
          if (sug) {
            const sr = sug.getBoundingClientRect();
            if (sr.right > innerWidth + 0.5 || sr.bottom > innerHeight + 0.5 || sr.left < -0.5)
              bad.push('sug-offscreen:' + JSON.stringify(sr));
            for (const b of sug.querySelectorAll('button')) {
              const br = b.getBoundingClientRect();
              if (br.height < 43.5) bad.push('sug-btn-short:' + b.textContent + ':' + br.height);
            }
          }
          return bad;
        }"""
    )
    assert issues == [], issues


def fits_modal(pg, selector):
    return pg.evaluate(
        """s => {
          const bad = [];
          const dialog = document.querySelector(s + ' .dialog');
          if (!dialog) return ['missing-dialog'];
          const dr = dialog.getBoundingClientRect();
          if (dr.right > innerWidth + 0.5 || dr.left < -0.5 || dr.bottom > innerHeight + 0.5 || dr.top < -0.5)
            bad.push('dialog-offscreen:' + JSON.stringify(dr));
          if (dialog.scrollWidth > dialog.clientWidth + 1)
            bad.push('dialog-x-overflow:' + dialog.scrollWidth + '>' + dialog.clientWidth);
          const body = dialog.querySelector('.cc-body');
          const bodyRect = body ? body.getBoundingClientRect() : null;
          for (const n of dialog.querySelectorAll('button')) {
            const r = n.getBoundingClientRect();
            if (r.height < 43.5) bad.push('short:' + n.textContent + ':' + r.height);
            if (r.right > innerWidth + 0.5 || r.left < -0.5)
              bad.push('offscreen-x:' + n.textContent);
            const inBody = body && body.contains(n);
            if (!inBody && (r.bottom > innerHeight + 0.5 || r.top < -0.5))
              bad.push('offscreen-y:' + n.textContent);
            if (inBody && bodyRect && r.right > bodyRect.right + 1)
              bad.push('body-x:' + n.textContent);
          }
          return bad;
        }""",
        selector,
    )


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(
        headless=True,
        **(
            {"executable_path": os.environ["PANEL_BROWSER"]}
            if engine == "chromium" and os.getenv("PANEL_BROWSER")
            else {}
        ),
    )
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length === 5")

        # 1. Idle online writable thread shows prompt suggestion cleanly with no overflow.
        select(pg, "idle-sug")
        sug = pg.locator("#prompt-suggestion")
        sug.wait_for()
        assert "suggested follow-up" in sug.inner_text().lower(), sug.inner_text()
        assert "Run the full verification suite" in sug.inner_text(), sug.inner_text()
        no_overflow(pg)
        if shots:
            Path(shots).mkdir(parents=True, exist_ok=True)
            pg.screenshot(path=f"{shots}/prompt-suggestion-{width}.png")

        # 2. Tapping "Use suggestion" populates Review draft without sending anything automatically.
        pg.locator("#use-suggestion").click()
        draft = pg.locator("#draft")
        draft.wait_for()
        assert draft.input_value() == (
            "Run the full verification suite and confirm there are no layout regressions on 1280x360."
        )
        assert pg.evaluate("calls.filter(c => c.method === 'send').length") == 0
        no_overflow(pg)

        # 3. Returning with draft kept hides suggestion (does not clobber active draft); clearing draft brings it back.
        pg.get_by_role("button", name="Keep draft").click()
        pg.locator("#history").wait_for()
        assert pg.locator("#prompt-suggestion").count() == 0
        pg.evaluate("editDraft(''); render();")
        pg.locator("#prompt-suggestion").wait_for()

        # 4. Dismiss hides that suggestion for the session; a newer runId suggestion shows again.
        pg.locator("#dismiss-suggestion").click()
        assert pg.locator("#prompt-suggestion").count() == 0
        pg.evaluate("""() => {
          window.suggestions['idle-sug'] = { runId: 'r2', text: 'Next suggested step after dismiss.' };
          refreshDetail(current());
        }""")
        pg.wait_for_function(
            "document.querySelector('#prompt-suggestion')?.textContent.includes('Next suggested step')"
        )
        # Tapping the suggestion text body itself also populates Review draft.
        pg.locator("#prompt-suggestion .ps-body").click()
        pg.locator("#draft").wait_for()
        assert pg.locator("#draft").input_value() == "Next suggested step after dismiss."
        # Clear draft so we can test Commands picker from empty & non-empty drafts.
        pg.locator("#draft").fill("")
        pg.get_by_role("button", name="Keep draft").click()
        pg.locator("#history").wait_for()

        # 5. Hidden while busy, pending approval, read-only subagent, and offline.
        for hidden_id in ["busy", "approval", "sub", "offline"]:
            select(pg, hidden_id)
            pg.wait_for_timeout(120)
            assert pg.locator("#prompt-suggestion").count() == 0, f"should hide suggestion for {hidden_id}"

        # 6. Commands & Skills quick-picker in Review: loading, error + Retry, empty state, tabs, search, insert.
        select(pg, "idle-sug")
        pg.evaluate("openReview(current());")
        pg.locator("#draft").wait_for()
        cmd_btn = pg.locator("#composer-commands-btn")
        cmd_btn.wait_for()
        assert not cmd_btn.is_disabled()
        no_overflow(pg)

        # Error + Retry recovery
        pg.evaluate("window.commandsFailOnce = true; window.commandsDelay = 160;")
        cmd_btn.click()
        sheet = pg.locator("#composer-commands-sheet")
        sheet.wait_for()
        assert "Loading" in sheet.inner_text()
        sheet.locator(".cc-error").wait_for()
        assert "temporarily unavailable" in sheet.locator(".cc-error").inner_text()
        pg.evaluate("window.commandsDelay = 30;")
        sheet.get_by_role("button", name="Retry").click()
        pg.wait_for_function("document.querySelectorAll('#composer-commands-sheet .cc-item').length === 5")
        assert fits_modal(pg, "#composer-commands-sheet") == [], fits_modal(pg, "#composer-commands-sheet")
        if shots:
            pg.screenshot(path=f"{shots}/commands-sheet-{width}.png")

        # Tabs: Commands (3), Skills (2), All (5)
        sheet.locator("[data-tab='commands']").click()
        assert sheet.locator(".cc-item").count() == 3
        assert sheet.locator("[data-kind='command'][data-name='compact']").is_visible()
        assert "[focus]" in sheet.locator("[data-kind='command'][data-name='compact']").inner_text()
        sheet.locator("[data-tab='skills']").click()
        assert sheet.locator(".cc-item").count() == 2
        assert "Deploy App" in sheet.locator("[data-kind='skill'][data-name='deploy']").inner_text()
        assert "$deploy" in sheet.locator("[data-kind='skill'][data-name='deploy']").inner_text()
        sheet.locator("[data-tab='all']").click()
        assert sheet.locator(".cc-item").count() == 5

        # Quick search via touch keyboard filters items cleanly and Clear search restores all.
        pg.locator("#composer-commands-search").click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("deploy")
        pg.get_by_role("button", name="Done").click()
        sheet.wait_for()
        assert sheet.locator(".cc-item").count() == 1
        assert sheet.locator("[data-kind='skill'][data-name='deploy']").is_visible()
        sheet.get_by_role("button", name="Clear search").click()
        assert sheet.locator(".cc-item").count() == 5

        # Insert slash command into draft -> closes sheet, updates textarea immediately.
        sheet.locator("[data-kind='command'][data-name='compact']").click()
        sheet.wait_for(state="detached")
        assert pg.locator("#draft").input_value() == "/compact "
        assert not pg.locator("#commit").is_disabled()

        # Insert skill into existing draft -> appends $deploy cleanly at cursor.
        cmd_btn.click()
        pg.wait_for_function("document.querySelectorAll('#composer-commands-sheet .cc-item').length === 5")
        sheet.locator("[data-kind='skill'][data-name='deploy']").click()
        sheet.wait_for(state="detached")
        assert pg.locator("#draft").input_value() == "/compact $deploy "

        # Empty catalog state displays cleanly.
        pg.evaluate("window.commandsEmptyOnce = true;")
        cmd_btn.click()
        sheet.wait_for()
        pg.wait_for_function(
            "document.querySelector('#composer-commands-sheet')?.textContent.includes('No commands or skills available')"
        )
        sheet.get_by_role("button", name="Close").click()
        sheet.wait_for(state="detached")

        # Offline host disables Commands button in Review.
        pg.get_by_role("button", name="Keep draft").click()
        select(pg, "offline")
        pg.evaluate("openReview(current());")
        pg.locator("#draft").wait_for()
        assert pg.locator("#composer-commands-btn").is_disabled()
        pg.get_by_role("button", name="Keep draft").click()

        # 7. New Thread screen hides Commands on offline host without provider, shows beside Dictate/Keyboard when online & provider selected.
        pg.get_by_role("button", name="New thread").click()
        pg.locator("#first-message").wait_for()
        assert pg.locator("#composer-commands-btn").count() == 0
        pg.get_by_role("button", name="Back").click()
        select(pg, "idle-sug")
        pg.get_by_role("button", name="New thread").click()
        pg.locator("#first-message").wait_for()
        pg.wait_for_function("document.querySelector('#composer-commands-btn') && !document.querySelector('#composer-commands-btn').disabled")
        no_overflow(pg)
        # Verify New Thread action buttons fit on screen without clipping.
        new_thread_issues = pg.evaluate("""() => {
          const bad = [];
          for (const sel of ['#composer-commands-btn', '#start-thread']) {
            const b = document.querySelector(sel);
            const r = b.getBoundingClientRect();
            if (r.height < 43.5) bad.push('short:' + sel + ':' + r.height);
            if (r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) bad.push('offscreen:' + sel);
            if (b.scrollWidth > b.clientWidth + 1) bad.push('clipped:' + sel);
          }
          return bad;
        }""")
        assert new_thread_issues == [], new_thread_issues

        pg.locator("#composer-commands-btn").click()
        pg.wait_for_function("document.querySelectorAll('#composer-commands-sheet .cc-item').length === 5")
        pg.locator("#composer-commands-sheet [data-kind='command'][data-name='plan']").click()
        pg.locator("#composer-commands-sheet").wait_for(state="detached")
        assert pg.locator("#first-message").input_value() == "/plan "
        assert not pg.locator("#start-thread").is_disabled()

        pg.locator("#composer-commands-btn").click()
        pg.wait_for_function("document.querySelectorAll('#composer-commands-sheet .cc-item').length === 5")
        pg.locator("#composer-commands-sheet [data-kind='skill'][data-name='review-pr']").click()
        pg.locator("#composer-commands-sheet").wait_for(state="detached")
        assert pg.locator("#first-message").input_value() == "/plan $review-pr "

        assert errors == [], errors
        context.close()
        print(width, height, "passed prompt suggestions and commands/skills quick-picker")
    browser.close()
sys.exit(0)
