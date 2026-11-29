"""Exercise the EDGE new-thread flow against an isolated, stateful native bridge.

Run with Playwright for Python and its WebKit installed:
    python3 verification/new-thread/check.py
"""

import argparse
import re
from copy import deepcopy
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BRIDGE = """
Object.defineProperty(window, 'webkit', {configurable:true,value:{messageHandlers:{panel:{
  async postMessage(message) {
    const reply = await window.fixtureBridge(message);
    if (message.op === 'rpc') {
      await window.holdFixtureReply?.(message);
      await new Promise(resolve => setTimeout(resolve, 25));
      dispatchEvent(new CustomEvent('panel-native',{detail:{type:'rpc',id:message.id,...reply}}));
    }
  }
}}}});
"""


class Host:
    """Two independent scopes intentionally reuse project and thread IDs."""

    def __init__(self):
        self.envs = [
            {"id": "local", "name": "MacBook", "online": True},
            {"id": "remote", "name": "Build Mac", "online": True},
            {"id": "asleep", "name": "Sleeping Mac", "online": False},
        ]
        self.rows = [
            self.row("local", "same", "Local conversation", "shared", "Relay"),
            self.row("remote", "same", "Remote conversation", "shared", "Relay"),
        ]
        self.projects = {
            "local": [{"id": "shared", "title": "Relay"}],
            "remote": [{"id": "shared", "title": "Relay"}, {"id": "empty", "title": "Empty lab"}],
        }
        self.calls = []
        self.launches = []
        self.outcomes = []
        self.created = {}
        self.voice = []
        self.catalog_changed = False
        self.refs_error = False

    @staticmethod
    def row(env, tid, title, project_id, project):
        return {
            "environmentId": env,
            "id": tid,
            "title": title,
            "projectId": project_id,
            "project": project,
            "state": "running",
            "modelLabel": "Standard",
            "providerLabel": "Fixture",
            "providerDriver": "codex",
        }

    def catalog(self, args):
        env = args["environmentId"]
        projects = self.projects[env]
        project = next((p["id"] for p in projects if p["id"] == args.get("projectId")), projects[0]["id"])
        models = [
            {"id": "standard", "label": "Standard", "options": []},
            {
                "id": "expert",
                "label": "Expert",
                "options": [
                    {
                        "id": "effort",
                        "label": "Effort",
                        "type": "select",
                        "options": [
                            {"id": "medium", "label": "Medium", "isDefault": True},
                            {"id": "high", "label": "High"},
                        ],
                        "currentValue": "medium",
                    }
                ],
            },
        ]
        traits = models[1]["options"]
        if self.catalog_changed:
            traits[0]["options"] = [{"id": "low", "label": "Low", "isDefault": True}]
            traits[0]["currentValue"] = "low"
        else:
            traits.append({"id": "annotate", "label": "Annotate", "type": "boolean", "currentValue": False})
        catalog = {
            "projects": projects,
            "projectId": project,
            "providers": [
                {
                    "id": env + "-agent",
                    "label": "Fixture",
                    "runtimeModes": ["approval-required", "auto"],
                    "driver": "codex",
                    "models": models,
                },
            ],
            "defaults": {
                "instanceId": env + "-agent",
                "model": "standard",
                "options": [],
                "runtimeMode": "approval-required",
                "interactionMode": "default",
                "workspace": "local",
                "baseRef": "main",
                "startFromOrigin": False,
            },
            "refs": [
                {"name": "main", "current": True, "isDefault": True},
                {"name": "release", "current": False, "isDefault": False},
            ],
            "nextCursor": None,
            "isRepo": True,
        }

        if self.refs_error:
            catalog.update(
                isRepo=None,
                refs=[],
                refsError="Could not load Git refs. Retry or choose the current checkout.",
            )
            catalog["defaults"]["baseRef"] = None
        return catalog

    def respond(self, message):
        self.calls.append(deepcopy(message))
        if message["op"].startswith("dictation."):
            self.voice.append(message)
        if message["op"] != "rpc":
            return {}
        method = message["method"]
        args = message["args"]
        if method == "snapshot":
            return {"result": {"environments": self.envs, "threads": self.rows}}
        if method == "thread":
            created = next(
                (
                    s
                    for s in self.created.values()
                    if s["row"]["environmentId"] == args["environmentId"]
                    and s["row"]["id"] == args["threadId"]
                ),
                None,
            )
            return {
                "result": {
                    "messages": [{"id": "initial", "role": "user", "text": created["prompt"]}]
                    if created
                    else [],
                    "approvals": [],
                }
            }
        if method == "creationOptions":
            return {"result": self.catalog(args)}
        if method == "launchThread":
            self.launches.append(deepcopy(args))
            outcome = self.outcomes.pop(0) if self.outcomes else "created"
            if outcome == "rejected":
                return {"result": {"status": outcome, "error": "Project settings changed."}}
            key = (args["environmentId"], args["clientId"])
            if key not in self.created:
                project = next(
                    p for p in self.projects[args["environmentId"]] if p["id"] == args["projectId"]
                )
                row = self.row(
                    args["environmentId"],
                    "created-" + args["clientId"],
                    args["text"][:70],
                    project["id"],
                    project["title"],
                )
                catalog = self.catalog(args)
                provider = next(p for p in catalog["providers"] if p["id"] == args["instanceId"])
                model = next(m for m in provider["models"] if m["id"] == args["model"])
                row.update(
                    providerLabel=provider["label"],
                    providerDriver=provider["driver"],
                    modelLabel=model["label"],
                )
                self.created[key] = {"row": row, "prompt": args["text"], "options": deepcopy(args["options"])}
            row = self.created[key]["row"]
            if outcome == "unknown":
                # Host accepted the command; shell publication and its first acknowledgement were lost.
                return {
                    "result": {"status": outcome, "threadId": row["id"], "error": "Connection interrupted."}
                }
            if row not in self.rows:
                self.rows.insert(0, row)
            return {"result": {"status": "created", "threadId": row["id"], "thread": row}}
        if method == "projectIcon":
            return {"result": {"icon": None}}
        return {"error": "Unexpected fixture method: " + method}

    def no_writes(self):
        assert not self.launches
        assert not [m for m in self.calls if m.get("method") in {"send", "approval"}]


