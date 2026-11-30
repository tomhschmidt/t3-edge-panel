"""Live thread settings: title card & review badges, modal controls, saving, errors, read-only & offline, in WebKit.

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
window.catalog = {
  providers: [
    {
      id: "codex-1",
      label: "OpenAI Codex",
      driver: "codex",
      plan: true,
      runtimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      models: [
        {
          id: "gpt-5.4",
          label: "GPT-5.4",
          isDefault: true,
          options: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              currentValue: "medium",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
            { id: "fast", label: "Fast mode", type: "boolean", currentValue: false },
          ],
        },
        {
          id: "gpt-5.4-mini",
          label: "GPT-5.4 Mini",
          isDefault: false,
          options: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              options: [
                { id: "low", label: "Low", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      ],
    },
    {
      id: "claude-1",
      label: "Claude Code",
      driver: "claudeAgent",
      plan: false,
      runtimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      models: [
        {
          id: "claude-sonnet-4.6",
          label: "Claude Sonnet 4.6",
          isDefault: true,
          options: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "max", label: "Max" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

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
  modelOptions: [{ id: "reasoningEffort", value: "high" }],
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
  row("main", "Tune panel live thread settings"),
  row("busy", "Refactor layout with tasks and changes", {
    state: "running",
    activeRunId: "r2",
    interactionMode: "plan",
    runtimeMode: "full-access",
  }),
  row("sub", "Subagent: verify badges", {
    readOnly: true,
    parentThreadId: "main",
    state: "running",
    activeRunId: "s1",
    interactionMode: "plan",
    runtimeMode: "approval-required",
  }),
  row("offline", "Cached thread on offline host", {
    environmentId: "off",
    state: "offline",
    runtimeMode: "auto",
  }),
];

window.calls = [];
window.optionsFailOnce = false;
window.optionsDelay = 80;
window.updateReply = null;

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
          const isBusy = id === "busy";
          return respond({
            result: {
              messages: [{ id: "u1", role: "user", text: "Check live settings." }],
              approvals: [],
              questions: [],
              activeRunId: r?.activeRunId ?? null,
              plan: isBusy
                ? {
                    id: "p1",
                    completed: 2,
                    total: 4,
                    steps: [
                      { text: "Inspect catalog", status: "completed" },
                      { text: "Wire modal", status: "completed" },
                      { text: "Check layout", status: "running" },
                      { text: "Run tests", status: "pending" },
                    ],
                  }
                : null,
              changes: isBusy
                ? {
                    revision: "rev1",
                    latestTurnCount: 1,
                    fileCount: 3,
                    additions: 48,
                    deletions: 12,
                    turns: [{ turnCount: 1, fileCount: 3, additions: 48, deletions: 12 }],
                  }
                : null,
            },
          });
        }
        if (m.method === "threadSettings.options") {
          calls.push({ method: m.method, args: m.args });
          if (window.optionsFailOnce) {
            window.optionsFailOnce = false;
            return respond({ error: "Host catalog temporarily unavailable." }, window.optionsDelay);
          }
          return respond(
            {
              result: {
                threadId: r.id,
                projectId: r.projectId,
                providers: structuredClone(catalog.providers),
                current: {
                  instanceId: r.provider,
                  model: r.modelId,
                  options: structuredClone(r.modelOptions || []),
                  runtimeMode: r.runtimeMode,
                  interactionMode: r.interactionMode || "default",
                },
              },
            },
            window.optionsDelay,
          );
        }
        if (m.method === "threadSettings.update") {
          calls.push({ method: m.method, args: m.args });
          if (window.updateReply) {
            const reply = window.updateReply;
            window.updateReply = null;
            return respond({ result: structuredClone(reply) }, 80);
          }
          if (m.args.instanceId !== undefined) {
            const prov = catalog.providers.find(p => p.id === m.args.instanceId);
            r.provider = prov.id;
            r.providerLabel = prov.label;
            r.providerDriver = prov.driver;
          }
          if (m.args.model !== undefined) {
            const prov = catalog.providers.find(p => p.id === r.provider);
            const mod = prov.models.find(item => item.id === m.args.model);
            r.modelId = mod.id;
            r.modelLabel = mod.label;
          }
          if (m.args.options !== undefined) r.modelOptions = structuredClone(m.args.options);
          if (m.args.interactionMode !== undefined) r.interactionMode = m.args.interactionMode;
          if (m.args.runtimeMode !== undefined) r.runtimeMode = m.args.runtimeMode;
          return respond({ result: { status: "updated", thread: structuredClone(r) } }, 80);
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


def fits_modal(pg, selector):
    """Every button inside the modal is >= 44px tall, on screen, and unclipped."""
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
          for (const n of dialog.querySelectorAll('button')) {
            const r = n.getBoundingClientRect();
            if (r.height < 43.5) bad.push('short:' + n.textContent + ':' + r.height);
            if (r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5 || r.left < -0.5 || r.top < -0.5)
              bad.push('offscreen:' + n.textContent);
            if (n.scrollWidth > n.clientWidth + 1) bad.push('clipped:' + n.textContent);
          }
          return bad;
        }""",
        selector,
    )


