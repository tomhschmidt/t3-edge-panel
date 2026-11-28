"""Exercise round-two panel workflows in real WebKit with a synthetic native bridge.

Run with Playwright for Python and its WebKit browser installed:
    python3 verification/ux-round2/acceptance.py
The browser only opens the local panel file and never contacts a T3 environment.
"""

from pathlib import Path
import hashlib
import json
import re
import subprocess
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
URL = (ROOT / "ui/index.html").as_uri()
BRIDGE = """
Object.defineProperty(window, 'webkit', {configurable:true, value:{messageHandlers:{panel:{
  async postMessage(message) {
    const reply = await window.mockPanel(message);
    if (message.op === 'rpc') {
      dispatchEvent(new CustomEvent('panel-native', {detail:{type:'rpc',id:message.id,...reply}}));
    }
  }
}}}});
"""
TOOL_RAW = "p95 281 ms exceeds target\nTrace: <samples> & details"
TOOLS = [
    {
        "id": "first",
        "type": "command_execution",
        "title": "Benchmark cold navigation",
        "input": "npm run bench",
        "output": TOOL_RAW,
        "status": "failed",
        "startedAt": "2026-11-28T14:01:00Z",
    },
    {
        "id": "second",
        "type": "command_execution",
        "title": "Run route resolver tests",
        "input": "npm run test",
        "output": "12 tests passed",
        "status": "completed",
        "startedAt": "2026-11-28T14:03:00Z",
    },
]


def tool_messages():
    command = (
        'import {detail} from "./backend/model.mjs"; console.log(JSON.stringify(detail({projection:{turnItems:'
        + json.dumps(TOOLS)
        + "}}).messages));"
    )
    return json.loads(
        subprocess.check_output(
            ["node", "--input-type=module", "-e", command], cwd=ROOT, text=True
        )
    )


class Fixture:
    def __init__(self):
        self.hosts = [
            {"id": "local", "name": "MacBook", "online": True},
            {"id": "remote", "name": "Build Mac", "online": True},
        ]
        specs = [
            ("local", "same", "Local trace", "Relay", "running"),
            ("remote", "review", "Release review", "Relay", "needs_input"),
            ("local", "docs", "Verify documentation", "Docs", "needs_input"),
            ("remote", "same", "Cold startup", "Relay", "idle"),
            ("local", "rest", "Render graphs", "Relay", "idle"),
        ]
        self.rows = [
            dict(
                environmentId=e,
                id=i,
                title=t,
                project=p,
                projectId=p.lower(),
                state=s,
                projectIcon={"kind": "monogram", "color": "blue", "text": p[:2]},
                updatedAt=f"2026-11-28T14:0{n}:00Z",
            )
            for n, (e, i, t, p, s) in enumerate(specs)
        ]
        options = [
            {"id": "accept", "label": "Allow once"},
            {"id": "decline", "label": "Deny"},
        ]
        self.requests = [
            {
                "id": i,
                "title": t,
                "detail": d,
                "options": options,
                "revision": hashlib.sha256(d.encode()).hexdigest(),
            }
            for i, t, d in [
                ("release", "Run release checks", "npm run check:release"),
                ("manifest", "Read the manifest", "cat dist/manifest.json"),
            ]
        ]
        self.docs_requests = [
            {
                "id": "release",
                "title": "Publish the docs index",
                "detail": "npm run docs:index",
                "options": options,
                "revision": hashlib.sha256(b"docs:index").hexdigest(),
            }
        ]
        self.tools = tool_messages()
        self.decisions = []
        self.side_effects = []
        self.snapshots = 0

    def respond(self, message):
        method = message.get("method")
        args = message.get("args", {})
        if message["op"] != "rpc":
            self.side_effects.append(message["op"])
            return {}
        if method == "snapshot":
            self.snapshots += 1
            return {"result": {"environments": self.hosts, "threads": self.rows}}
        if method == "thread":
            review = args["environmentId"] == "remote" and args["threadId"] == "review"
            msgs = (
                [
                    {
                        "id": "context",
                        "role": "assistant",
                        "text": "Check the staging release before tagging.",
                    }
                ]
                if review
                else self.tools
            )
            docs = (args["environmentId"], args["threadId"]) == ("local", "docs")
            if docs:
                msgs = [
                    {
                        "id": "docs-only",
                        "role": "assistant",
                        "text": "The local documentation index needs a refresh.",
                    }
                ]
            if (args["environmentId"], args["threadId"]) == ("remote", "same"):
                msgs = [
                    {
                        "id": "remote-result",
                        "role": "assistant",
                        "text": "Cold startup from the remote trace is 412 ms.",
                    }
                ]
            return {
                "result": {
                    "messages": msgs,
                    "approvals": self.requests
                    if review
                    else self.docs_requests
                    if docs
                    else [],
                }
            }
        if method == "approval":
            self.decisions.append(args)
            collection = (
                self.docs_requests
                if (args["environmentId"], args["threadId"]) == ("local", "docs")
                else self.requests
            )
            collection[:] = [r for r in collection if r["id"] != args["requestId"]]
            return {"result": {"ok": True}}
        if method == "send":
            self.side_effects.append(method)
        return {"result": None}