class Panel:
    def __init__(self, browser, size, captures=None):
        self.host = Host()
        self.ctx = browser.new_context(viewport=dict(zip(["width", "height"], size)), has_touch=True)
        self.page = self.ctx.new_page()
        self.errors = []
        self.captures = captures
        self.page.set_default_timeout(4000)
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.expose_function("fixtureBridge", self.host.respond)
        self.page.add_init_script(script=BRIDGE)
        self.page.goto((ROOT / "ui/index.html").as_uri())
        expect(self.page.get_by_role("heading", name="Local conversation")).to_be_visible()

    def button(self, name):
        return self.page.get_by_role("button", name=name, exact=isinstance(name, str))

    def open(self, label="New thread"):
        self.button(label).tap()
        expect(self.first_message).to_be_visible()

    @property
    def first_message(self):
        return self.page.get_by_role("textbox", name="First message", exact=True)

    def event(self, detail):
        self.page.evaluate("(detail)=>dispatchEvent(new CustomEvent('panel-native',{detail}))", detail)

    def voice_event(self, request, state, text=""):
        self.event(
            {
                "type": "dictation",
                "requestId": request["requestId"],
                "state": state,
                "text": text,
                "environmentId": request.get("environmentId"),
                "threadId": request.get("threadId"),
            }
        )

    def pick(self, control, text):
        self.button(re.compile("^" + re.escape(control) + ":")).tap()
        self.page.get_by_role("dialog").get_by_text(text, exact=True).tap()
        expect(self.page.get_by_role("dialog")).to_have_count(0)

    def destination(self, host, project):
        self.button(re.compile("^Environment:")).tap()
        dialog = self.page.get_by_role("dialog")
        dialog.get_by_text(host, exact=True).tap()
        dialog.get_by_text(project, exact=True).tap()
        expect(dialog).to_have_count(0)

    def trait(self, label, choice):
        self.button("Model options").tap()
        expect(self.page.get_by_role("dialog").get_by_text(label, exact=True)).to_be_visible()
        self.page.get_by_role("dialog").get_by_text(choice, exact=True).tap()

    def check_geometry(self):
        assert self.page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        for name in ["Start thread", "Keyboard", "Dictate"]:
            box = self.button(name).bounding_box()
            size = self.page.viewport_size
            assert box and box["x"] >= -1 and box["y"] >= -1
            assert box["x"] + box["width"] <= size["width"] + 1, (name, box)
            assert box["y"] + box["height"] <= size["height"] + 1, (name, box)

    def shot(self, name):
        if self.captures:
            self.captures.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=self.captures / (name + ".png"))

    def close(self):
        self.ctx.close()
        assert not self.errors, self.errors