def no_horizontal_overflow(pg):
    issues = pg.evaluate(
        """() => {
          const bad = [];
          if (document.documentElement.scrollWidth > innerWidth + 1)
            bad.push('doc-x:' + document.documentElement.scrollWidth + '>' + innerWidth);
          const card = document.querySelector('.title-card');
          if (card) {
            const cr = card.getBoundingClientRect();
            if (card.scrollWidth > card.clientWidth + 1)
              bad.push('card-x:' + card.scrollWidth + '>' + card.clientWidth);
            const model = card.querySelector('.title-model');
            const status = card.querySelector('.title-status');
            if (model && status) {
              const mr = model.getBoundingClientRect();
              const sr = status.getBoundingClientRect();
              if (mr.right > sr.left + 1) bad.push('meta-overlap:' + mr.right + '>' + sr.left);
              if (sr.right > cr.right + 1) bad.push('status-overflow:' + sr.right + '>' + cr.right);
            }
          }
          return bad;
        }"""
    )
    assert issues == [], issues


def open_modal(pg, trigger="#thread-settings-chip"):
    pg.locator(trigger).click()
    pg.locator("#thread-settings-sheet").wait_for()
    pg.wait_for_function("document.querySelectorAll('#thread-settings-sheet .ts-choice').length > 0")
    pg.wait_for_timeout(430)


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
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length === 4")

        # 1. Title card displays model, option tag, and compact permission badge without crowding.
        select(pg, "main")
        chip = pg.locator("#thread-settings-chip")
        chip.wait_for()
        chip_text = chip.inner_text()
        assert "OpenAI Codex · GPT-5.4" in chip_text, chip_text
        assert "high" in chip_text, chip_text
        assert "Auto-accept" in chip_text, chip_text
        assert chip.locator(".ts-badge-plan").count() == 0
        no_horizontal_overflow(pg)

        # 2. Crowded title card (Changes + Settle + Tasks + Plan + Full access) stays clean with no overflow.
        select(pg, "busy")
        pg.locator("#plan-chip").wait_for()
        pg.locator(".changes-chip").wait_for()
        pg.locator("#triage-chip").wait_for()
        assert pg.locator("#thread-settings-chip .ts-badge-plan").inner_text() == "Plan"
        assert pg.locator("#thread-settings-chip .ts-badge-mode").inner_text() == "Full access"
        no_horizontal_overflow(pg)
        if shots:
            pg.screenshot(path=f"{shots}/thread-settings-crowded-{width}.png")

        # 3. Loading state, error fallback, and Retry recovery.
        select(pg, "main")
        pg.evaluate("window.optionsFailOnce = true; window.optionsDelay = 200;")
        chip.click()
        sheet = pg.locator("#thread-settings-sheet")
        sheet.wait_for()
        assert "Loading" in sheet.inner_text()
        sheet.locator(".ts-error").wait_for()
        assert "temporarily unavailable" in sheet.locator(".ts-error").inner_text()
        pg.evaluate("window.optionsDelay = 40;")
        sheet.get_by_role("button", name="Retry").click()
        pg.wait_for_function("document.querySelectorAll('#thread-settings-sheet .ts-choice').length > 0")
        pg.wait_for_timeout(430)
        assert fits_modal(pg, "#thread-settings-sheet") == [], fits_modal(pg, "#thread-settings-sheet")

        # 4. Save starts disabled; toggling Plan, Fast mode, and Full access enables Save and updates title card.
        save_btn = sheet.locator("#thread-settings-save")
        assert save_btn.is_disabled()
        sheet.locator("[data-option-id='fast']").click()
        sheet.locator("[data-interaction-mode='plan']").click()
        sheet.locator("[data-runtime-mode='full-access']").click()
        assert not save_btn.is_disabled()
        if shots:
            pg.screenshot(path=f"{shots}/thread-settings-modal-{width}.png")
        save_btn.click()
        sheet.wait_for(state="detached")
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Thread settings updated.'")
        assert pg.locator("#thread-settings-chip .ts-badge-plan").inner_text() == "Plan"
        assert pg.locator("#thread-settings-chip .ts-badge-mode").inner_text() == "Full access"
        assert "fast" in pg.locator("#thread-settings-chip").inner_text()
        last_update = pg.evaluate("calls.filter(c => c.method === 'threadSettings.update').at(-1).args")
        assert last_update["interactionMode"] == "plan", last_update
        assert last_update["runtimeMode"] == "full-access", last_update
        assert {"id": "fast", "value": True} in last_update["options"], last_update

        # 5. Double-tap guard ignores immediate Cancel right after opening, Escape closes cleanly.
        chip.click()
        sheet.wait_for()
        pg.wait_for_function("document.querySelectorAll('#thread-settings-sheet .ts-choice').length > 0")
        sheet.get_by_role("button", name="Cancel").click()
        assert sheet.is_visible(), "double-tap guard should ignore Cancel right after open"
        pg.keyboard.press("Escape")
        sheet.wait_for(state="detached")

        # 6. Switching to a provider without Plan mode hides Plan toggle and disallowed permissions; rejection shows error.
        open_modal(pg)
        sheet.locator("[data-provider-id='claude-1']").click()
        assert sheet.locator("[data-interaction-mode='plan']").count() == 0
        assert sheet.locator("[data-runtime-mode='auto']").count() == 0
        sheet.locator("[data-runtime-mode='approval-required']").click()
        pg.evaluate("window.updateReply = { status: 'rejected', error: 'Model policy blocked this switch.' };")
        sheet.locator("#thread-settings-save").click()
        sheet.locator(".ts-error").wait_for()
        assert "Model policy blocked this switch." in sheet.locator(".ts-error").inner_text()
        assert sheet.is_visible()
        # Retry succeeds now that updateReply cleared.
        sheet.locator("#thread-settings-save").click()
        sheet.wait_for(state="detached")
        assert "Claude Code · Claude Sonnet 4.6" in pg.locator("#thread-settings-chip").inner_text()
        assert pg.locator("#thread-settings-chip .ts-badge-plan").count() == 0
        assert pg.locator("#thread-settings-chip .ts-badge-mode").inner_text() == "Approval required"

        # 7. Review screen side pane shows settings trigger, edits settings without losing draft, and fits cleanly.
        pg.evaluate("openReview(current());")
        pg.locator("#draft").wait_for()
        pg.locator("#draft").fill("Keep this draft text")
        review_chip = pg.locator("#review-settings-chip")
        review_chip.wait_for()
        assert "Claude Sonnet 4.6" in review_chip.inner_text()
        assert "Approval required" in review_chip.inner_text()
        no_horizontal_overflow(pg)
        if shots:
            pg.screenshot(path=f"{shots}/thread-settings-review-{width}.png")
        open_modal(pg, "#review-settings-chip")
        sheet.locator("[data-provider-id='codex-1']").click()
        sheet.locator("[data-interaction-mode='plan']").click()
        sheet.locator("[data-runtime-mode='auto']").click()
        sheet.locator("#thread-settings-save").click()
        sheet.wait_for(state="detached")
        assert "GPT-5.4" in pg.locator("#review-settings-chip").inner_text()
        assert "Plan" in pg.locator("#review-settings-chip").inner_text()
        assert "Auto" in pg.locator("#review-settings-chip").inner_text()
        assert pg.locator("#draft").input_value() == "Keep this draft text"
        pg.get_by_role("button", name="Keep draft").click()
        pg.locator("#history").wait_for()

        # 8. Read-only subagent shows inert settings display and cannot open modal.
        select(pg, "sub")
        assert pg.locator("#thread-settings-chip").count() == 0
        inert = pg.locator(".title-model.thread-settings-inert")
        inert.wait_for()
        assert "Plan" in inert.inner_text() and "Approval required" in inert.inner_text()
        inert.click()
        assert pg.locator("#thread-settings-sheet").count() == 0

        # 9. Offline host thread shows inert settings display and cannot open modal.
        select(pg, "offline")
        assert pg.locator("#thread-settings-chip").count() == 0
        offline_inert = pg.locator(".title-model.thread-settings-inert")
        offline_inert.wait_for()
        assert "Auto" in offline_inert.inner_text()
        offline_inert.click()
        assert pg.locator("#thread-settings-sheet").count() == 0

        context.close()
        print(width, height, "passed live thread settings badges, modal, switching, review, read-only and offline")
    browser.close()
sys.exit(0)
