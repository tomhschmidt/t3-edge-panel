"""Subagent families track T3's live subagent state, in WebKit.

Rows come from the backend's threadRow over T3-shaped shells (rows.mjs): the parent's badge
counts only active subagents, finished ones collapse under it, and the counts fall as they end.
Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import json, os, subprocess
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
ui = here.parents[1] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
def rows(phase):
    return json.loads(subprocess.check_output(["node", str(here / "rows.mjs"), phase]))
bridge = r'''
window.rows = %s;
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  const result=m.method==="snapshot"?{environments:[{id:"mac",name:"MacBook",online:true}],threads:rows}:
    m.method==="thread"?{messages:[{id:"m-"+m.args.threadId,role:"assistant",text:"Notes for "+m.args.threadId}],approvals:[],activeRunId:null}:{ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
''' % json.dumps(rows("background"))

with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    for width, height in [(1280, 360), (2560, 720)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===18")
        pg.get_by_role("button", name="All threads", exact=True).click()
        def row(title):
            return pg.locator(".thread-row").filter(has=pg.get_by_text(title, exact=True))
        def toggle(name):
            return pg.get_by_role("button", name=name, exact=True)
        def chip(title):
            return row(title).locator(".row-metadata .state").inner_text().strip()
        def update(phase):
            pg.evaluate("r=>{window.rows=r;dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))}", rows(phase))
        def shot(name):
            if shots:
                pg.screenshot(path=f"{shots}/subagents-{name}-{width}.png")

        # Three subagents run in the background: the badge counts them, not the ten finished ones.
        family = toggle("Show 3 subagents for Review client feature gaps (3 working)")
        assert family.inner_text().strip() == "3"
        assert "agents-live" in family.get_attribute("class")
        # A family with only finished subagents shows the glyph without a count. Its parent is
        # settled, so it sits on the collapsed Settled shelf (settle/snooze, T3 Sidebar.tsx:542-547).
        pg.locator('[data-shelf="settled"]').click()
        done_family = toggle("Show subagents for Portable workout logging (1 finished)")
        assert done_family.inner_text().strip() == "" and "finished-only" in done_family.get_attribute("class")
        # A finished subagent whose parent is gone is not listed on its own; subagents stay nested.
        assert row("Summarize archived notes").count() == 0
        assert row("Fix subagent counts").count() == 0 and row("Read help articles").count() == 0
        shot("collapsed")

        # Expanded: running subagents with the live bar, finished ones behind a collapsed group.
        family.click()
        # A running subagent reads as T3 names its live state (working-status.mjs); no run, no timer.
        for title in ["Fix subagent counts", "Live command output", "Settle and snooze threads"]:
            assert chip(title) == "Working", (title, chip(title))
            assert "live-agent" in row(title).get_attribute("class")
        previous = toggle("Show 10 finished subagents for Review client feature gaps")
        assert previous.get_attribute("aria-expanded") == "false"
        assert "10 finished" in previous.inner_text()
        assert row("Implement feature 1").count() == 0
        box = previous.bounding_box()
        assert box["height"] >= 30, box
        previous.scroll_into_view_if_needed()
        shot("expanded")
        previous.click()
        assert row("Implement feature 1").count() == 1 and chip("Implement feature 1") == "Finished"
        assert pg.locator(".thread-row.live-agent").count() == 3
        shot("previous")

        # A finished subagent still opens read-only and leads back to its parent.
        row("Implement feature 3").click()
        pg.wait_for_function("document.querySelector('.title-card h1')?.textContent==='Implement feature 3'")
        assert toggle("Open parent thread").count() == 1 and toggle("Type reply").count() == 0
        assert "Finished" in pg.locator(".title-status").inner_text()

        # The first subagent ends: the count falls and it moves under the finished group.
        update("one-finished")
        pg.wait_for_function("document.querySelector('.agent-toggle')?.getAttribute('aria-label').includes('2 subagents')")
        family = toggle("Hide 2 subagents for Review client feature gaps (2 working)")
        assert family.inner_text().strip() == "2"
        assert chip("Fix subagent counts") == "Finished"
        assert "live-agent" not in row("Fix subagent counts").get_attribute("class")
        assert toggle("Hide 11 finished subagents for Review client feature gaps").count() == 1
        shot("one-finished")

        # Every subagent ended: no count, no orbit, the parent is idle.
        update("all-finished")
        pg.wait_for_function("document.querySelector('.agent-toggle.finished-only')?.getAttribute('aria-label').includes('(13 finished)')")
        family = toggle("Hide subagents for Review client feature gaps (13 finished)")
        assert family.inner_text().strip() == "" and "agents-live" not in family.get_attribute("class")
        assert pg.locator(".thread-row.live-agent").count() == 0
        assert chip("Review client feature gaps") == "Idle"
        # The selected finished subagent stays open.
        assert pg.locator(".title-card h1").inner_text() == "Implement feature 3"
        shot("all-finished")

        # The Working tab lists running work only.
        update("background")
        pg.wait_for_function("document.querySelector('.agent-toggle:not(.finished-only)')")
        pg.get_by_role("button", name="Working", exact=False).first.click()
        assert row("Fix subagent counts").count() == 1 and row("Implement feature 1").count() == 0
        assert errors == [], errors
        context.close()
    browser.close()
print("subagents ok")