def edit_and_resume(panel):
    p = panel.page
    # Enter from an empty queue; an unrelated existing conversation is in storage on each host.
    panel.button(re.compile("^Needs input")).tap()
    expect(p.get_by_text("No threads need input", exact=True)).to_be_visible()
    panel.open()
    panel.check_geometry()
    expect(panel.button("Start thread")).to_be_disabled()
    panel.first_message.fill("   ")
    expect(panel.button("Start thread")).to_be_disabled()
    panel.first_message.fill("")
    panel.destination("Build Mac", "Empty lab")
    panel.host.no_writes()
    panel.button("Keyboard").tap()
    expect(p.locator("#keyinput")).to_be_visible()
    for key in ["r", "u", "n"]:
        panel.button(key).tap()
    panel.button("Done").tap()
    expect(panel.first_message).to_have_value("run")
    panel.button("Keep draft").tap()
    panel.host.no_writes()
    p.reload()
    panel.open("Resume draft")
    expect(panel.first_message).to_have_value("run")
    expect(panel.button(re.compile("^Project:"))).to_contain_text("Empty lab")
    panel.button("Dictate").tap()
    p.wait_for_timeout(75)
    request = panel.host.voice[-1]
    assert request["op"] == "dictation.start"
    panel.voice_event(request, "permission")
    expect(p.get_by_text("Allow microphone access in the macOS prompt on your main display")).to_be_visible()
    panel.voice_event(request, "recording")
    expect(p.get_by_text("Allow microphone access in the macOS prompt on your main display")).to_have_count(0)
    panel.button("Stop & review").tap()
    assert panel.host.voice[-1]["op"] == "dictation.stop"
    panel.voice_event(request, "final", "the benchmark")
    expect(panel.first_message).to_have_value(re.compile("run.*the benchmark"))
    before = panel.first_message.input_value()
    panel.button("Dictate").tap()
    p.wait_for_timeout(75)
    cancelled = panel.host.voice[-1]
    panel.voice_event(cancelled, "recording")
    panel.button("Cancel recording").tap()
    panel.voice_event(cancelled, "final", "ignore this late transcript")
    expect(panel.first_message).to_have_value(before)
    panel.host.no_writes()
    panel.shot("draft")
    panel.button("Start thread").tap()
    expect(p.locator(".thread-row.selected")).to_contain_text(before)
    expect(p.locator("#history")).to_contain_text(before)
    assert len(panel.host.launches) == 1
    launch = panel.host.launches[0]
    assert (launch["environmentId"], launch["projectId"], launch["text"]) == ("remote", "empty", before)
    assert launch["instanceId"] == "remote-agent"
    panel.shot("created")


def discard_and_change_host(panel):
    panel.open()
    panel.first_message.fill("Unsubmitted design note")
    panel.destination("Build Mac", "Empty lab")
    panel.pick("Model", "Expert")
    panel.destination("MacBook", "Relay")
    expect(panel.button(re.compile("^Project:"))).to_contain_text("Relay")
    expect(panel.button(re.compile("^Model:"))).to_contain_text("Standard")
    expect(panel.first_message).to_have_value("Unsubmitted design note")
    panel.button("Draft actions").tap()
    panel.button("Discard draft").tap()
    panel.button("Keep editing").tap()
    expect(panel.first_message).to_have_value("Unsubmitted design note")
    panel.button("Draft actions").tap()
    panel.button("Discard draft").tap()
    panel.button("Discard").tap()
    expect(panel.page.get_by_role("heading", name="Local conversation")).to_be_visible()
    panel.page.reload()
    panel.open()
    expect(panel.first_message).to_have_value("")
    expect(panel.button("Start thread")).to_be_disabled()
    panel.host.no_writes()


def restore_stale_traits(panel):
    panel.open()
    panel.pick("Model", "Expert")
    panel.trait("Effort", "High")
    panel.trait("Annotate", "On")
    panel.first_message.fill("Run with the current model capabilities")
    panel.button("Keep draft").tap()
    panel.host.catalog_changed = True
    panel.page.reload()
    panel.open("Resume draft")
    expect(panel.page.get_by_role("status").filter(has_text="Model options changed")).to_be_visible()
    expect(panel.button("Model options")).to_contain_text("Low")
    expect(panel.button("Model options")).not_to_contain_text("Annotate")
    expect(panel.first_message).to_have_value("Run with the current model capabilities")
    panel.host.no_writes()
    panel.button("Start thread").tap()
    expect(panel.page.locator("#history")).to_contain_text("Run with the current model capabilities")
    assert panel.host.launches[0]["options"] == []


