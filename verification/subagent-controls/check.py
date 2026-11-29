"""Subagent approvals on the parent and Stop for one subagent, in WebKit.

Rows come from the backend's threadRow over T3-shaped shells (rows.mjs): a T3 delegate_task child
asks for approval while a provider-native subagent runs in its parent's background work.
Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import json, os, subprocess
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
ui = here.parents[1] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
rows = {phase: json.loads(subprocess.check_output(["node", str(here / "rows.mjs"), phase]))
        for phase in ["asking", "answered", "stopped"]}
bridge = r'''
window.allRows = %s;
window.phase = "asking";
window.calls = [];
window.stopError = null;
const options = [{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}];
const request = {id:"req-1",title:"Allow command",detail:"npm run test:regression",options,kind:"command",revision:"rev-1"};
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  const id=m.args?.threadId;
  let result=null, error=null, delay=0;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:allRows[phase]};
  if(m.method==="thread"){
    const asking=phase==="asking";
    result={messages:[{id:"m-"+id,role:"assistant",text:"Working on "+id}],activeRunId:id==="delegate"?"run-delegate":null,
      approvals:asking&&id==="lead"?[{...request,threadId:"delegate",from:"Run regression suite"}]:asking&&id==="delegate"?[request]:[]};
    if(id==="scout"&&phase!=="stopped")result.subagentStop={subagentId:"node-scout",kind:"agent",label:"Code scout"};
  }
  if(m.method==="approval"){calls.push({method:m.method,args:m.args});result={ok:true};phase="answered";}
  if(m.method==="stopSubagent"){
    calls.push({method:m.method,args:m.args});delay=300;
    if(stopError)error=stopError;else{result={status:"stopped"};phase="stopped";}
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result),error}})),delay);
}}}};
''' % json.dumps(rows)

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
        pg.wait_for_function("state.threads.length===5")
        pg.get_by_role("button", name="All threads", exact=True).click()

        def row(title):
            return pg.locator(".thread-row").filter(has=pg.get_by_text(title, exact=True))
        def chip(title):
            return row(title).locator(".row-metadata .state").inner_text().strip()
        def select(thread_id):
            pg.evaluate("id=>selectThread(state.threads.find(t=>t.id===id))", thread_id)
            pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id", arg=thread_id)
        def calls(method):
            return pg.evaluate("m=>calls.filter(c=>c.method===m).map(c=>c.args)", method)
        def set_phase(phase):
            pg.evaluate("p=>{phase=p;dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))}", phase)
        def notice():
            return pg.locator("#notice").inner_text()
        def tall(locator, name):
            box = locator.bounding_box()
            assert box and box["height"] >= 44 and box["width"] >= 44, (name, box)
        def no_overflow():
            spill = pg.evaluate("""[...document.querySelectorAll('.actions button, .title-line > *')]
              .filter(b=>b.getBoundingClientRect().right>innerWidth+1||b.getBoundingClientRect().bottom>innerHeight+1)
              .map(b=>b.textContent)""")
            assert spill == [], spill
        def shot(name):
            if shots:
                pg.screenshot(path=f"{shots}/subagent-controls-{name}-{width}.png")

        # The parent needs input while its subagent waits on an approval, like its own approvals.
        assert chip("Ship release notes") == "Needs input"
        assert chip("Publish interface notes") == "Idle"
        family = pg.get_by_role("button", name="Show 2 subagents for Ship release notes (1 working)", exact=True)
        family.click()
        # A running subagent row reads "Working", as T3 names its live state (working-status.mjs).
        assert chip("Run regression suite") == "Needs input" and chip("Code scout") == "Working"
        shot("list")

        # The parent's approval queue holds the subagent's request, labelled with its name.
        row("Ship release notes").click()
        pg.wait_for_function("current()?.id==='lead'&&document.querySelector('.approval-entry')")
        entry = pg.locator(".approval-entry")
        assert entry.count() == 1
        assert entry.locator(".approval-from").inner_text() == "Approval from Run regression suite"
        assert "Allow command" in entry.inner_text() and "npm run test:regression" in entry.inner_text()
        assert pg.locator(".approval-rail-head").text_content() == "Pending approvals1"
        assert pg.locator("#subagent-stop").count() == 0, "the parent's own Stop is stop-run's"
        tall(entry, "approval entry")
        no_overflow()
        shot("parent-approval")
        entry.click()
        dialog = pg.locator("#approval-inspector")
        dialog.wait_for()
        assert dialog.locator(".approval-from").inner_text() == "Approval from Run regression suite"
        shot("parent-inspector")
        dialog.get_by_role("button", name="Allow once · Allow command").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Allowed once')")
        assert calls("approval") == [{"environmentId": "mac", "threadId": "delegate", "parentThreadId": "lead",
                                      "requestId": "req-1", "decision": "accept", "expectedRevision": "rev-1"}], calls("approval")
        pg.wait_for_function("!document.querySelector('.approval-entry')")
        pg.wait_for_function("state.threads.find(t=>t.id==='lead').state==='waiting'")
        # The row adds how long it has waited (working-status.js), e.g. "Waiting 3m".
        assert chip("Ship release notes").split()[0] == "Waiting", chip("Ship release notes")

        # The subagent's own read-only view answers the same request, and nothing else.
        set_phase("asking")
        pg.wait_for_function("state.threads.find(t=>t.id==='lead').state==='needs_input'")
        select("delegate")
        entry.wait_for()
        assert entry.locator(".approval-from").count() == 0
        for name in ["Dictate reply", "Type reply", "Stop agent"]:
            assert pg.get_by_role("button", name=name, exact=True).count() == 0, name
        assert pg.locator(".queued-rail, #subagent-stop").count() == 0
        no_overflow()
        shot("own-approval")
        entry.click()
        dialog.wait_for()
        dialog.get_by_role("button", name="Allow once · Allow command").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Allowed once')")
        assert calls("approval")[-1] == {"environmentId": "mac", "threadId": "delegate", "parentThreadId": "lead",
                                         "requestId": "req-1", "decision": "accept", "expectedRevision": "rev-1"}
        pg.wait_for_function("!document.querySelector('.approval-entry')")
        assert pg.get_by_role("button", name="Open parent thread", exact=True).count() == 1

        # Stop shows on a running subagent only: not on a finished one or a parent.
        for thread_id in ["done", "lead"]:
            select(thread_id)
            assert pg.locator("#subagent-stop").count() == 0, thread_id
        select("scout")
        stop = pg.locator("#subagent-stop")
        stop.wait_for()
        assert stop.inner_text() == "Stop agent" and stop.get_attribute("aria-label") == "Stop agent Code scout"
        assert stop.locator("path").get_attribute("d") == pg.evaluate("paths.stop")
        tall(stop, "Stop")
        no_overflow()
        shot("stop")

        # The confirmation matches SubagentStopButton, and a double tap cannot confirm it.
        confirm = pg.locator("#subagent-stop-confirm")
        stop.dblclick()
        confirm.wait_for()
        assert confirm.locator("h2").inner_text() == "Stop agent?"
        assert confirm.locator("p").inner_text() == "Stop Code scout?"
        assert [b.inner_text() for b in confirm.locator("button").all()] == ["Cancel", "Stop"]
        for button in confirm.locator("button").all():
            tall(button, button.inner_text())
        shot("confirm")
        confirm.get_by_role("button", name="Stop", exact=True).click()
        assert confirm.is_visible() and calls("stopSubagent") == []
        pg.wait_for_timeout(450)
        confirm.get_by_role("button", name="Cancel").click()
        confirm.wait_for(state="detached")
        assert calls("stopSubagent") == []

        # A failure says so and leaves Stop available.
        pg.evaluate("stopError='Could not stop agent.'")
        stop.click()
        pg.wait_for_timeout(450)
        confirm.get_by_role("button", name="Stop", exact=True).click()
        pg.wait_for_function("document.querySelector('#notice').textContent==='Could not stop agent.'")
        assert calls("stopSubagent") == [{"environmentId": "mac", "threadId": "scout", "subagentId": "node-scout"}]
        pg.wait_for_function("document.querySelector('#subagent-stop')?.textContent==='Stop agent'")
        assert stop.is_enabled()
        shot("failed")

        # A confirmed Stop names the task that was shown, then disappears with it.
        pg.evaluate("stopError=null")
        stop.click()
        pg.wait_for_timeout(450)
        confirm.get_by_role("button", name="Stop", exact=True).click()
        pg.wait_for_function("document.querySelector('#subagent-stop')?.textContent==='Stopping…'")
        assert stop.is_disabled()
        pg.wait_for_function("document.querySelector('#notice').textContent==='Agent stopped.'")
        stop.wait_for(state="detached")
        assert len(calls("stopSubagent")) == 2
        # The finished-group logic takes over: the count drops and the scout joins the finished group.
        pg.wait_for_function("state.threads.find(t=>t.id==='scout').state==='finished'")
        assert "Finished" in pg.locator(".title-status").inner_text()
        assert pg.get_by_role("button", name="Hide 1 subagents for Ship release notes (1 working)", exact=True).count() == 1
        assert pg.get_by_role("button", name="Hide 2 finished subagents for Ship release notes", exact=True).count() == 1
        shot("stopped")
        assert errors == [], errors
        context.close()
        print(width, height, "passed subagent approvals, attention, Stop visibility, confirmation and outcomes")
    browser.close()
print("subagent controls ok")
