"""Checkpoints & rollback modal + Queued reply reordering acceptance test in WebKit.

Covers both 2560x720 (EDGE native) and 1280x360 (1x) viewports with touch targets >= 44px
and zero horizontal overflow:
- Thread Actions entry ("Checkpoints & rollback") with ready count, hidden when empty
- #checkpoints-sheet list newest-first with previews and diffstats
- Two-tap confirmation with "Restore files & conversation" vs "Conversation only" mode toggle
- Active-run disabled guard ("Stop the active run before rolling back.")
- Escape/backdrop dismissal
- Queued replies Move up (↑) and Move down (↓) reordering, including beforeRunId: null to end
"""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")

bridge = r'''
const at = m => new Date(Date.now() + m * 60000).toISOString();
const row = (id, title, extra = {}) => ({
  id, environmentId: "mac", title, project: "EdgePanel", projectId: "edge",
  projectIcon: { kind: "monogram", text: "EP", color: "blue" },
  providerLabel: "OpenAI Codex", modelLabel: "GPT-6.2",
  state: "idle", activeRunId: null, latestRunId: "r3", updatedAt: at(-2),
  pinned: false, pinnedAt: null, pinOrderKey: null,
  unread: false, settled: false, settledAt: null,
  snoozedUntil: null, snoozeWoken: false, snoozeBlocked: null,
  ...extra,
});

window.rows = [
  row("idle-cp", "Refactor checkpoint manager", { updatedAt: at(-1) }),
  row("busy-cp", "Deploy migration script", { state: "running", activeRunId: "live-run", updatedAt: at(-2) }),
  row("no-cp", "Quick question", { updatedAt: at(-3) }),
];

window.checkpointsByThread = {
  "idle-cp": [
    { id: "cp-3", scopeId: "sc-idle", runId: "r3", turn: 3, status: "ready", capturedAt: at(-3), fileCount: 0, additions: 0, deletions: 0, preview: "Summarize the rollback UX" },
    { id: "cp-2", scopeId: "sc-idle", runId: "r2", turn: 2, status: "ready", capturedAt: at(-10), fileCount: 2, additions: 10, deletions: 1, preview: "Wire touch sheet and mode toggle" },
    { id: "cp-1", scopeId: "sc-idle", runId: "r1", turn: 1, status: "ready", capturedAt: at(-20), fileCount: 1, additions: 12, deletions: 3, preview: "Add backend checkpoint projection" },
  ],
  "busy-cp": [
    { id: "cp-b1", scopeId: "sc-busy", runId: "rb1", turn: 1, status: "ready", capturedAt: at(-15), fileCount: 3, additions: 42, deletions: 7, preview: "Prepare database schema migration" },
  ],
  "no-cp": [],
};

window.queue = [
  { runId: "q1", messageId: "mq1", text: "First queued follow-up", from: "user", editable: true, attachments: 0 },
  { runId: "q2", messageId: "mq2", text: "Second queued follow-up", from: "panel", editable: true, attachments: 0 },
  { runId: "q3", messageId: "mq3", text: "Third queued follow-up", from: "user", editable: true, attachments: 0 },
];

window.calls = [];

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op !== "rpc") return;
        const id = m.args?.threadId;
        const r = rows.find(x => x.id === id);
        let result = { ok: true };
        let error = null;

        if (m.method === "snapshot") {
          result = {
            environments: [{ id: "mac", name: "MacBook", online: true }],
            threads: rows,
          };
        } else if (m.method === "thread") {
          const cps = checkpointsByThread[id] || [];
          const hasActive = Boolean(r?.activeRunId);
          const q = id === "busy-cp"
            ? queue.map((item, idx) => ({ ...item, position: idx + 1, total: queue.length, held: false, sendMode: "steer", targetRunId: r.activeRunId }))
            : [];
          result = {
            messages: [
              { id: "m0", role: "user", text: "Initial prompt for " + id, createdAt: at(-30) },
              { id: "m1", role: "assistant", text: "Completed step for " + id, createdAt: at(-25) },
              ...q.map((item, idx) => ({ id: item.messageId, role: "user", text: item.text, queued: true, createdAt: at(-5 + idx) })),
            ],
            approvals: [],
            activeRunId: r?.activeRunId ?? null,
            canSteer: hasActive,
            queued: q,
            checkpoints: {
              items: cps,
              total: cps.length,
              canRollback: cps.length > 0 && !hasActive,
              hasActiveRun: hasActive,
            },
          };
        } else if (m.method === "checkpoint.rollback") {
          calls.push({ method: m.method, args: m.args });
          const list = checkpointsByThread[id] || [];
          const target = list.find(c => c.id === m.args.checkpointId);
          if (target) {
            checkpointsByThread[id] = list.filter(c => c.turn <= target.turn);
            result = { status: "rolled_back" };
          } else {
            result = { status: "rejected", error: "Checkpoint not found." };
          }
        } else if (m.method === "queued.reorder") {
          calls.push({ method: m.method, args: m.args });
          const moving = queue.find(q => q.runId === m.args.runId);
          if (moving) {
            const without = queue.filter(q => q.runId !== m.args.runId);
            const idx = m.args.beforeRunId === null ? without.length : without.findIndex(q => q.runId === m.args.beforeRunId);
            queue = [...without.slice(0, idx), moving, ...without.slice(idx)];
            result = {
              status: "reordered",
              queued: queue.map((item, i) => ({ ...item, position: i + 1, total: queue.length, held: false, sendMode: "steer", targetRunId: "live-run" })),
            };
          } else {
            result = { status: "already_started", error: "Already started." };
          }
        } else if (m.method === "visit") {
          result = { status: "sent" };
        }

        setTimeout(() => {
          dispatchEvent(new CustomEvent("panel-native", {
            detail: error
              ? { type: "rpc", id: m.id, error }
              : { type: "rpc", id: m.id, result: structuredClone(result) },
          }));
        }, 15);
      },
    },
  },
};
'''


