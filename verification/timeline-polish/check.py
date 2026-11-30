"""Conversation timeline parity checks in WebKit at 2560x720 and 1280x360.

Verifies:
- File attachment chips and lazy-loaded image thumbnails + unavailable fallback
- Touch-friendly fullscreen image lightbox (open, filename/size, Close, Escape, backdrop dismiss)
- Completed-turn work group collapsing (2+ tools/thoughts + diffstat) and open-state retention
- Single isolated tool, active running turn, and failed tool groups stay uncollapsed
- Message timestamps, one-tap Copy button (raw markdown text), and T3 user card hierarchy
- Zero horizontal/vertical viewport overflow
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

UI = Path(__file__).resolve().parents[2] / "ui/index.html"

# Tiny valid 1x1 blue PNG data URL
PNG_DATA_URL = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
)

BRIDGE = f"""
const PNG_DATA_URL = {PNG_DATA_URL!r};
window.calls = [];
const threads = [
  {{
    id: "done-thread",
    environmentId: "mac",
    title: "Completed timeline parity",
    project: "Edge Panel",
    projectId: "edge",
    projectIcon: {{ kind: "monogram", text: "EP", color: "blue" }},
    providerDriver: "codex",
    providerLabel: "OpenAI Codex",
    modelLabel: "GPT-6.2",
    state: "idle",
    activeRunId: null,
    updatedAt: "2026-11-29T12:00:00.000Z",
  }},
  {{
    id: "active-thread",
    environmentId: "mac",
    title: "Active and failed turns",
    project: "Edge Panel",
    projectId: "edge",
    projectIcon: {{ kind: "monogram", text: "EP", color: "blue" }},
    providerDriver: "claudeAgent",
    providerLabel: "Claude",
    modelLabel: "Opus",
    state: "running",
    activeRunId: "r-live",
    updatedAt: "2026-11-29T12:05:00.000Z",
  }},
];