def unavailable_refs(panel):
    panel.open()
    panel.button(re.compile("^Workspace:")).tap()
    panel.page.get_by_role("dialog").get_by_text("New worktree", exact=True).tap()
    panel.page.get_by_role("dialog").get_by_text("release", exact=True).tap()
    message = "Check the release branch"
    panel.first_message.fill(message)
    panel.button("Keep draft").tap()
    panel.host.refs_error = True
    panel.page.reload()
    panel.open("Resume draft")
    workspace = panel.button(re.compile("^Workspace:"))
    expect(panel.button("Retry refs")).to_be_visible()
    expect(workspace).to_contain_text("release")
    expect(panel.button("Start thread")).to_be_disabled()
    expect(panel.first_message).to_have_value(message)
    panel.host.no_writes()
    panel.host.refs_error = False
    panel.button("Retry refs").tap()
    expect(panel.button("Start thread")).to_be_enabled()
    expect(panel.button("Retry refs")).to_have_count(0)
    expect(workspace).to_contain_text("release")
    panel.button("Keep draft").tap()
    panel.host.refs_error = True
    panel.open("Resume draft")
    expect(panel.button("Retry refs")).to_be_visible()
    expect(panel.button("Start thread")).to_be_disabled()
    panel.pick("Workspace", "Current checkout")
    panel.host.no_writes()
    panel.button("Start thread").tap()
    expect(panel.page.locator("#history")).to_contain_text(message)
    (launch,) = panel.host.launches
    assert launch["workspace"] == "local" and launch["localExplicit"] is True
    assert "baseRef" not in launch


def keyboard_selection_and_dictation(panel):
    panel.open()
    field = panel.first_message
    field.fill("Keep old tail")
    # Select “old” with the textarea's ordinary selection API; leave the suffix untouched.
    field.evaluate("f=>{f.focus();f.setSelectionRange(5,8);f.dispatchEvent(new Event('select'));}")
    panel.button("Keyboard").tap()
    keys = panel.page.locator("#keyinput")
    expect(keys).to_be_visible()
    assert keys.evaluate("f=>[f.selectionStart,f.selectionEnd]") == [5, 8]
    panel.button("x").tap()
    expect(keys).to_have_value("Keep x tail")
    panel.button("Done").tap()
    expect(field).to_have_value("Keep x tail")
    panel.button("Dictate").tap()
    panel.page.wait_for_timeout(80)
    voice = panel.host.voice[-1]
    panel.voice_event(voice, "recording")
    panel.button("Stop & review").tap()
    panel.voice_event(voice, "final", "and y")
    expect(field).to_have_value("Keep x and y tail")
    panel.host.no_writes()


def retry(panel):
    p = panel.page
    panel.host.outcomes = ["unknown", "created"]
    panel.open()
    panel.pick("Model", "Expert")
    panel.trait("Annotate", "On")
    panel.first_message.fill("Inspect deterministic replay")
    start = panel.button("Start thread")
    expect(start).to_be_enabled()
    # Keep both activations on the same DOM element even when the first replaces it.
    start.evaluate("el=>{ el.click(); el.click(); }")
    expect(panel.button("Retry same launch")).to_be_visible()
    assert len(panel.host.launches) == 1
    initial = deepcopy(panel.host.launches[0])
    assert initial["options"] == [{"id": "annotate", "value": True}]
    panel.host.catalog_changed = True
    p.reload()
    panel.open("Check launch")
    expect(panel.button("Retry same launch")).to_be_visible()
    panel.button("Retry same launch").tap()
    expect(p.locator("#history")).to_contain_text("Inspect deterministic replay")
    assert panel.host.launches == [initial, initial]
    assert len(panel.host.created) == 1


def storage_unavailable(panel):
    p = panel.page
    panel.open()
    # Deny only this fixture's writes to the creation-draft key.
    p.evaluate("""() => {
        for (const method of ['setItem', 'removeItem']) {
            const original = Storage.prototype[method];
            Storage.prototype[method] = function(key, ...rest) {
                if (key === 't3-edge.new-thread.v1') throw new DOMException('Fixture: writes denied','QuotaExceededError');
                return original.call(this,key,...rest);
            };
        }
    }""")
    message = "Keep this unsaved first message"
    panel.first_message.fill(message)
    panel.button("Keep draft").tap()
    expect(panel.button("Resume draft")).to_be_visible()
    expect(p.get_by_text("Draft kept for this session. Storage is unavailable.")).to_be_visible()
    panel.open("Resume draft")
    expect(panel.first_message).to_have_value(message)
    panel.button("Draft actions").tap()
    panel.button("Discard draft").tap()
    panel.button("Discard").tap()
    expect(panel.first_message).to_have_value(message)
    panel.button("Start thread").tap()
    expect(
        p.get_by_text("Draft storage is unavailable. Restore storage before starting this thread.")
    ).to_be_visible()
    expect(panel.first_message).to_be_editable()
    panel.host.no_writes()


