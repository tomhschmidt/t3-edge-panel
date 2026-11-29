"""Verify the creation council's touch workflows and optionally save a synthetic evidence packet.

python3 verification/new-thread/council.py [--captures /path/to/packet]
"""

import argparse
import hashlib
import re
import subprocess
from pathlib import Path

from check import ROOT, Panel
from playwright.sync_api import expect, sync_playwright

PROMPT = "Check the release branch and summarize the failing build."
TRANSCRIPT = "Include the failing test."
EDITED = "Include the failing test name."


def box(locator):
    result = locator.bounding_box()
    assert result, "Control has no rendered box"
    return {k: round(result[k], 1) for k in ("x", "y", "width", "height")}


def shot(page, captures, name):
    if captures:
        page.screenshot(path=captures / (name + ".png"))


def capture_size(panel, captures):
    p = panel.page
    host = panel.host
    stale_cancel = p.locator("#notice:visible").filter(has_text="Recording cancelled")
    w, h = p.viewport_size.values()
    viewport = f"{w}x{h}"

    def snap(number, state):
        shot(p, captures, f"{viewport}-{number}-{state}")

    def target(locator):
        dims = box(locator)
        assert min(dims["width"], dims["height"]) >= 44, (locator, dims)
        assert dims["x"] >= 0 and dims["x"] + dims["width"] <= w + 1, dims
        assert dims["y"] >= 0 and dims["y"] + dims["height"] <= h + 1, dims
        return dims["height"]

    def option_row(dialog, value):
        return dialog.get_by_role("button").filter(has_text=value)

    def setting(name):
        return panel.button(re.compile("^" + name + ":"))

    def current(name, value):
        expect(setting(name)).to_contain_text(value)

    def geometry():
        overflow = p.evaluate(
            "[document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]"
        )
        assert all(v <= 1 for v in overflow), overflow

    panel.open()
    expect(setting("Model")).to_contain_text("Standard")
    expect(panel.button("Start thread")).to_be_disabled()
    expect(panel.button("Discard draft")).to_have_count(0)
    target_heights = {}
    for name in ["Environment", "Project", "Model", "Permissions", "Workspace"]:
        target_heights[name] = target(setting(name))
    for name in ["Start thread", "Dictate", "Keyboard", "Back", "Draft actions"]:
        target_heights[name] = target(panel.button(name))
    geometry()
    if w == 1280:
        snap(1, "empty")

    # One tap each: Environment, remote host, zero-thread project.
    panel.destination("Build Mac", "Empty lab")
    current("Environment", "Build Mac")
    current("Project", "Empty lab")
    panel.first_message.fill(PROMPT)
    expect(panel.button("Start thread")).to_be_enabled()
    pad = panel.first_message.evaluate("e=>parseFloat(getComputedStyle(e).paddingLeft)")
    assert pad >= 12, pad
    label_size = (
        setting("Environment").locator("small").evaluate("e=>parseFloat(getComputedStyle(e).fontSize)")
    )
    assert label_size >= 12, label_size
    if w == 2560:
        snap(1, "drafted")

    dlg = p.get_by_role("dialog")
    setting("Project").tap()
    expect(dlg).to_contain_text("Build Mac")
    expect(option_row(dlg, "Empty lab")).to_have_attribute("aria-pressed", "true")
    expect(option_row(dlg, "Empty lab").locator("svg")).to_be_visible()
    target_heights["project option"] = target(option_row(dlg, "Empty lab"))
    target_heights["picker Close"] = target(dlg.get_by_role("button", name="Close", exact=True))
    if w == 1280:
        snap(2, "project")
    dlg.get_by_text("Empty lab", exact=True).tap()
    setting("Model").tap()
    expect(dlg).to_contain_text("Fixture")
    expect(option_row(dlg, "Standard")).to_have_attribute("aria-pressed", "true")
    if w == 2560:
        snap(2, "model")
    dlg.get_by_text("Expert", exact=True).tap()
    panel.button("Model options").tap()
    expect(dlg.get_by_text("Effort", exact=True)).to_be_visible()
    target_heights["trait value"] = target(option_row(dlg, "High"))
    dlg.get_by_text("High", exact=True).tap()
    expect(panel.button("Model options")).to_contain_text("High")
    panel.button("Model options").tap()
    high = option_row(dlg, "High")
    expect(high).to_have_attribute("aria-pressed", "true")
    expect(high.locator("svg")).to_be_visible()
    if w == 1280:
        snap(9, "selected-expert-high")
    dlg.get_by_role("button", name="Close").tap()
    host.no_writes()

    panel.button("Draft actions").tap()
    expect(panel.button("Full workspace")).to_be_visible()
    panel.button("Discard draft").tap()
    expect(panel.button("Discard")).to_be_visible()
    if w == 1280:
        snap(4, "discard-confirmation")
    panel.button("Keep editing").tap()
    expect(panel.first_message).to_have_value(PROMPT)
    panel.button("Keep draft").tap()
    expect(panel.button("Resume draft")).to_be_visible()
    if w == 1280:
        snap(5, "saved-rail")
    p.reload()
    panel.open("Resume draft")
    expect(panel.first_message).to_have_value(PROMPT)
    current("Environment", "Build Mac")
    current("Project", "Empty lab")
    current("Model", "Expert")
    current("Workspace", "Current checkout")
    expect(panel.button("Model options")).to_contain_text("High")
    if w == 2560:
        snap(4, "reopened")

    # Both microphone actions are native bridge calls. Delayed synthetic events stand in for audio capture.
    # Check replacement and cancellation on a range before testing the baseline append case.
    field = panel.first_message
    start = PROMPT.index("release")
    field.evaluate(
        "(f,r)=>{ f.focus(); f.setSelectionRange(r[0],r[1]); f.dispatchEvent(new Event('select')); }",
        [start, start + len("release")],
    )
    panel.button("Dictate").tap()
    expect(p.get_by_text("Replace selection", exact=True)).to_be_visible()
    req = host.voice[-1]
    panel.voice_event(req, "recording")
    if w == 1280:
        snap(10, "recording-replace-selection")
    panel.button("Cancel recording").tap()
    panel.voice_event(req, "final", "ignored after cancellation")
    expect(field).to_have_value(PROMPT)
    current("Project", "Empty lab")
    field.evaluate(
        "f=>{ f.focus(); f.setSelectionRange(f.value.length,f.value.length); f.dispatchEvent(new Event('select')); }"
    )
    panel.button("Dictate").tap()
    expect(panel.button("Cancel recording")).to_be_visible()
    assert stale_cancel.count() == 0, "Cancellation toast survived immediate re-record"
    assert host.voice and host.voice[-1]["op"] == "dictation.start"
    req = host.voice[-1]
    panel.voice_event(req, "recording")
    expect(p.get_by_text(PROMPT, exact=False)).to_be_visible()
    expect(p.get_by_text(re.compile("Build Mac.*Empty lab"))).to_be_visible()
    target_heights["Stop & review"] = target(panel.button("Stop & review"))
    expect(p.get_by_text("Append to draft", exact=True)).to_be_visible()
    snap(3 if w == 2560 else 7, "recording")
    panel.button("Stop & review").tap()
    assert host.voice[-1]["op"] == "dictation.stop"
    panel.voice_event(req, "final", TRANSCRIPT)
    expect(panel.first_message).to_have_value(PROMPT + " " + TRANSCRIPT)
    panel.first_message.fill(PROMPT + " " + EDITED)
    snap(5 if w == 2560 else 8, "edited-transcript")
    host.no_writes()

    # Cancel once more immediately before launch, while prior transient feedback would still be visible.
    panel.button("Dictate").tap()
    expect(panel.button("Cancel recording")).to_be_visible()
    req = host.voice[-1]
    panel.voice_event(req, "recording")
    panel.button("Cancel recording").tap()
    expect(panel.first_message).to_have_value(PROMPT + " " + EDITED)
    host.no_writes()
    host.outcomes = ["unknown", "unknown", "created"]
    panel.button("Start thread").tap()
    retry = panel.button("Retry same launch")
    expect(retry).to_be_visible()
    expect(p.get_by_role("heading", name="Launch unconfirmed")).to_be_visible()
    expect(retry).to_be_enabled()
    assert len(host.launches) == len(host.created) == 1
    assert stale_cancel.count() == 0
    if w == 1280:
        snap(3, "unconfirmed")
    # Locked review must not turn back into an editor on touch.
    if panel.first_message.count():
        expect(panel.first_message).not_to_be_editable()
        panel.first_message.tap(force=True)
        assert not panel.first_message.evaluate(
            "el=>el===document.activeElement && !el.readOnly && !el.disabled"
        )
    else:
        p.get_by_text(PROMPT + " " + EDITED, exact=True).first.tap()
    expect(p.locator("#keyinput")).to_have_count(0)
    panel.button("Back to threads").tap()
    expect(panel.button("Check launch")).to_be_visible()
    p.evaluate("""() => {
        window.holdFixtureReply = m => m.method === 'creationOptions'
            ? new Promise(resolve => {window.releaseCatalog = resolve}) : undefined;
    }""")
    panel.open("Check launch")
    p.wait_for_function("typeof releaseCatalog === 'function'")
    expect(retry).to_be_enabled()
    expect(panel.button("Full workspace")).to_be_enabled()
    p.get_by_text("Launch details", exact=True).tap()
    diagnostic = p.get_by_text("Connection interrupted.", exact=True)
    expect(diagnostic).to_be_visible()
    p.evaluate("() => {delete window.holdFixtureReply; releaseCatalog()}")
    expect(setting("Model")).to_contain_text("Expert")
    expect(diagnostic).to_be_visible()
    if w == 1280:
        snap(11, "receipt-details")
    panel.button("Full workspace").tap()
    assert any(m["op"] == "workspace.open" and m["environmentId"] == "remote" for m in host.calls)
    assert len(host.launches) == 1
    retry.tap()
    expect(retry).to_be_enabled()
    retry.tap()
    expect(p.locator("#history")).to_contain_text(PROMPT + " " + EDITED)
    expect(p.locator(".thread-row.selected")).to_contain_text("Check the release branch")
    assert len(host.launches) == 3 and len(host.created) == 1
    assert all(a == host.launches[0] for a in host.launches)
    assert host.launches[0]["environmentId"] == "remote" and host.launches[0]["projectId"] == "empty"
    launch = host.launches[0]
    assert (launch["instanceId"], launch["model"], launch["options"]) == (
        "remote-agent",
        "expert",
        [{"id": "effort", "value": "high"}],
    )
    (created,) = host.created.values()
    assert created["options"] == launch["options"] and created["row"]["modelLabel"] == "Expert"
    expect(p.locator(".thread-row.selected .row-model")).to_contain_text("Expert")
    expect(p.locator(".title-model")).to_have_text("Fixture · Expert")
    assert stale_cancel.count() == 0
    if w == 1280:
        snap(6, "one-thread-after-retries")
    geometry()
    if w == 2560:
        assert min(target_heights.values()) >= 72, target_heights
    return (
        f"{viewport}. Touch-target heights (CSS px): "
        + ", ".join(f"{k} {v:g}" for k, v in target_heights.items())
        + f". Setup label {label_size:g}px; editor left padding {pad:g}px. Two explicit retries reused the same payload and ID: "
        f"{len(host.launches)} dispatches, {len(host.created)} distinct new thread."
    )