def select(pg, thread_id):
    pg.evaluate("id => { selectThread(state.threads.find(t => t.id === id)); }", thread_id)
    pg.wait_for_function(
        "id => current()?.id === id && document.querySelector('.title-card h1')?.textContent === current().title && Boolean(state.histories.get(key(current())))",
        arg=thread_id,
    )


def assert_no_horizontal_overflow(pg, width, label):
    overflow = pg.evaluate("""() => {
      const rootOverflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
      const dialog = document.querySelector('#checkpoints-sheet .dialog, #thread-actions-sheet .dialog, #queued-inspector[open]');
      const dialogOverflow = dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : false;
      return { rootOverflow, dialogOverflow, docScroll: document.documentElement.scrollWidth, docClient: document.documentElement.clientWidth };
    }""")
    assert not overflow["rootOverflow"], f"{label} ({width}): root horizontal overflow {overflow}"
    assert not overflow["dialogOverflow"], f"{label} ({width}): dialog horizontal overflow {overflow}"


def assert_fits(locator, width, height, label, min_height=44):
    box = locator.bounding_box()
    assert box is not None, f"{label}: missing bounding box"
    assert box["x"] >= -0.5 and box["y"] >= -0.5, f"{label}: out of top-left bounds {box}"
    assert box["x"] + box["width"] <= width + 0.5, f"{label}: overflows right {box} > {width}"
    assert box["y"] + box["height"] <= height + 0.5, f"{label}: overflows bottom {box} > {height}"
    if min_height:
        assert box["height"] >= min_height - 0.5, f"{label}: touch target height {box['height']} < {min_height}"


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(
        headless=True,
        **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}),
    )
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height}, has_touch=True)
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())

        # Start on All threads so idle-cp is visible, then select idle-cp.
        all_tab = pg.locator(".filters .tab", has_text="All threads")
        all_tab.wait_for()
        all_tab.tap()
        select(pg, "idle-cp")
        assert_no_horizontal_overflow(pg, width, "idle live")

        # Title card stays uncluttered (no standalone checkpoints chip in title-card).
        assert pg.locator(".title-card").inner_text().find("Checkpoints") == -1

        # Open Thread Actions (⋯) and verify Checkpoints & rollback entry with count 3.
        pg.locator("#thread-actions-btn").tap()
        actions_sheet = pg.locator("#thread-actions-sheet")
        actions_sheet.wait_for()
        cp_entry = actions_sheet.locator('[data-action="checkpoints"]')
        cp_entry.wait_for()
        assert cp_entry.get_attribute("aria-label") == "Checkpoints & rollback (3)"
        assert_fits(cp_entry, width, height, "checkpoints action button")
        assert_no_horizontal_overflow(pg, width, "thread actions sheet")

        # Wait past settle guard, tap Checkpoints & rollback -> opens #checkpoints-sheet.
        pg.wait_for_timeout(450)
        cp_entry.tap()
        sheet = pg.locator("#checkpoints-sheet")
        sheet.wait_for()
        assert_no_horizontal_overflow(pg, width, "checkpoints list")
        assert_fits(sheet.locator(".checkpoints-dialog"), width, height, "checkpoints dialog", min_height=0)
        rows = sheet.locator(".checkpoint-row")
        assert rows.count() == 3
        assert "Turn 3" in rows.nth(0).inner_text()
        assert "Turn 2" in rows.nth(1).inner_text()
        assert "+10" in rows.nth(1).inner_text() and "−1" in rows.nth(1).inner_text()
        assert "Turn 1" in rows.nth(2).inner_text()
        assert_fits(rows.nth(1), width, height, "checkpoint row")
        if shots:
            pg.screenshot(path=os.path.join(shots, f"checkpoints-list-{width}.png"))

        # Select Turn 2 (has file changes -> "Restore files & conversation" default selected).
        pg.wait_for_timeout(450)
        rows.nth(1).tap()
        files_mode = sheet.locator('[data-mode="files"]')
        conv_mode = sheet.locator('[data-mode="conversation"]')
        confirm_btn = sheet.locator('[data-action="confirm-rollback"]')
        back_btn = sheet.locator('[data-action="back-checkpoints"]')
        files_mode.wait_for()
        assert files_mode.get_attribute("aria-checked") == "true"
        assert conv_mode.get_attribute("aria-checked") == "false"
        assert "discards all turns after Turn 2 and restores workspace files" in sheet.inner_text()
        for name, loc in [
            ("files mode", files_mode),
            ("conv mode", conv_mode),
            ("back btn", back_btn),
            ("confirm btn", confirm_btn),
        ]:
            assert_fits(loc, width, height, name)
        assert_no_horizontal_overflow(pg, width, "checkpoints confirm")

        # Toggle to Conversation only and check warning updates.
        conv_mode.tap()
        assert conv_mode.get_attribute("aria-checked") == "true"
        assert files_mode.get_attribute("aria-checked") == "false"
        assert "keeping your current workspace files" in sheet.inner_text()
        if shots:
            pg.screenshot(path=os.path.join(shots, f"checkpoints-confirm-{width}.png"))

        # Back returns to list without dispatching.
        back_btn.tap()
        sheet.locator(".checkpoint-row").first.wait_for()
        assert pg.evaluate("calls.filter(c => c.method === 'checkpoint.rollback').length") == 0

        # Confirm rollback to Turn 2 in Conversation-only mode.
        pg.wait_for_timeout(450)
        sheet.locator('[data-checkpoint-id="cp-2"]').tap()
        sheet.locator('[data-mode="conversation"]').tap()
        pg.wait_for_timeout(450)
        sheet.locator('[data-action="confirm-rollback"]').tap()
        sheet.wait_for(state="hidden")
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Rolled back to Turn 2')")
        rb_calls = pg.evaluate("calls.filter(c => c.method === 'checkpoint.rollback').map(c => c.args)")
        assert rb_calls == [{
            "environmentId": "mac",
            "threadId": "idle-cp",
            "scopeId": "sc-idle",
            "checkpointId": "cp-2",
            "restoreFiles": False,
        }], rb_calls

        # Reopen: count is now 2; roll back to Turn 1 with default Restore files & conversation (true).
        pg.locator("#thread-actions-btn").tap()
        pg.locator('[data-action="checkpoints"]').wait_for()
        assert pg.locator('[data-action="checkpoints"]').get_attribute("aria-label") == "Checkpoints & rollback (2)"
        pg.wait_for_timeout(450)
        pg.locator('[data-action="checkpoints"]').tap()
        sheet.wait_for()
        pg.wait_for_timeout(450)
        sheet.locator('[data-checkpoint-id="cp-1"]').tap()
        assert sheet.locator('[data-mode="files"]').get_attribute("aria-checked") == "true"
        pg.wait_for_timeout(450)
        sheet.locator('[data-action="confirm-rollback"]').tap()
        sheet.wait_for(state="hidden")
        rb_calls = pg.evaluate("calls.filter(c => c.method === 'checkpoint.rollback').map(c => c.args)")
        assert len(rb_calls) == 2 and rb_calls[1]["checkpointId"] == "cp-1" and rb_calls[1]["restoreFiles"] is True

        # Thread without checkpoints omits Checkpoints & rollback from Thread Actions.
        select(pg, "no-cp")
        pg.locator("#thread-actions-btn").tap()
        pg.locator("#thread-actions-sheet").wait_for()
        assert pg.locator('[data-action="checkpoints"]').count() == 0
        pg.keyboard.press("Escape")
        pg.locator("#thread-actions-sheet").wait_for(state="hidden")

        # Running thread: active-run guard disables rollback and explains why, Escape closes modal.
        select(pg, "busy-cp")
        pg.locator("#thread-actions-btn").tap()
        pg.locator('[data-action="checkpoints"]').wait_for()
        pg.wait_for_timeout(450)
        pg.locator('[data-action="checkpoints"]').tap()
        sheet.wait_for()
        assert "Stop the active run before rolling back." in sheet.inner_text()
        pg.wait_for_timeout(450)
        sheet.locator('[data-checkpoint-id="cp-b1"]').tap()
        assert "Stop the active run before rolling back." in sheet.inner_text()
        assert sheet.locator('[data-action="confirm-rollback"]').is_disabled()
        pg.keyboard.press("Escape")
        sheet.wait_for(state="hidden")

        # Queued reply reordering in #queued-inspector on busy-cp (3 queued items: q1, q2, q3).
        pg.locator(".queued-entry").tap()
        qdialog = pg.locator("#queued-inspector")
        qdialog.wait_for()
        move_up = qdialog.get_by_role("button", name="Move up")
        move_down = qdialog.get_by_role("button", name="Move down")
        assert_fits(move_up, width, height, "Move up button")
        assert_fits(move_down, width, height, "Move down button")
        assert_no_horizontal_overflow(pg, width, "queued inspector")
        if shots:
            pg.screenshot(path=os.path.join(shots, f"queued-reorder-{width}.png"))

        # Reply 1 of 3: Move up disabled, Move down enabled.
        assert "Queued reply 1 of 3 · not sent" in qdialog.inner_text()
        assert move_up.is_disabled()
        assert move_down.is_enabled()

        # Move q1 down -> before q3 (order: q2, q1, q3).
        move_down.tap()
        pg.wait_for_function("document.querySelector('#queued-inspector')?.innerText.includes('Queued reply 2 of 3')")
        assert move_up.is_enabled() and move_down.is_enabled()
        reorders = pg.evaluate("calls.filter(c => c.method === 'queued.reorder').map(c => c.args)")
        assert reorders[-1] == {"environmentId": "mac", "threadId": "busy-cp", "runId": "q1", "beforeRunId": "q3"}, reorders

        # Move q1 down again -> to end (beforeRunId: null; order: q2, q3, q1).
        move_down.tap()
        pg.wait_for_function("document.querySelector('#queued-inspector')?.innerText.includes('Queued reply 3 of 3')")
        assert move_up.is_enabled() and move_down.is_disabled()
        reorders = pg.evaluate("calls.filter(c => c.method === 'queued.reorder').map(c => c.args)")
        assert reorders[-1] == {"environmentId": "mac", "threadId": "busy-cp", "runId": "q1", "beforeRunId": None}, reorders

        # Move q1 back up -> before q3 (order: q2, q1, q3).
        move_up.tap()
        pg.wait_for_function("document.querySelector('#queued-inspector')?.innerText.includes('Queued reply 2 of 3')")
        reorders = pg.evaluate("calls.filter(c => c.method === 'queued.reorder').map(c => c.args)")
        assert reorders[-1] == {"environmentId": "mac", "threadId": "busy-cp", "runId": "q1", "beforeRunId": "q3"}, reorders
        assert_no_horizontal_overflow(pg, width, "queued inspector after reorder")

        qdialog.get_by_role("button", name="Back").tap()
        qdialog.wait_for(state="hidden")
        context.close()
        print(width, height, "passed checkpoints modal, mode toggle, active-run guard, and queued reorder")
    browser.close()