const details = {{
  "done-thread": {{
    activeRunId: null,
    approvals: [],
    messages: [
      {{
        id: "u-att",
        role: "user",
        runId: "r1",
        text: "Please check **spec.pdf** and the attached mockup.",
        createdAt: "2026-11-29T11:50:00.000Z",
        attachments: [
          {{ id: "file-1", type: "file", name: "spec.pdf", mimeType: "application/pdf", sizeBytes: 145408 }},
          {{ id: "img-ok", type: "image", name: "mockup.png", mimeType: "image/png", sizeBytes: 24576 }},
          {{ id: "img-fail", type: "image", name: "missing.png", mimeType: "image/png", sizeBytes: 4096 }},
        ],
      }},
      {{
        id: "th-1",
        role: "reasoning",
        runId: "r1",
        text: "Reviewing the spec and checking ui/reading.js.",
        streaming: false,
        createdAt: "2026-11-29T11:50:10.000Z",
      }},
      {{
        id: "tool-1",
        role: "tool",
        runId: "r1",
        kind: "file_change",
        title: "Edit ui/reading.js",
        status: "completed",
        additions: 20,
        deletions: 5,
        text: "+20 -5 diff body",
        createdAt: "2026-11-29T11:50:20.000Z",
      }},
      {{
        id: "tool-2",
        role: "tool",
        runId: "r1",
        kind: "file_change",
        title: "Edit ui/timeline-polish.css",
        status: "completed",
        additions: 4,
        deletions: 1,
        text: "+4 -1 css body",
        createdAt: "2026-11-29T11:50:30.000Z",
      }},
      {{
        id: "a-1",
        role: "assistant",
        runId: "r1",
        text: "Updated the timeline with `attachments` and **work groups**.",
        createdAt: "2026-11-29T11:51:00.000Z",
      }},
      {{
        id: "u-single",
        role: "user",
        runId: "r2",
        text: "Run a quick check.",
        createdAt: "2026-11-29T11:52:00.000Z",
      }},
      {{
        id: "tool-single",
        role: "tool",
        runId: "r2",
        kind: "command_execution",
        title: "npm test",
        status: "completed",
        text: "All green",
        createdAt: "2026-11-29T11:52:10.000Z",
      }},
      {{
        id: "a-2",
        role: "assistant",
        runId: "r2",
        text: "All tests pass.",
        createdAt: "2026-11-29T11:52:20.000Z",
      }},
    ],
  }},
  "active-thread": {{
    activeRunId: "r-live",
    approvals: [],
    messages: [
      {{ id: "au1", role: "user", runId: "r-done", text: "First turn", createdAt: "2026-11-29T12:00:00.000Z" }},
      {{ id: "at1", role: "tool", runId: "r-done", kind: "command_execution", title: "git status", status: "completed", text: "clean", createdAt: "2026-11-29T12:00:05.000Z" }},
      {{ id: "at2", role: "tool", runId: "r-done", kind: "command_execution", title: "git diff", status: "completed", text: "empty", createdAt: "2026-11-29T12:00:10.000Z" }},
      {{ id: "aa1", role: "assistant", runId: "r-done", text: "First turn complete.", createdAt: "2026-11-29T12:00:15.000Z" }},
      {{ id: "au-fail", role: "user", runId: "r-fail", text: "Run build", createdAt: "2026-11-29T12:01:00.000Z" }},
      {{ id: "af1", role: "tool", runId: "r-fail", kind: "command_execution", title: "npm run lint", status: "completed", text: "ok", createdAt: "2026-11-29T12:01:05.000Z" }},
      {{ id: "af2", role: "tool", runId: "r-fail", kind: "command_execution", title: "npm run build", status: "failed", text: "exit 1", createdAt: "2026-11-29T12:01:10.000Z" }},
      {{ id: "aa-fail", role: "assistant", runId: "r-fail", text: "Build failed.", createdAt: "2026-11-29T12:01:15.000Z" }},
      {{ id: "au-live", role: "user", runId: "r-live", text: "Fix the build", createdAt: "2026-11-29T12:02:00.000Z" }},
      {{ id: "al1", role: "tool", runId: "r-live", kind: "command_execution", title: "Inspect error", status: "completed", text: "found", createdAt: "2026-11-29T12:02:05.000Z" }},
      {{ id: "al2", role: "tool", runId: "r-live", kind: "command_execution", title: "Apply fix", status: "completed", text: "done", createdAt: "2026-11-29T12:02:10.000Z" }},
    ],
  }},
}};

