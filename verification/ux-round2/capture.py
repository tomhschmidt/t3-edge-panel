"""Render reproducible EDGE review screens using only the synthetic local bridge."""
import json
from pathlib import Path
import subprocess
import sys
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
repo, out = map(lambda arg: Path(arg).resolve(), sys.argv[1:3])
out.mkdir(parents=True, exist_ok=True)
tools = [
    dict(id="bench", type="command_execution", title="Benchmark cold navigation", input="npm run bench:navigation", output="p95 281 ms exceeds 200 ms\nroute-resolver cold    281 ms\nroute-resolver warm     72 ms\ntarget                 200 ms", exitCode=1, status="failed", startedAt="2026-11-28T17:04:00Z"),
    dict(id="test", type="command_execution", title="Run route resolver tests", output="12 tests passed", status="completed", startedAt="2026-11-28T17:05:00Z"),
]
partial = dict(tools[0], outputOmitted=True)
raw_output = partial.pop('output')
adapter = 'import {detail} from "./backend/model.mjs"; const items='+json.dumps(tools+[partial])+'; console.log(JSON.stringify(items.map(item=>detail({projection:{turnItems:[item]}}).messages[0])))'
payload = subprocess.check_output(["node","--input-type=module","-e",adapter],cwd=repo,text=True)
with sync_playwright() as pw:
    browser = pw.webkit.launch()
    page = browser.new_page(viewport={"width":2560,"height":720}, timezone_id="America/New_York")
    page.add_init_script(script="window.fixtureTools="+payload+";window.omittedTool=window.fixtureTools.pop();window.fullOutput="+json.dumps(raw_output)+";\n"+(here/"fixture.js").read_text())
    page.goto((repo/"ui/index.html").as_uri())
    def shot(name):
        page.wait_for_timeout(200)
        page.screenshot(path=out/(name+".png"))
    def row(title):
        page.locator(".thread-row").filter(has_text=title).click()
    page.locator("#history details").first.wait_for(state="attached")
    shot("01-working")
    row("Verify release candidate")
    page.get_by_text("Run release checks",exact=True).first.wait_for()
    shot("02-approvals")
    page.get_by_role("button",name="All threads",exact=True).click()
    row("Measure cold startup")
    page.reload()
    page.locator("h1").wait_for()
    shot("03-reopen")
    if page.locator(".scope-bar").count():
        assert page.locator("h1").inner_text()=="Measure cold startup"
        assert "480 ms" in page.locator("#history").inner_text()
        assert page.locator(".filters .primary").inner_text()=="All threads"
        page.get_by_role("button",name="Needs input 2").click()
        page.wait_for_timeout(150)
        assert page.locator(".thread-row").count()==2
        shot("04-queue")
        page.get_by_role("button",name="All threads",exact=True).click()
        page.get_by_role("button",name="Choose project:",exact=False).click()
        shot("05-projects")
        page.locator(".project-option").filter(has_text="Relay").filter(has_text="Build Mac").click()
        page.wait_for_timeout(120)
        assert page.locator(".thread-row").count()==2
        shot("06-scoped")
        row("Verify release candidate")
        page.locator(".approval-entry").filter(has_text="Read the build manifest").click()
        shot("07-review")
        page.get_by_role("button",name="Back",exact=True).click()
        page.get_by_role("button",name="Clear project filter").click()
        row("Trace navigation latency")
        page.locator("#history summary").first.click()
        shot("08-tool")
        row("Verify release candidate")
        page.locator(".approval-entry").filter(has_text="Read the build manifest").click()
        page.locator(".approval-dialog .approval-deny").click()
        page.wait_for_timeout(250)
        assert page.locator(".approval-entry").count()==1
        shot("09-decided")
        page.evaluate("window.fixtureEnvironment[1].online=false; refresh()")
        page.get_by_role("button",name="Needs input",exact=False).first.click()
        shot("10-offline-count")
        page.locator(".approval-entry").filter(has_text="Publish interface reference").click()
        shot("17-cross-host-review")
        page.get_by_role("button",name="Back",exact=True).click()
        page.get_by_role("button",name="All threads",exact=True).click()
        row("Verify release candidate")
        page.locator(".approval-entry").filter(has_text="Run release checks").click()
        assert page.locator(".approval-dialog .approval-allow").is_disabled()
        shot("18-offline-request")
        page.get_by_role("button",name="Back",exact=True).click()
        page.evaluate("window.fixtureEnvironment[1].online=true; refresh()")
        page.get_by_role("button",name="All threads",exact=True).click()
        row("Measure cold startup")
        page.wait_for_timeout(200)
        page.add_init_script(script="window.offlineRestore=sessionStorage.offlineRestore==='yes';window.removeFixtureThread=sessionStorage.removeFixtureThread==='yes'")
        page.evaluate("sessionStorage.offlineRestore='yes'")
        page.reload()
        page.get_by_text("is unavailable while",exact=False).first.wait_for()
        shot("11-offline-restore")
        page.evaluate("sessionStorage.offlineRestore='no';sessionStorage.removeFixtureThread='yes'")
        page.reload()
        page.wait_for_timeout(250)
        assert page.get_by_text("Measure cold startup was removed",exact=False).is_visible()
        assert page.get_by_role("button",name="Dictate reply").count()==0
        shot("12-stale-thread")
        row("Verify release candidate")
        page.locator(".approval-entry").filter(has_text="Read the build manifest").click()
        page.evaluate("window.fixtureRequests.pop();refreshDetail(current())")
        page.locator("#approval-inspector").wait_for(state="detached")
        shot("13-stale-request")
        page.evaluate("window.fixtureRows.forEach(r=>r.state='idle');refresh()")
        page.locator(".attention").click()
        shot("14-empty")
        page.evaluate("sessionStorage.removeFixtureThread='no'")
        page.reload()
        page.get_by_role("button",name="Choose project:",exact=False).click()
        page.locator(".project-option").filter(has_text="Relay").filter(has_text="Build Mac").click()
        page.wait_for_timeout(150)
        page.reload()
        page.locator(".approval-entry").first.wait_for()
        assert page.locator(".attention").get_attribute("aria-pressed")=="true"
        assert page.locator(".thread-row").count()==1
        shot("15-restored-scope")
        page.evaluate("sessionStorage.readOmitted='yes';localStorage.removeItem('t3-edge.navigation.v1')")
        page.reload()
        page.locator("#history summary").first.wait_for()
        assert not page.evaluate("fixtureEvents.some(m=>m.method==='toolDetail')")
        page.locator("#history summary").first.click()
        page.wait_for_function("document.querySelector('details[open] .tool-raw')?.textContent.includes('route-resolver warm')")
        assert page.evaluate("fixtureEvents.filter(m=>m.method==='toolDetail').length")==1
        shot("16-on-demand-output")
    else:
        page.get_by_role("button",name="Filter threads").click()
        shot("04-existing-filters")
    browser.close()
