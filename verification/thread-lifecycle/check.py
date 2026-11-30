"""Thread organization & lifecycle parity: Pinned section, Thread Actions sheet,
pin/unpin, rename via touch keyboard, regenerate title, mark unread, fork,
archive confirmation, lazy Archived shelf + unarchive, and read-only/offline guards.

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
  id, environmentId: "mac", title, project: "Relay", projectId: "relay",
  projectIcon: { kind: "monogram", text: "RE", color: "green" },
  providerLabel: "OpenAI Codex", modelLabel: "GPT-6.2",
  state: "idle", activeRunId: null, latestRunId: "r1", updatedAt: at(-5),
  pinned: false, pinnedAt: null, pinOrderKey: null,
  unread: false, settled: false, settledAt: null,
  snoozedUntil: null, snoozeWoken: false, snoozeBlocked: null,
  ...extra,
});

window.rows = [
  row("work-unpinned", "Unpinned working thread", { state: "running", activeRunId: "r2", updatedAt: at(-1) }),
  row("pin-b", "Second pinned working", { state: "running", activeRunId: "r3", pinned: true, pinnedAt: at(-10), pinOrderKey: "b", updatedAt: at(-4) }),
  row("pin-a", "First pinned parent", { pinned: true, pinnedAt: at(-20), pinOrderKey: "a", updatedAt: at(-8) }),
  row("pin-sub", "Pinned child agent", { readOnly: true, parentThreadId: "pin-a", state: "running", activeRunId: "s1", updatedAt: at(-2) }),
  row("idle", "Publish release notes", { updatedAt: at(-3) }),
  row("other", "Check latency graphs", { updatedAt: at(-6) }),
  row("off-thread", "Offline server task", { environmentId: "mini", state: "offline", updatedAt: at(-9) }),
];
window.archivedRows = [
  row("arch-1", "Old migration plan", { archivedAt: at(-60), updatedAt: at(-60), project: "Legacy" }),
];
window.calls = [];
window.archivedFailOnce = true;
let forkSeq = 0;

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op !== "rpc") return;
        const id = m.args?.threadId;
        const r = rows.find(x => x.id === id);
        let result = null;
        let error = null;
        let delay = 0;

        if (m.method === "snapshot") {
          result = {
            environments: [
              { id: "mac", name: "MacBook", online: true },
              { id: "mini", name: "Mac mini", online: false },
            ],
            threads: rows,
          };
        } else if (m.method === "thread") {
          result = {
            messages: [{ id: "u", role: "user", text: "Status for " + id }],
            approvals: [],
            activeRunId: r?.activeRunId ?? null,
          };
        } else if (m.method === "visit") {
          calls.push({ method: m.method, args: m.args });
          if (r && m.args?.opened) r.unread = false;
          result = { status: "sent" };
        } else if (m.method === "thread.pin") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          if (m.args.pinned) {
            Object.assign(r, { pinned: true, pinnedAt: new Date().toISOString(), pinOrderKey: "c" });
            result = { status: "pinned" };
          } else {
            Object.assign(r, { pinned: false, pinnedAt: null, pinOrderKey: null });
            result = { status: "unpinned" };
          }
        } else if (m.method === "thread.rename") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          if (m.args.regenerate) {
            r.title = "Auto-generated release summary";
            result = { status: "regenerating", title: r.title };
          } else {
            r.title = m.args.title;
            result = { status: "renamed", title: r.title };
          }
        } else if (m.method === "thread.markUnread") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          r.unread = true;
          result = { status: "unread" };
        } else if (m.method === "thread.fork") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          forkSeq += 1;
          const forked = row("fork-" + forkSeq, r.title + " (fork)", { updatedAt: new Date().toISOString() });
          rows.unshift(forked);
          result = { status: "forked", threadId: forked.id, thread: forked };
        } else if (m.method === "thread.archive") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          const idx = rows.findIndex(x => x.id === id);
          if (idx >= 0) {
            const [removed] = rows.splice(idx, 1);
            removed.archivedAt = new Date().toISOString();
            archivedRows.unshift(removed);
          }
          result = { status: "archived" };
        } else if (m.method === "threads.archived") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          if (window.archivedFailOnce) {
            window.archivedFailOnce = false;
            error = "Could not load archived threads.";
          } else {
            result = { threads: archivedRows, total: archivedRows.length, truncated: false, errors: [] };
          }
        } else if (m.method === "thread.unarchive") {
          calls.push({ method: m.method, args: m.args });
          delay = 60;
          const idx = archivedRows.findIndex(x => x.id === id);
          let restored = null;
          if (idx >= 0) {
            [restored] = archivedRows.splice(idx, 1);
            restored.archivedAt = null;
            restored.updatedAt = new Date().toISOString();
            rows.unshift(restored);
          }
          result = { status: "unarchived", threadId: id, thread: restored };
        }

        setTimeout(() => {
          dispatchEvent(new CustomEvent("panel-native", {
            detail: error
              ? { type: "rpc", id: m.id, error }
              : { type: "rpc", id: m.id, result: structuredClone(result) },
          }));
        }, delay);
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


def listed(pg):
    return pg.evaluate(
        "[...document.querySelectorAll('#threads .thread-row')].map(b => JSON.parse(b.dataset.threadKey)[1])"
    )


def tab(pg, name):
    pg.locator(".filters .tab", has_text=name).click()


def rpc_calls(pg, method=None):
    if method:
        return pg.evaluate("m => calls.filter(c => c.method === m).map(c => c.args)", method)
    return pg.evaluate("calls.map(c => [c.method, c.args])")


def fits(pg, selector):
    """Every button in the node keeps a >=40px target, stays on screen, and does not clip text."""
    return pg.evaluate(
        """s => {
          const bad = [];
          for (const n of document.querySelectorAll(s + ' button')) {
            const r = n.getBoundingClientRect();
            if (r.height < 40) bad.push('short:' + n.textContent + ':' + r.height);
            if (r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5 || r.left < -0.5 || r.top < -0.5)
              bad.push('offscreen:' + n.textContent);
            if (n.scrollWidth > n.clientWidth + 1) bad.push('clipped:' + n.textContent);
          }
          return bad;
        }""",
        selector,
    )


def open_actions(pg):
    pg.locator("#thread-actions-btn").click()
    pg.locator("#thread-actions-sheet").wait_for()
    pg.wait_for_timeout(450)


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
        pg.wait_for_function("state.threads.length === 7")

        actions_btn = pg.locator("#thread-actions-btn")
        sheet = pg.locator("#thread-actions-sheet")
        notice = pg.locator("#notice")

        # 1. Working tab: pinned working thread sorts first under Pinned heading.
        tab(pg, "Working")
        assert pg.locator("#threads .pinned-heading").text_content().strip() == "Pinned"
        assert listed(pg)[0] == "pin-b", listed(pg)
        assert pg.locator('#threads .thread-row[data-thread-key=\'["mac","pin-b"]\'] .pin-indicator').count() == 1

        # 2. All threads: pinned threads ordered by pinOrderKey ("a" before "b"), subagent stays attached to pin-a.
        tab(pg, "All threads")
        assert pg.locator("#threads .pinned-heading").text_content().strip() == "Pinned"
        assert listed(pg)[:2] == ["pin-a", "pin-b"], listed(pg)
        assert pg.locator('#threads .thread-item:has(.thread-row[data-thread-key=\'["mac","pin-a"]\']) .agent-toggle').inner_text() == "1"
        assert pg.locator('#threads .thread-row[data-thread-key=\'["mac","pin-a"]\'] .pin-indicator').count() == 1
        assert pg.locator('#threads .thread-row[data-thread-key=\'["mac","idle"]\'] .pin-indicator').count() == 0
        # Archived shelf is collapsed by default and has NOT fetched yet.
        arch_toggle = pg.locator('#threads [data-shelf="archived"]')
        assert arch_toggle.count() == 1
        assert arch_toggle.get_attribute("aria-expanded") == "false"
        assert rpc_calls(pg, "threads.archived") == []

        if shots:
            pg.screenshot(path=f"{shots}/lifecycle-pinned-{width}.png")

        # 3. Title card actions button sizing + double-tap guard + fits check.
        select(pg, "idle")
        assert actions_btn.bounding_box()["height"] >= 40
        assert pg.evaluate("document.querySelector('.title-card h1').getBoundingClientRect().width") > 200
        actions_btn.dblclick()
        sheet.wait_for()
        # Immediate tap during 400ms settle window is ignored.
        sheet.locator('[data-action="pin"]').click()
        assert sheet.is_visible() and rpc_calls(pg, "thread.pin") == []
        pg.wait_for_timeout(450)
        assert fits(pg, "#thread-actions-sheet") == [], fits(pg, "#thread-actions-sheet")
        if shots:
            pg.screenshot(path=f"{shots}/lifecycle-sheet-{width}.png")
        pg.keyboard.press("Escape")
        sheet.wait_for(state="detached")

        # 4. Pin and Unpin.
        open_actions(pg)
        assert sheet.locator('[data-action="pin"]').inner_text().strip() == "Pin thread"
        sheet.locator('[data-action="pin"]').click()
        sheet.wait_for(state="detached")
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Thread pinned.'")
        assert listed(pg)[:3] == ["pin-a", "pin-b", "idle"], listed(pg)
        assert pg.locator('#threads .thread-row[data-thread-key=\'["mac","idle"]\'] .pin-indicator').count() == 1

        open_actions(pg)
        assert sheet.locator('[data-action="pin"]').inner_text().strip() == "Unpin thread"
        sheet.locator('[data-action="pin"]').click()
        sheet.wait_for(state="detached")
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Thread unpinned.'")
        assert listed(pg)[:2] == ["pin-a", "pin-b"], listed(pg)

        # 5. Rename via touch keyboard.
        open_actions(pg)
        sheet.locator('[data-action="rename"]').click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("Updated release notes")
        pg.locator(".key-layout button", has_text="Done").click()
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Thread renamed.'")
        assert pg.locator(".title-card h1").inner_text() == "Updated release notes"
        assert rpc_calls(pg, "thread.rename")[-1] == {
            "environmentId": "mac",
            "threadId": "idle",
            "title": "Updated release notes",
        }

        # 6. Regenerate title.
        open_actions(pg)
        sheet.locator('[data-action="regenerate"]').click()
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Regenerating title…'")
        assert rpc_calls(pg, "thread.rename")[-1] == {
            "environmentId": "mac",
            "threadId": "idle",
            "regenerate": True,
        }
        assert pg.locator(".title-card h1").inner_text() == "Auto-generated release summary"

        # 7. Mark unread: row shows Done immediately and stays Done when switching away until re-opened.
        visits_before = len(rpc_calls(pg, "visit"))
        open_actions(pg)
        sheet.locator('[data-action="markUnread"]').click()
        pg.wait_for_function("document.querySelector('#notice').textContent === 'Marked unread.'")
        idle_row = pg.locator('#threads .thread-row[data-thread-key=\'["mac","idle"]\']')
        assert idle_row.locator(".state.done").inner_text().strip() == "Done"
        assert "unread" in idle_row.get_attribute("class")
        pg.wait_for_timeout(150)
        assert len(rpc_calls(pg, "visit")) == visits_before, "marking unread must not trigger an immediate visit"
        # Switching to another thread keeps idle marked Done.
        select(pg, "other")
        assert idle_row.locator(".state.done").inner_text().strip() == "Done"
        # Selecting idle again opens it and clears Done.
        select(pg, "idle")
        assert idle_row.locator(".state.done").count() == 0

        # 8. Fork thread: dispatches thread.fork and navigates into the new forked thread.
        open_actions(pg)
        sheet.locator('[data-action="fork"]').click()
        pg.wait_for_function("current()?.id?.startsWith('fork-')")
        assert pg.locator(".title-card h1").inner_text() == "Auto-generated release summary (fork)"
        assert notice.inner_text() == "Forked thread."
        assert rpc_calls(pg, "thread.fork")[-1]["threadId"] == "idle"
        forked_id = pg.evaluate("current().id")

        # 9. Archive with two-tap confirmation.
        open_actions(pg)
        sheet.locator('[data-action="archive"]').click()
        confirm_btn = sheet.locator('[data-action="confirm-archive"]')
        confirm_btn.wait_for()
        # Immediate tap during confirm settle window is ignored.
        confirm_btn.click()
        assert sheet.is_visible() and rpc_calls(pg, "thread.archive") == []
        pg.wait_for_timeout(450)
        assert fits(pg, "#thread-actions-sheet") == [], fits(pg, "#thread-actions-sheet")
        if shots:
            pg.screenshot(path=f"{shots}/lifecycle-archive-confirm-{width}.png")
        confirm_btn.click()
        sheet.wait_for(state="detached")
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Thread archived')")
        assert forked_id not in listed(pg), listed(pg)
        assert rpc_calls(pg, "thread.archive")[-1] == {"environmentId": "mac", "threadId": forked_id}

        # 10. Archived shelf: lazy load -> error + retry -> list archived -> confirm unarchive & jump.
        arch_toggle.scroll_into_view_if_needed()
        arch_toggle.click()
        pg.locator(".archived-error").wait_for()
        pg.locator(".archived-retry").click()
        pg.locator('.archived-thread-row[data-archived-key=\'["mac","arch-1"]\']').wait_for()
        assert arch_toggle.text_content().strip() == "Archived · 2", arch_toggle.text_content()
        if shots:
            pg.screenshot(path=f"{shots}/lifecycle-archived-shelf-{width}.png")
        pg.locator('.archived-thread-row[data-archived-key=\'["mac","arch-1"]\']').click()
        unarchive_sheet = pg.locator("#unarchive-sheet")
        unarchive_sheet.wait_for()
        pg.wait_for_timeout(450)
        assert fits(pg, "#unarchive-sheet") == [], fits(pg, "#unarchive-sheet")
        unarchive_sheet.locator('[data-action="confirm-unarchive"]').click()
        unarchive_sheet.wait_for(state="detached")
        pg.wait_for_function("current()?.id === 'arch-1'")
        assert pg.locator(".title-card h1").inner_text() == "Old migration plan"
        assert notice.inner_text() == "Thread unarchived."
        assert "arch-1" in listed(pg)

        # 11. Read-only subagent & offline host hide the Thread Actions button.
        pg.locator('#threads .thread-item:has(.thread-row[data-thread-key=\'["mac","pin-a"]\']) .agent-toggle').click()
        select(pg, "pin-sub")
        assert actions_btn.count() == 0

        select(pg, "off-thread")
        assert actions_btn.count() == 0

        assert errors == [], errors
        context.close()
        print(width, height, "passed thread lifecycle parity checks")
    browser.close()
sys.exit(0)