window.webkit = {{
  messageHandlers: {{
    panel: {{
      postMessage(msg) {{
        calls.push(msg);
        if (msg.op === "clipboard.copy") {{
          setTimeout(() => dispatchEvent(new CustomEvent("panel-native", {{
            detail: {{ type: "clipboard", requestId: msg.requestId, ok: true }},
          }})), 0);
          return;
        }}
        if (msg.op !== "rpc") return;
        let result = {{ ok: true }};
        let error;
        if (msg.method === "snapshot") {{
          result = {{ environments: [{{ id: "mac", name: "MacBook", online: true }}], threads }};
        }} else if (msg.method === "thread") {{
          result = details[msg.args.threadId];
        }} else if (msg.method === "attachment.image") {{
          if (msg.args.attachmentId === "img-ok") {{
            result = {{
              dataUrl: PNG_DATA_URL,
              mimeType: "image/png",
              name: "mockup.png",
              sizeBytes: 24576,
            }};
          }} else {{
            error = "Attachment image unavailable.";
          }}
        }}
        setTimeout(() => dispatchEvent(new CustomEvent("panel-native", {{
          detail: error
            ? {{ type: "rpc", id: msg.id, error }}
            : {{ type: "rpc", id: msg.id, result: structuredClone(result) }},
        }})), 10);
      }},
    }},
  }},
}};
"""


def run_viewport(browser, width, height):
    ctx = browser.new_context(viewport={"width": width, "height": height}, has_touch=True)
    pg = ctx.new_page()
    pg.set_default_timeout(5000)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.add_init_script(script=BRIDGE)
    pg.goto(UI.as_uri())

    pg.wait_for_function("state.threads.length === 2")
    pg.get_by_role("button", name="All threads", exact=True).click()
    pg.evaluate("selectThread(state.threads.find(t => t.id === 'done-thread'))")
    pg.locator('article[data-message-id="u-att"]').wait_for()

    # 1. User card visual distinction, timestamps, and one-tap Copy button.
    user_article = pg.locator('article[data-message-id="u-att"]')
    asst_article = pg.locator('article[data-message-id="a-1"]')
    assert "msg-user" in (user_article.get_attribute("class") or "")
    assert "msg-assistant" in (asst_article.get_attribute("class") or "")
    user_bg = user_article.evaluate("e => getComputedStyle(e).backgroundColor")
    asst_bg = asst_article.evaluate("e => getComputedStyle(e).backgroundColor")
    assert user_bg != asst_bg, (user_bg, asst_bg)
    assert user_article.locator("time.msg-time").get_attribute("datetime") == "2026-11-29T11:50:00.000Z"
    assert asst_article.locator("time.msg-time").get_attribute("datetime") == "2026-11-29T11:51:00.000Z"

    # Copy raw markdown from assistant message.
    copy_btn = asst_article.get_by_role("button", name="Copy message")
    copy_btn.click()
    asst_article.get_by_role("button", name="Copied").wait_for()
    copied = pg.evaluate("calls.findLast(c => c.op === 'clipboard.copy').text")
    assert copied == "Updated the timeline with `attachments` and **work groups**.", copied

    # 2. File attachment chip, image thumbnail loading, unavailable fallback, and lightbox.
    file_chip = user_article.locator('.msg-attachment-chip[data-attachment-id="file-1"]')
    assert "spec.pdf" in file_chip.inner_text()
    assert "142 KB" in file_chip.inner_text()

    img_card = user_article.locator('.msg-image-card[data-attachment-id="img-ok"]')
    img_card.scroll_into_view_if_needed()
    pg.wait_for_function(
        "() => document.querySelector('.msg-image-card[data-attachment-id=\"img-ok\"]')?.classList.contains('loaded')"
    )
    assert img_card.locator("img.msg-image-thumb").evaluate("i => i.naturalWidth > 0")

    fail_card = user_article.locator('.msg-image-card[data-attachment-id="img-fail"]')
    pg.wait_for_function(
        "() => document.querySelector('.msg-image-card[data-attachment-id=\"img-fail\"]')?.classList.contains('failed')"
    )
    assert "Preview unavailable" in fail_card.inner_text()
    assert fail_card.is_disabled()

    # Re-render uses LRU cache and does not re-fetch img-ok.
    fetches_before = pg.evaluate(
        "calls.filter(c => c.method === 'attachment.image' && c.args.attachmentId === 'img-ok').length"
    )
    assert fetches_before == 1
    pg.evaluate("render()")
    fetches_after = pg.evaluate(
        "calls.filter(c => c.method === 'attachment.image' && c.args.attachmentId === 'img-ok').length"
    )
    assert fetches_after == 1

    # Open lightbox on tap, inspect filename/size/img, close via Close button.
    img_card.click()
    lightbox = pg.locator("#attachment-lightbox")
    lightbox.wait_for(state="visible")
    assert "mockup.png" in lightbox.inner_text()
    assert "24 KB" in lightbox.inner_text()
    assert lightbox.locator("img.lightbox-img").evaluate("i => i.naturalWidth > 0")
    assert lightbox.evaluate("d => d.scrollWidth <= d.clientWidth + 1 && d.scrollHeight <= d.clientHeight + 1")
    lightbox.get_by_role("button", name="Close image preview").click()
    lightbox.wait_for(state="detached")

    # Open again and dismiss via Escape.
    img_card.click()
    lightbox.wait_for(state="visible")
    pg.keyboard.press("Escape")
    lightbox.wait_for(state="detached")

    # Open again and dismiss via stage/backdrop click.
    img_card.click()
    lightbox.wait_for(state="visible")
    stage = lightbox.locator(".lightbox-stage")
    box = stage.bounding_box()
    pg.mouse.click(box["x"] + 6, box["y"] + 6)
    lightbox.wait_for(state="detached")

    # 3. Completed-turn work group collapsing & expansion + single tool stays uncollapsed.
    groups = pg.locator("#history details.work-group")
    assert groups.count() == 1, f"expected 1 collapsed group, got {groups.count()}"
    summary_text = groups.first.locator("> summary.work-group-summary").inner_text()
    assert "Worked · 2 tools · 1 thought" in summary_text, summary_text
    assert "+24" in summary_text and "−6" in summary_text, summary_text
    assert not groups.first.evaluate("d => d.open")

    # Single isolated tool (tool-single) must NOT be inside a work-group.
    assert pg.locator('details.work-group article[data-message-id="tool-single"]').count() == 0
    assert pg.locator('article[data-message-id="tool-single"]').is_visible()

    # Expand work-group, verify original articles inside, and verify open state persists across render & thread switch.
    groups.first.locator("> summary.work-group-summary").click()
    assert groups.first.evaluate("d => d.open")
    assert groups.first.locator('article[data-message-id="th-1"]').is_visible()
    assert groups.first.locator('article[data-message-id="tool-1"]').is_visible()
    assert groups.first.locator('article[data-message-id="tool-2"]').is_visible()
    pg.evaluate("render()")
    assert pg.locator("#history details.work-group").first.evaluate("d => d.open")

    # 4. Switch to active-thread: prior completed turn collapses, failed group & active turn stay uncollapsed!
    pg.evaluate("selectThread(state.threads.find(t => t.id === 'active-thread'))")
    pg.locator('article[data-message-id="al2"]').wait_for()
    active_groups = pg.locator("#history details.work-group")
    assert active_groups.count() == 1, f"expected only r-done collapsed, got {active_groups.count()}"
    assert "Worked · 2 tools" in active_groups.first.locator("> summary.work-group-summary").inner_text()
    assert active_groups.first.locator('article[data-message-id="at1"]').count() == 1
    assert active_groups.first.locator('article[data-message-id="at2"]').count() == 1
    # Failed group stays uncollapsed.
    assert pg.locator('details.work-group article[data-message-id="af2"]').count() == 0
    assert pg.locator('article[data-message-id="af2"]').is_visible()
    # Active running turn (r-live) stays uncollapsed.
    assert pg.locator('details.work-group article[data-message-id="al1"]').count() == 0
    assert pg.locator('article[data-message-id="al1"]').is_visible()
    assert pg.locator('article[data-message-id="al2"]').is_visible()

    # Switch back to done-thread: work-group open state was restored!
    pg.evaluate("selectThread(state.threads.find(t => t.id === 'done-thread'))")
    pg.locator('article[data-message-id="u-att"]').wait_for()
    assert pg.locator("#history details.work-group").first.evaluate("d => d.open")

    # 5. Zero layout overflow on #app and #history.
    assert pg.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert pg.locator("#app").evaluate("e => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1")
    assert pg.locator("#history").evaluate("e => e.scrollWidth <= e.clientWidth + 1")
    assert not errors, errors
    ctx.close()
    print(f"timeline-polish ok {width}x{height}")


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.webkit.launch(headless=True)
        try:
            for w, h in [(2560, 720), (1280, 360)]:
                run_viewport(browser, w, h)
        finally:
            browser.close()