def provenance():
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    assets = sorted(path for path in (ROOT / "ui").rglob("*") if path.is_file())
    digest = hashlib.sha256()
    for path in assets:
        digest.update(str(path.relative_to(ROOT)).encode() + b"\0" + path.read_bytes() + b"\0")
    return sha, digest.hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--captures", type=Path)
    args = ap.parse_args()
    if args.captures:
        args.captures.mkdir(parents=True, exist_ok=True)
    notes = []
    with sync_playwright() as pw:
        browser = pw.webkit.launch()
        try:
            for size in [(1280, 360), (2560, 720)]:
                panel = Panel(browser, size)
                try:
                    notes.append(capture_size(panel, args.captures))
                    print(notes[-1], flush=True)
                finally:
                    panel.close()
        finally:
            browser.close()
    if args.captures:
        sha, digest = provenance()
        brief = (
            f"""EDGE new-thread candidate. Git HEAD at capture {sha}; SHA-256 over the loaded ui tree {digest}.

The same synthetic hosts, projects, models, initial prompt, and dictated sentence as the baseline were exercised with touch in real WebKit. The native bridge was simulated; audio transcription and a live T3 host were not used in these browser runs. Separately, an operator-run isolated T3 0.1.13 integration used Codex/gpt-6-astra, verified the returned provider/model IDs matched the selection, and observed one user send and one provider reply.

The first three PNGs at each size match the baseline states. Additional frames show discard confirmation, the persisted rail affordance, a restored draft, an edited transcript, and the single resulting thread after two deliberate retries.

From the open draft, switching host and project took three taps (Environment, Build Mac, Empty lab). Changing an Expert trait took two (Model options, High). The saved draft retained the exact prompt, host, project, model, trait and checkout after a full reload. Dismissing the discard confirmation also kept the exact draft.

With a selected word, recording showed “Replace selection”; cancelling kept the full original draft and ignored a delayed transcript. With the caret at the end, Stop & review appended “Include the failing test.” to the existing sentence exactly once. The review editor accepted a correction to “Include the failing test name.”. No host launch occurred before deliberate Start. Project and model pickers marked the active row with a visible check and aria-pressed=true; the current High trait likewise rendered a check. A missing acknowledgement locked editing; touching the locked text did not open a keyboard. Back to threads and Check launch reopened that exact receipt without dispatching a request. Retrying twice after two simulated lost acknowledgements selected one new thread containing the edited prompt. Every launch request used provider remote-agent, model expert, and option effort=high. The fixture stored the submitted option exactly, and both the selected rail row and thread header displayed Expert. A second cancellation immediately before Start preserved the edit. The second recording, receipt, and selected conversation had no stale cancellation feedback. After reopening the receipt, Launch details revealed the exact host response “Connection interrupted.”; Full workspace still targeted Build Mac.

"""
            + "\n".join(notes)
            + "\n"
        )
        (args.captures / "brief.txt").write_text(brief)


if __name__ == "__main__":
    main()
