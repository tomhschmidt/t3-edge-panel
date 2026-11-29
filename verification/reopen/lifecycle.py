"""Exercise interrupted mouse contact and dashboard suspension with an isolated WebKit bridge."""
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "new-thread"))
from check import Panel


def exercise(browser, size):
    panel = Panel(browser, size)
    page = panel.page
    try:
        item = page.locator(".thread-row.selected")
        expect(item).to_be_visible()
        page.wait_for_timeout(600)
        bounds = item.bounding_box()
        page.mouse.move(bounds["x"] + 15, bounds["y"] + 12)
        page.mouse.down()
        assert page.evaluate("panelDragActive()")
        panel.event({"type": "hidden"})
        assert not page.evaluate("panelDragActive()")
        page.mouse.up()
        reads = lambda: len([r for r in panel.host.calls if r.get("method") in ("snapshot", "thread")])
        before = reads()
        panel.host.rows[0]["title"] = "Changed while in Vardek"
        for _ in range(20):
            panel.event({"type": "changed"})
        page.evaluate("refresh()")
        page.wait_for_timeout(500)
        assert reads() == before, "The hidden panel issued background reads"
        snapshots = len([r for r in panel.host.calls if r.get("method") == "snapshot"])
        panel.event({"type": "visible"})
        for _ in range(10):
            panel.event({"type": "changed"})
        expect(page.get_by_role("heading", name="Changed while in Vardek")).to_be_visible()
        assert len([r for r in panel.host.calls if r.get("method") == "snapshot"]) == snapshots + 1
        panel.button("New thread").click()
        expect(panel.first_message).to_be_visible()
        panel.host.no_writes()
        print("PASS interrupted press, suspended reads, one catch-up and first click",size)
    finally:
        panel.close()


def interrupted_launch(browser, size):
    panel = Panel(browser, size)
    page = panel.page
    try:
        panel.open()
        panel.first_message.fill("Synthetic reopen check")
        start = panel.button("Start thread")
        expect(start).to_be_enabled()
        bounds = start.bounding_box()
        page.mouse.move(bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2)
        page.mouse.down()
        panel.event({"type": "hidden"})
        panel.event({"type": "visible"})
        page.mouse.up()
        expect(start).to_be_enabled()
        expect(panel.first_message).to_have_value("Synthetic reopen check")
        panel.host.no_writes()
        start.click()
        expect(page.locator(".thread-row.selected")).to_contain_text("Synthetic reopen check")
        assert len(panel.host.launches) == 1
        print("PASS interrupted launch release ignored, first fresh click launches once", size)
    finally:
        panel.close()


def overlapping_reads(browser, size, fail_old):
    panel = Panel(browser, size)
    page = panel.page
    try:
        history = page.locator("#history")
        expect(history).to_contain_text("No messages yet.")
        panel.host.created["fixture"] = {"row": panel.host.rows[0], "prompt": "Before hiding"}
        # Hold one response per method after the bridge has captured its old result.
        page.evaluate("""fail => {
            const seen = new Set();
            window.releaseOld = {};
            window.holdFixtureReply = message => {
                const method = message.method;
                if (!["thread","snapshot"].includes(method) || seen.has(method)) return;
                seen.add(method);
                return new Promise(release => {
                    releaseOld[method] = () => {
                        if (fail) dispatchEvent(new CustomEvent("panel-native", {detail:{
                            type:"rpc", id:message.id, error:"Read from the previous visit failed"
                        }}));
                        release();
                    };
                });
            };
            window.oldDetail = refreshDetail(current());
            window.oldSnapshot = refresh();
        }""", fail_old)
        page.wait_for_function("Boolean(releaseOld.thread && releaseOld.snapshot)")
        panel.event({"type": "hidden"})
        panel.host.rows[0]["title"] = "Reopened conversation"
        panel.host.created["fixture"]["prompt"] = "Fresh transcript"
        panel.event({"type": "visible"})
        heading = page.get_by_role("heading", name="Reopened conversation", exact=True)
        # Both fresh reads must reach the UI while the previous visit is still blocked.
        expect(heading).to_be_visible(timeout=2500)
        expect(history).to_contain_text("Fresh transcript", timeout=2500)
        page.evaluate("async () => { releaseOld.snapshot(); await oldSnapshot; }")
        assert heading.is_visible()
        assert "Environment offline" not in history.inner_text()
        page.evaluate("async () => { releaseOld.thread(); await oldDetail; }")
        assert "Fresh transcript" in history.inner_text()
        assert "previous visit failed" not in page.locator("body").inner_text()
        panel.host.no_writes()
        print("PASS late snapshot and detail", "errors" if fail_old else "results", size)
    finally:
        panel.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        with pw.webkit.launch() as browser:
            for dimensions in [(1280,360),(2560,720)]:
                exercise(browser, dimensions)
                interrupted_launch(browser, dimensions)
                for fail_old in [False, True]:
                    overlapping_reads(browser, dimensions, fail_old)
