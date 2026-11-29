"""Stop agent: visibility, double-tap guard, confirmation, stale run and outcome, in WebKit."""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
const row=(id,title,extra={})=>({id,environmentId:"mac",title,project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},state:"running",activeRunId:"r1",
  updatedAt:new Date().toISOString(),...extra});
window.rows=[row("run","Trace navigation latency"),
  row("child","Subagent: scan logs",{readOnly:true,parentThreadId:"run"}),
  row("gate","Verify release candidate",{state:"needs_input"}),
  row("idle","Publish interface notes",{state:"idle",activeRunId:null})];
window.runs={run:"r1",child:"r1",gate:"r1",idle:null};
window.outcome={status:"stopped"};
window.calls=[];
const options=[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push(m);
  const id=m.args?.threadId;
  let result=null, delay=0;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread")result={messages:[{id:"u",role:"user",text:"Compare the two builds."}],
    approvals:id==="gate"?[{id:"q",title:"Run release checks",detail:"npm run check",options}]:[],
    activeRunId:runs[id]};
  if(m.method==="interrupt"){
    delay=300;result=outcome;
    if(outcome.status==="stopped"){runs[id]=null;rows.find(r=>r.id===id).activeRunId=null;}
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),delay);
}}}};
'''

def interrupts(pg):
    return pg.evaluate("calls.filter(c=>c.method==='interrupt').map(c=>c.args)")

def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id", arg=thread_id)

with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True, **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===4")
        stop = pg.locator("#stop-run")
        dialog = pg.locator("#stop-confirm")

        # Only a writable thread with a live run offers Stop.
        for thread_id in ["idle", "child"]:
            select(pg, thread_id)
            assert stop.count() == 0, thread_id
        select(pg, "run")
        stop.wait_for()
        assert stop.inner_text() == "Stop agent"
        assert stop.locator("path").get_attribute("d") == pg.evaluate("paths.stop")
        box = stop.bounding_box()
        assert box["height"] >= 40 and box["width"] >= 80, box
        if shots:
            pg.screenshot(path=f"{shots}/stop-{width}.png")

        # A double tap opens the confirmation but cannot confirm it.
        stop.dblclick()
        dialog.wait_for()
        if shots:
            pg.screenshot(path=f"{shots}/stop-confirm-{width}.png")
        assert "Stop this run?" in dialog.inner_text()
        assert "Trace navigation latency" in dialog.inner_text(), dialog.evaluate("n=>JSON.stringify(n.querySelector('p').getBoundingClientRect())")
        dialog.get_by_role("button", name="Stop agent").click()
        assert dialog.is_visible() and interrupts(pg) == []
        if shots:
            pg.screenshot(path=f"{shots}/stop-confirm-{width}.png")
        pg.wait_for_timeout(450)
        dialog.get_by_role("button", name="Keep running").click()
        dialog.wait_for(state="detached")
        assert interrupts(pg) == []

        # A run that changes while the dialog is open is never stopped.
        stop.click()
        pg.evaluate("async()=>{runs.run='r2';rows[0].activeRunId='r2';await refreshDetail(current())}")
        pg.wait_for_timeout(450)
        dialog.get_by_role("button", name="Stop agent").click()
        assert interrupts(pg) == []
        assert "run changed or ended" in pg.locator("#notice").inner_text()
        # Until the shell confirms the newer run, the rows disagree and Stop stays hidden.
        assert stop.count() == 0
        pg.evaluate("refresh()")

        # Rejected and unconfirmed outcomes leave Stop available.
        pg.evaluate("outcome={status:'rejected',error:'A different run is active now. Review the thread before stopping it.'}")
        stop.click()
        pg.wait_for_timeout(450)
        dialog.get_by_role("button", name="Stop agent").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('different run')")
        assert stop.is_enabled() and stop.inner_text() == "Stop agent"

        # Confirmed Stop targets the run that was shown, then disappears with it.
        pg.evaluate("outcome={status:'stopped'}")
        stop.click()
        pg.wait_for_timeout(450)
        dialog.get_by_role("button", name="Stop agent").click()
        pg.wait_for_function("document.querySelector('#stop-run')?.textContent==='Stopping…'")
        assert stop.is_disabled()
        pg.wait_for_function("document.querySelector('#notice').textContent==='Run stopped.'")
        stop.wait_for(state="detached")
        assert interrupts(pg)[-1] == {"environmentId": "mac", "threadId": "run", "expectedRunId": "r2"}, interrupts(pg)
        assert len(interrupts(pg)) == 2
        assert pg.get_by_role("button", name="Type reply").is_visible()

        # With pending approvals, Stop joins the footer and keeps the queue.
        select(pg, "gate")
        stop.wait_for()
        assert pg.locator(".approval-entry").count() == 1
        assert stop.evaluate("b=>b.parentElement.classList.contains('action-pair')")
        if shots:
            pg.screenshot(path=f"{shots}/stop-approval-{width}.png")
        overflow = pg.evaluate("[...document.querySelectorAll('.actions button')].filter(b=>b.scrollWidth>b.clientWidth+1||b.getBoundingClientRect().bottom>innerHeight).map(b=>b.textContent)")
        assert overflow == [], overflow
        stop.click()
        pg.wait_for_timeout(450)
        pg.keyboard.press("Escape")
        dialog.wait_for(state="detached")
        context.close()
        print(width, height, "passed Stop visibility, double-tap guard, stale run, outcomes and approval layout")
    browser.close()
sys.exit(0)