class Panel:
    def __init__(self, browser):
        self.context = browser.new_context(
            viewport={"width": 2560, "height": 720}, has_touch=True
        )
        self.page = self.context.new_page()
        self.data = Fixture()
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.expose_function("mockPanel", self.data.respond)
        self.page.add_init_script(script=BRIDGE)
        self.page.set_default_timeout(4500)
        self.page.goto(URL)
        expect(self.page.locator("h1")).to_have_text("Local trace")

    def row(self, title):
        return self.page.locator(".thread-row").filter(
            has=self.page.get_by_text(title, exact=True)
        )

    def refresh(self):
        before = self.data.snapshots
        self.page.evaluate(
            "dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))"
        )
        for _ in range(60):
            self.page.wait_for_timeout(60)
            if self.data.snapshots > before:
                return
        raise AssertionError("The panel ignored the native change notification")

    def close(self):
        self.context.close()
        assert not self.errors, self.errors
        assert not [
            op
            for op in self.data.side_effects
            if op == "send" or op.startswith("dictation.")
        ], self.data.side_effects


def queue(panel):
    p, d = panel.page, panel.data
    queue_button = p.locator("button.attention")
    expect(queue_button).to_contain_text("2")
    d.rows.reverse()
    panel.refresh()
    queue_button.tap()
    expect(p.locator(".thread-row")).to_have_count(2)
    expect(p.locator("h1")).to_have_text("Release review")
    expect(panel.row("Release review")).to_have_count(1)
    expect(panel.row("Verify documentation")).to_have_count(1)
    d.hosts[1]["online"] = False
    panel.refresh()
    expect(queue_button).to_contain_text("1")
    expect(panel.row("Release review")).to_have_count(0)
    expect(p.locator("h1")).to_have_text("Verify documentation")
    d.hosts[1]["online"] = True
    for row in d.rows:
        row["state"] = "idle"
    panel.refresh()
    expect(queue_button).to_contain_text("0")
    expect(p.locator(".thread-row")).to_have_count(0)
    expect(p.get_by_text(re.compile("No threads need input", re.I))).to_be_visible()


def projects(panel):
    p = panel.page
    p.get_by_role("button", name="All threads", exact=True).tap()
    p.locator(".project-picker").tap()
    options = p.locator(".project-option").filter(
        has=p.get_by_text("Relay", exact=True)
    )
    expect(options).to_have_count(2)
    remote = options.filter(has_text="Build Mac")
    local = options.filter(has_text="MacBook")
    expect(local).to_have_count(1)
    remote.tap()
    expect(p.locator(".thread-row")).to_have_count(2)
    expect(panel.row("Cold startup")).to_have_count(1)
    expect(panel.row("Local trace")).to_have_count(0)
    p.locator(".project-picker").tap()
    p.locator(".project-option").filter(has_text="All projects").tap()
    expect(p.locator(".thread-row")).to_have_count(5)


def approvals(panel):
    p, d = panel.page, panel.data
    panel.row("Release review").tap()
    expect(p.locator("#history")).to_contain_text(
        "Check the staging release before tagging."
    )
    expect(p.locator(".approval-entry")).to_have_count(2)
    p.locator('[data-request-id="manifest"]').tap()
    dialog = p.locator("#approval-inspector")
    expect(dialog).to_contain_text("cat dist/manifest.json")
    expect(dialog).to_contain_text("Read the manifest")
    decision = dialog.get_by_role("button", name=re.compile("Deny", re.I))
    # Dispatch the second click against the same captured control, as can happen on a double-tap.
    expected_revision = d.requests[1]["revision"]
    decision.evaluate("(button)=>{button.click();button.click();}")
    expect(p.locator(".approval-entry")).to_have_count(1)
    assert d.decisions == [
        dict(
            environmentId="remote",
            threadId="review",
            requestId="manifest",
            decision="decline",
            expectedRevision=expected_revision,
        )
    ], d.decisions
    expect(p.locator('[data-request-id="release"]')).to_be_visible()
    # Two hosts use the same request id. Switching must show and bind only
    # the local request, including after its host disconnects mid-inspection.
    panel.row("Verify documentation").tap()
    expect(p.locator("#history")).to_contain_text(
        "The local documentation index needs a refresh."
    )
    expect(p.locator(".approval-entry")).to_have_count(1)
    expect(p.locator(".approval-entry")).to_contain_text("Publish the docs index")
    expect(p.locator(".approval-entry")).not_to_contain_text("Run release checks")
    p.locator('[data-request-id="release"]').tap()
    expect(dialog).to_contain_text("MacBook")
    expect(dialog).to_contain_text("Docs")
    expect(dialog).to_contain_text("Verify documentation")
    expect(dialog).to_contain_text("npm run docs:index")
    guard = dialog.get_by_role(
        "button", name=re.compile("Allow once", re.I)
    ).element_handle()
    d.hosts[0]["online"] = False
    panel.refresh()
    p.wait_for_function(
        "!document.querySelector('#approval-inspector[open]') || [...document.querySelectorAll('#approval-inspector button')].filter(b=>b.textContent.includes('Allow once')).every(b=>b.disabled)"
    )
    guard.evaluate("(button)=>button.click()")
    assert len(d.decisions) == 1, "Offline approval made an RPC"
    d.hosts[0]["online"] = True
    panel.refresh()
    if dialog.is_visible():
        dialog.get_by_role("button", name="Back", exact=True).tap()
    panel.row("Release review").tap()
    expect(p.locator(".approval-entry")).to_contain_text("Run release checks")
    p.locator('[data-request-id="release"]').tap()
    expect(dialog).to_be_visible()
    handle = dialog.get_by_role(
        "button", name=re.compile("Allow once", re.I)
    ).element_handle()
    d.requests = []
    panel.refresh()
    expect(dialog).to_have_count(0)
    handle.evaluate("(button)=>button.click()")
    assert len(d.decisions) == 1, "A stale decision was dispatched"


