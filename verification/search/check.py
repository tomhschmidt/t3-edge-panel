"""WebKit acceptance test for server-side full-text search, older settled pagination,
and in-thread find across paginated transcripts (>48 messages) at 2560x720 and 1280x360.

Run: python3 verification/search/check.py
"""
from pathlib import Path
import os
import sys
from playwright.sync_api import expect, sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")

BRIDGE = r'''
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
  row("long-thread", "Long quantum diagnostics", { state: "running", activeRunId: "r-long", updatedAt: at(-1) }),
  row("body-match", "Database connection pool", { updatedAt: at(-3) }),
  row("recent-settled", "Recent settled audit", { settled: true, settledAt: at(-20), updatedAt: at(-20) }),
];

window.olderSettledBacklog = [
  row("paged-old-1", "Older settled sprint 1", { settled: true, settledAt: at(-120), updatedAt: at(-120) }),
  row("paged-old-2", "Older settled sprint 2", { settled: true, settledAt: at(-180), updatedAt: at(-180) }),
];

const olderSearchRow = row("older-match", "Archived quantum rollout", {
  settled: true,
  settledAt: at(-240),
  updatedAt: at(-240),
  project: "Core",
  projectId: "core",
});

// 120 messages so m5 and m45 are outside the newest 48 events (m72..m119).
const longMessages = Array.from({ length: 120 }, (_, i) => {
  const role = i % 2 === 0 ? "user" : "assistant";
  const text = i === 5
    ? "Early needle diagnostic on step 5."
    : i === 45
      ? "Middle needle checkpoint on step 45."
      : i === 115
        ? "Latest needle summary on step 115."
        : "Routine status entry number " + i + ".";
  return { id: "m" + i, role, text, runId: "r1", createdAt: at(-120 + i) };
});

const olderMatchMessages = [
  { id: "old-msg-1", role: "user", text: "Opening check for rollout.", createdAt: at(-250) },
  { id: "old-msg-2", role: "assistant", text: "The quantum calibration succeeded cleanly.", createdAt: at(-245) },
  { id: "old-msg-3", role: "user", text: "Great, marking settled.", createdAt: at(-240) },
];

window.calls = [];
window.olderFailOnce = true;

window.webkit = {
  messageHandlers: {
    panel: {
      postMessage(m) {
        if (m.op !== "rpc") return;
        let result = null;
        let error = null;
        let delay = 20;

        if (m.method === "snapshot") {
          result = {
            environments: [
              {
                id: "mac",
                name: "MacBook",
                online: true,
                olderSettledCount: window.olderSettledBacklog.length,
              },
            ],
            threads: window.rows,
          };
        } else if (m.method === "thread") {
          const tid = m.args?.threadId;
          if (tid === "older-match" && !window.rows.some(r => r.id === "older-match")) {
            window.rows.push(olderSearchRow);
          }
          const messages = tid === "long-thread"
            ? longMessages
            : tid === "older-match"
              ? olderMatchMessages
              : [{ id: "u1", role: "user", text: "Body contains quantum token." }];
          result = {
            messages,
            approvals: [],
            activeRunId: window.rows.find(r => r.id === tid)?.activeRunId ?? null,
          };
        } else if (m.method === "visit") {
          result = { status: "sent" };
        } else if (m.method === "search.threads") {
          window.calls.push({ method: m.method, args: m.args });
          const q = String(m.args?.query || "").toLowerCase();
          if (q.includes("quantum")) {
            result = {
              partial: false,
              matches: [
                {
                  environmentId: "mac",
                  environmentName: "MacBook",
                  threadId: "long-thread",
                  projectId: "relay",
                  title: "Long quantum diagnostics",
                  project: "Relay",
                  source: "assistant",
                  snippet: "Quantum pipeline initialized cleanly",
                  messageCreatedAt: at(-2),
                  messageId: "m115",
                  score: 1.0,
                  thread: window.rows.find(r => r.id === "long-thread"),
                },
                {
                  environmentId: "mac",
                  environmentName: "MacBook",
                  threadId: "body-match",
                  projectId: "relay",
                  title: "Database connection pool",
                  project: "Relay",
                  source: "user",
                  snippet: "Body contains quantum token for pool sizing",
                  messageCreatedAt: at(-3),
                  messageId: "u1",
                  score: 0.9,
                  thread: window.rows.find(r => r.id === "body-match"),
                },
                {
                  environmentId: "mac",
                  environmentName: "MacBook",
                  threadId: "older-match",
                  projectId: "core",
                  title: "Archived quantum rollout",
                  project: "Core",
                  source: "assistant",
                  snippet: "The quantum calibration succeeded cleanly.",
                  messageCreatedAt: at(-245),
                  messageId: "old-msg-2",
                  score: 0.85,
                  thread: olderSearchRow,
                },
              ],
            };
          } else {
            result = { partial: false, matches: [] };
          }
        } else if (m.method === "threads.olderSettled") {
          window.calls.push({ method: m.method, args: m.args });
          if (window.olderFailOnce) {
            window.olderFailOnce = false;
            error = "Temporary network error loading older settled threads.";
          } else {
            const loaded = window.olderSettledBacklog.splice(0, m.args?.limit || 25);
            window.rows.push(...loaded);
            result = {
              loaded: loaded.length,
              hasMore: window.olderSettledBacklog.length > 0,
              remaining: window.olderSettledBacklog.length,
            };
          }
        } else if (m.method === "search.thread") {
          window.calls.push({ method: m.method, args: m.args });
          const q = String(m.args?.query || "").toLowerCase();
          if (m.args?.threadId === "long-thread" && q === "needle") {
            result = {
              total: 3,
              matches: [
                { entryId: "m5", messageId: "m5", runId: "r1", occurrence: 0, snippet: "Early needle diagnostic on step 5." },
                { entryId: "m45", messageId: "m45", runId: "r1", occurrence: 0, snippet: "Middle needle checkpoint on step 45." },
                { entryId: "m115", messageId: "m115", runId: "r1", occurrence: 0, snippet: "Latest needle summary on step 115." },
              ],
            };
          } else {
            result = { total: 0, matches: [] };
          }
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


def check_no_overflow(pg, label):
    ok = pg.locator("#app").evaluate(
        "e => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1"
    )
    assert ok, f"root viewport overflow during {label}"


def check_buttons_fit(pg, selector):
    bad = pg.evaluate(
        """s => {
          const bad = [];
          for (const n of document.querySelectorAll(s + ' button')) {
            const r = n.getBoundingClientRect();
            if (r.height < 40) bad.push('short:' + (n.getAttribute('aria-label') || n.textContent) + ':' + r.height);
            if (r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5 || r.left < -0.5 || r.top < -0.5)
              bad.push('offscreen:' + (n.getAttribute('aria-label') || n.textContent));
            if (n.scrollWidth > n.clientWidth + 1) bad.push('clipped:' + (n.getAttribute('aria-label') || n.textContent));
          }
          return bad;
        }""",
        selector,
    )
    assert bad == [], f"{selector} button geometry issues: {bad}"


def in_history_viewport(pg, message_id):
    return pg.locator(f'#history [data-message-id="{message_id}"]').evaluate(
        """node => {
          const r = node.getBoundingClientRect();
          const v = document.getElementById('history').getBoundingClientRect();
          return r.bottom > v.top && r.top < v.bottom;
        }"""
    )


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height}, has_touch=True)
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=BRIDGE)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length === 3")

        # 1. Server-side full-text search in the thread rail + opening an older settled match.
        pg.get_by_role("button", name="Filter threads").click()
        pg.locator(".filter-form button").click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("quantum")
        pg.locator(".key-layout button", has_text="Done").click()

        expect(pg.locator("#search-message-matches")).to_be_visible()
        # Local matching row shows snippet decoration with highlighted match.
        local_row = pg.locator('#threads .thread-row[data-thread-key=\'["mac","long-thread"]\']')
        expect(local_row.locator(".search-snippet mark.search-hit")).to_have_count(1)
        # Body-only active match and older settled match appear under Message matches.
        body_match = pg.locator('.search-match-row[data-match-thread-key=\'["mac","body-match"]\']')
        older_match = pg.locator('.search-match-row[data-match-thread-key=\'["mac","older-match"]\']')
        expect(body_match).to_be_visible()
        expect(older_match).to_be_visible()
        expect(older_match.locator(".search-settled-tag")).to_have_text("Settled")
        check_no_overflow(pg, f"rail-search-{width}")

        # Open older settled match -> selects thread, loads history, highlights matched message.
        older_match.click()
        expect(pg.locator(".title-card h1")).to_have_text("Archived quantum rollout")
        expect(pg.locator('#history [data-message-id="old-msg-2"].find-match-active')).to_be_visible()
        assert in_history_viewport(pg, "old-msg-2")

        # Close filter bar.
        pg.get_by_role("button", name="Filter threads").click()
        expect(pg.locator("#search-message-matches")).to_have_count(0)

        # 2. Older settled threads pagination inside the Settled shelf.
        pg.locator(".filters .tab", has_text="All threads").click()
        settled_toggle = pg.locator('.shelf-toggle[data-shelf="settled"]')
        expect(settled_toggle).to_contain_text("Settled · ")
        expect(settled_toggle).to_contain_text("+")
        settled_toggle.click()
        load_btn = pg.locator("#load-older-settled")
        expect(load_btn).to_be_visible()
        assert load_btn.bounding_box()["height"] >= 44, load_btn.bounding_box()

        # First tap triggers simulated failure and shows retry state.
        load_btn.click()
        expect(pg.locator(".older-settled-error")).to_be_visible()
        expect(load_btn).to_contain_text("Retry")

        # Second tap loads both older settled threads and clears the Load older button.
        load_btn.click()
        expect(pg.locator('#threads .thread-row[data-thread-key=\'["mac","paged-old-1"]\']')).to_be_visible()
        expect(pg.locator('#threads .thread-row[data-thread-key=\'["mac","paged-old-2"]\']')).to_be_visible()
        expect(load_btn).to_have_count(0)
        check_no_overflow(pg, f"older-settled-{width}")

        # 3. In-thread Find bar opened from Thread Actions, stepping across paginated messages (>48!).
        pg.locator('#threads .thread-row[data-thread-key=\'["mac","long-thread"]\']').click()
        expect(pg.locator(".title-card h1")).to_have_text("Long quantum diagnostics")
        expect(pg.locator("#history article")).to_have_count(48)
        expect(pg.locator('#history [data-message-id="m119"]')).to_be_visible()
        expect(pg.locator('#history [data-message-id="m5"]')).to_have_count(0)

        # Open Thread Actions -> Find in thread.
        pg.locator("#thread-actions-btn").click()
        sheet = pg.locator("#thread-actions-sheet")
        sheet.wait_for()
        pg.wait_for_timeout(450)
        check_buttons_fit(pg, "#thread-actions-sheet")
        sheet.locator('[data-action="find"]').click()
        sheet.wait_for(state="detached")

        find_bar = pg.locator("#thread-find-bar")
        expect(find_bar).to_be_visible()
        check_buttons_fit(pg, "#thread-find-bar")
        for btn_id in ("#find-query-btn", "#find-prev-btn", "#find-next-btn", "#find-close-btn"):
            box = pg.locator(btn_id).bounding_box()
            assert box["height"] >= 44, (btn_id, box)
        check_no_overflow(pg, f"find-bar-open-{width}")

        # Enter query "needle" via touch keyboard.
        pg.locator("#find-query-btn").click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("needle")
        pg.locator(".key-layout button", has_text="Done").click()

        # Match 1 of 3 -> automatically pages reading.js to mount m5 and highlights it!
        expect(pg.locator("#find-match-count")).to_have_text("1 of 3")
        expect(pg.locator('#history [data-message-id="m5"].find-match-active')).to_be_visible()
        assert in_history_viewport(pg, "m5")
        if shots:
            pg.screenshot(path=f"{shots}/search-find-bar-{width}.png")

        # Next -> 2 of 3 (m45, middle page).
        pg.locator("#find-next-btn").click()
        expect(pg.locator("#find-match-count")).to_have_text("2 of 3")
        expect(pg.locator('#history [data-message-id="m45"].find-match-active')).to_be_visible()
        assert in_history_viewport(pg, "m45")

        # Next -> 3 of 3 (m115, latest page).
        pg.locator("#find-next-btn").click()
        expect(pg.locator("#find-match-count")).to_have_text("3 of 3")
        expect(pg.locator('#history [data-message-id="m115"].find-match-active')).to_be_visible()
        assert in_history_viewport(pg, "m115")

        # Prev -> back to 2 of 3 (m45).
        pg.locator("#find-prev-btn").click()
        expect(pg.locator("#find-match-count")).to_have_text("2 of 3")
        expect(pg.locator('#history [data-message-id="m45"].find-match-active')).to_be_visible()

        # No matches case.
        pg.locator("#find-query-btn").click()
        pg.locator("#keyinput").wait_for()
        pg.locator("#keyinput").fill("zzzz")
        pg.locator(".key-layout button", has_text="Done").click()
        expect(pg.locator("#find-match-count")).to_have_text("No matches")
        assert pg.locator("#find-prev-btn").is_disabled()
        assert pg.locator("#find-next-btn").is_disabled()
        expect(pg.locator("#history .find-match-active")).to_have_count(0)

        # Close find bar -> removed cleanly from DOM.
        pg.locator("#find-close-btn").click()
        expect(find_bar).to_have_count(0)
        check_no_overflow(pg, f"find-bar-closed-{width}")

        assert errors == [], errors
        context.close()
        print(width, height, "passed server thread search, older settled pagination, and in-thread find")
    browser.close()
sys.exit(0)