def overlapping_host_catalogs(panel):
    p = panel.page
    panel.open()
    p.evaluate("""() => {
        window.catalogReplies = [];
        window.holdFixtureReply = (m) => {
            if (m.method === 'creationOptions' && m.args.environmentId === 'remote') {
                return new Promise(resolve => catalogReplies.push(resolve));
            }
        };
    }""")
    panel.button(re.compile("^Environment:")).tap()
    dlg = p.get_by_role("dialog")
    dlg.get_by_text("Build Mac", exact=True).tap()
    p.wait_for_function("catalogReplies.length === 1")
    expect(dlg.get_by_text("Loading projects…")).to_be_visible()
    # Inventory changes between the first request and reply force a newer read for the same host.
    panel.host.envs[2]["online"] = True
    panel.event({"type": "changed"})
    p.wait_for_function("catalogReplies.length === 2")
    # Release the old response first. It must not announce failure or replace the waiting picker.
    p.evaluate("catalogReplies[0]()")
    p.wait_for_timeout(80)
    expect(dlg.get_by_text("Projects unavailable.")).to_have_count(0)
    p.evaluate("catalogReplies[1]()")
    expect(dlg.get_by_text("Empty lab", exact=True)).to_be_visible()
    p.evaluate("delete window.holdFixtureReply")
    dlg.get_by_text("Empty lab", exact=True).tap()
    expect(panel.button(re.compile("^Project:"))).to_contain_text("Empty lab")
    panel.host.no_writes()


def options_and_rejection(panel):
    panel.host.outcomes = ["rejected", "created"]
    p = panel.page
    panel.open()
    panel.destination("Build Mac", "Empty lab")
    panel.pick("Model", "Expert")
    panel.pick("Permissions", "Auto")
    panel.trait("Effort", "High")
    panel.button(re.compile("^Workspace:")).tap()
    p.get_by_role("dialog").get_by_text("New worktree", exact=True).tap()
    p.get_by_role("dialog").get_by_text("release", exact=True).tap()
    panel.button("Start from origin").tap()
    panel.first_message.fill("Test the release checkout")
    panel.host.envs[1]["online"] = False
    panel.event({"type": "changed"})
    expect(panel.button("Start thread")).to_be_disabled()
    panel.host.envs[1]["online"] = True
    panel.event({"type": "changed"})
    expect(panel.button("Start thread")).to_be_enabled()
    panel.host.no_writes()
    panel.button("Start thread").tap()
    expect(p.get_by_text(re.compile("Project settings changed"))).to_be_visible()
    expect(panel.first_message).to_be_editable()
    assert panel.first_message.input_value() == "Test the release checkout"
    launch = panel.host.launches[0]
    assert launch["model"] == "expert" and launch["runtimeMode"] == "auto"
    assert launch["workspace"] == "worktree" and launch["baseRef"] == "release"
    assert launch["startFromOrigin"] and launch["options"] == [{"id": "effort", "value": "high"}]
    assert launch["projectId"] == "empty" and launch["instanceId"] == "remote-agent"
    panel.first_message.fill("Check the new branch")
    panel.button("Start thread").tap()
    expect(p.locator(".thread-row.selected")).to_contain_text("Check the new branch")
    assert len(panel.host.launches) == 2


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--captures", type=Path, help="Save synthetic screenshots under this directory")
    args = ap.parse_args()
    with sync_playwright() as pw:
        browser = pw.webkit.launch()
        try:
            for width, height in [(2560, 720), (1280, 360)]:
                for case in [
                    edit_and_resume,
                    discard_and_change_host,
                    options_and_rejection,
                    retry,
                    restore_stale_traits,
                    keyboard_selection_and_dictation,
                    unavailable_refs,
                    storage_unavailable,
                    overlapping_host_catalogs,
                ]:
                    captures = args.captures / f"{width}x{height}" if args.captures else None
                    panel = Panel(browser, (width, height), captures)
                    try:
                        case(panel)
                        print(f"PASS {width}×{height} {case.__name__}", flush=True)
                    finally:
                        panel.close()
        finally:
            browser.close()


if __name__ == "__main__":
    main()