def tools(panel):
    p = panel.page
    fail = p.locator(".tool-activity").filter(has_text="Benchmark cold navigation")
    passed = p.locator(".tool-activity").filter(has_text="Run route resolver tests")
    expect(fail.locator("summary")).to_contain_text("Failed")
    expect(passed.locator("summary")).to_contain_text("Completed")
    assert not fail.get_attribute("open") and not passed.get_attribute("open")
    fail.locator("summary").tap()
    expect(fail.locator("pre")).to_be_visible()
    assert TOOL_RAW in fail.locator("pre").inner_text()
    assert not passed.locator("pre").is_visible()


def restore(panel):
    p, d = panel.page, panel.data
    p.get_by_role("button", name="All threads", exact=True).tap()
    p.locator(".project-picker").tap()
    p.locator(".project-option").filter(has_text="Build Mac").filter(
        has_text="Relay"
    ).tap()
    panel.row("Cold startup").tap()
    expect(p.locator("h1")).to_have_text("Cold startup")
    expect(p.locator("#history")).to_contain_text(
        "Cold startup from the remote trace is 412 ms."
    )
    expect(p.locator("#history")).not_to_contain_text("Benchmark cold navigation")
    saved_rows = list(d.rows)
    remote = [row for row in d.rows if row["environmentId"] == "remote"]
    d.rows = [row for row in d.rows if row not in remote]
    d.hosts[1]["online"] = False
    p.reload()
    expect(p.locator(".project-picker")).to_contain_text("Relay")
    expect(p.locator(".thread-row")).to_have_count(0)
    expect(
        p.get_by_text(re.compile("Cold startup.*Build Mac.*offline", re.I))
    ).to_be_visible()
    d.hosts[1]["online"] = True
    d.rows = saved_rows
    panel.refresh()
    expect(p.locator("h1")).to_have_text("Cold startup")
    expect(p.locator("#history")).to_contain_text(
        "Cold startup from the remote trace is 412 ms."
    )
    expect(p.locator("#history")).not_to_contain_text("Benchmark cold navigation")
    expect(panel.row("Cold startup")).to_be_visible()
    expect(panel.row("Local trace")).to_have_count(0)
    p.reload()
    expect(p.locator("h1")).to_have_text("Cold startup")
    expect(p.locator("#history")).to_contain_text(
        "Cold startup from the remote trace is 412 ms."
    )
    expect(p.locator("#history")).not_to_contain_text("Benchmark cold navigation")
    before = list(d.decisions)

    def assert_stale():
        expect(
            p.get_by_text(re.compile(r"Cold startup", re.I)).filter(visible=True).first
        ).to_be_visible()
        expect(p.locator("body")).to_contain_text(
            re.compile("removed|closed|no longer available", re.I)
        )
        expect(
            p.get_by_role(
                "button",
                name=re.compile("^(Dictate reply|Type reply|Review draft|Send reply)$"),
            )
        ).to_have_count(0)
        expect(panel.row("Release review")).to_be_visible()
        assert d.decisions == before

    d.rows = [row for row in d.rows if row["title"] != "Cold startup"]
    panel.refresh()
    assert_stale()
    # The same behavior applies if the removal happens while the panel is closed.
    d.rows = saved_rows
    panel.refresh()
    panel.row("Cold startup").tap()
    expect(p.locator("h1")).to_have_text("Cold startup")
    d.rows = [row for row in d.rows if row["title"] != "Cold startup"]
    p.reload()
    assert_stale()
    panel.row("Release review").tap()
    expect(p.locator("h1")).to_have_text("Release review")
    expect(p.locator("#history")).to_contain_text(
        "Check the staging release before tagging."
    )


if __name__ == "__main__":
    failures = []
    with sync_playwright() as pw:
        browser = pw.webkit.launch()
        print("WebKit", browser.version, flush=True)
        try:
            for check in [queue, projects, approvals, tools, restore]:
                panel = Panel(browser)
                try:
                    check(panel)
                    print("PASS", check.__name__, flush=True)
                except Exception as exc:
                    failures.append((check.__name__, str(exc)))
                    print("FAIL", check.__name__, str(exc), flush=True)
                finally:
                    panel.close()
        finally:
            browser.close()
    if failures:
        raise SystemExit(1)
