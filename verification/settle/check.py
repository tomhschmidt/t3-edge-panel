"""Settle and snooze: list shelves, title chip, sheet, outcomes, wake timer and restore, in WebKit.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
const at=m=>new Date(Date.now()+m*60000).toISOString();
const row=(id,title,extra={})=>({id,environmentId:"mac",title,project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},providerLabel:"OpenAI Codex",modelLabel:"GPT-6.2",
  state:"idle",activeRunId:null,latestRunId:"r1",updatedAt:at(-5),settled:false,settledAt:null,
  snoozedUntil:null,snoozeWoken:false,snoozeBlocked:null,...extra});
if(!sessionStorage.getItem("fixture")){
  sessionStorage.setItem("fixture","1");
  localStorage.setItem("fixture.rows",JSON.stringify([
    row("run","Trace navigation latency",{state:"running",activeRunId:"r1"}),
    row("idle","Publish interface notes"),
    row("gate","Verify release candidate",{state:"needs_input",snoozeBlocked:"Answer the pending approval before snoozing."}),
    row("done","Ship onboarding copy",{settled:true,settledAt:at(-20)}),
    row("kid","Subagent: proofread",{readOnly:true,parentThreadId:"done",state:"running",activeRunId:"k1"}),
    row("older","Archive old metrics",{settled:true,settledAt:at(-90)}),
    row("nap","Review flaky tests",{snoozedUntil:at(180)}),
    row("woke","Fix login redirect",{state:"needs_input",snoozedUntil:at(60),snoozeWoken:true}),
    row("past","Tidy changelog",{snoozedUntil:at(-10)}),
    row("soon","Check deploy logs",{snoozedUntil:new Date(Date.now()+2500).toISOString()}),
  ]));
}
window.rows=JSON.parse(localStorage.getItem("fixture.rows"));
window.calls=[];
window.reply=null;
const save=()=>localStorage.setItem("fixture.rows",JSON.stringify(rows));
const options=[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  const id=m.args?.threadId, r=rows.find(r=>r.id===id);
  let result=null, delay=0;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread")result={messages:[{id:"u",role:"user",text:"Compare the two builds."}],
    approvals:id==="gate"?[{id:"q",title:"Run release checks",detail:"npm run check",options}]:[],
    activeRunId:r?.activeRunId??null};
  if(m.method.startsWith("triage.")){
    calls.push({method:m.method,args:m.args});
    delay=150;
    const action=m.method.slice(7);
    result=reply||{status:{settle:"settled",unsettle:"unsettled",snooze:"snoozed",unsnooze:"woken"}[action]};
    if(!reply){
      if(action==="settle")Object.assign(r,{settled:true,settledAt:new Date().toISOString(),snoozedUntil:null});
      if(action==="unsettle")Object.assign(r,{settled:false,settledAt:null});
      if(action==="snooze")r.snoozedUntil=m.args.snoozedUntil;
      if(action==="unsnooze")r.snoozedUntil=null;
      save();
    }
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),delay);
}}}};
'''


def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title", arg=thread_id)


def listed(pg):
    return pg.evaluate("[...document.querySelectorAll('#threads .thread-row')].map(b=>JSON.parse(b.dataset.threadKey)[1])")


def shelves(pg):
    return pg.evaluate("[...document.querySelectorAll('#threads .shelf-toggle')].map(b=>[b.textContent,b.getAttribute('aria-expanded')])")


def triage_calls(pg):
    return pg.evaluate("calls.map(c=>[c.method,c.args])")


def tab(pg, name):
    pg.locator(".filters .tab", has_text=name).click()


def fits(pg, selector):
    """Every button in the node keeps its label, a 40px target and stays on screen."""
    return pg.evaluate("""s=>{
      const bad=[];
      for(const n of document.querySelectorAll(s+' button')){
        const r=n.getBoundingClientRect();
        if(r.height<40)bad.push('short:'+n.textContent+':'+r.height);
        if(r.bottom>innerHeight+0.5||r.right>innerWidth+0.5||r.left<-0.5||r.top<-0.5)bad.push('offscreen:'+n.textContent);
        if(n.scrollWidth>n.clientWidth+1)bad.push('clipped:'+n.textContent);
      }
      return bad;
    }""", selector)


def open_sheet(pg):
    pg.locator("#triage-chip").click()
    pg.locator("#triage-sheet").wait_for()
    pg.wait_for_timeout(450)


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True, **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===10")
        chip = pg.locator("#triage-chip")
        sheet = pg.locator("#triage-sheet")
        notice = pg.locator("#notice")

        # Working and Needs input leave out settled and snoozed threads, and their subagents.
        tab(pg, "Working")
        assert listed(pg) == ["run", "gate", "woke"], listed(pg)
        assert pg.locator(".filters .tab", has_text="Working").inner_text().split()[-1] == "3"
        pg.locator(".scope-bar .attention").click()
        # A snoozed thread that raised its hand is back, as in T3.
        assert sorted(listed(pg)) == ["gate", "woke"], listed(pg)
        assert pg.locator(".scope-bar .attention").inner_text().endswith("2")

        # All threads: the active list, then collapsed Snoozed and Settled shelves.
        tab(pg, "All threads")
        assert listed(pg) == ["run", "idle", "gate", "woke", "past"], listed(pg)
        assert shelves(pg) == [["Snoozed · 2", "false"], ["Settled · 2", "false"]], shelves(pg)
        if shots:
            pg.screenshot(path=f"{shots}/settle-list-{width}.png")
        pg.locator(".shelf-toggle[data-shelf=settled]").click()
        assert listed(pg)[-2:] == ["done", "older"], listed(pg)
        done = pg.locator("#threads .thread-row[data-thread-key='[\"mac\",\"done\"]']")
        assert done.locator(".state.parked").inner_text() == "Settled"
        # The settled parent keeps its subagent under its count.
        assert pg.locator("#threads .thread-item:has(.thread-row[data-thread-key='[\"mac\",\"done\"]']) .agent-toggle").inner_text() == "1"
        assert "settled" in pg.evaluate("JSON.parse(localStorage.getItem('t3-edge.navigation.v1')).shelves")
        pg.locator(".shelf-toggle[data-shelf=snoozed]").click()
        nap = pg.locator("#threads .thread-row[data-thread-key='[\"mac\",\"nap\"]']")
        assert nap.locator(".state.parked").inner_text() == "Snoozed · 3h", nap.inner_text()
        if shots:
            pg.screenshot(path=f"{shots}/settle-shelves-{width}.png")
        # A snooze wakes on time without any shell change.
        assert listed(pg)[5] == "soon"
        pg.wait_for_function("document.querySelector('.shelf-toggle[data-shelf=snoozed]').textContent==='Snoozed · 1'", timeout=6000)
        assert listed(pg)[:7] == ["run", "idle", "gate", "woke", "past", "soon", "nap"], listed(pg)
        pg.locator(".shelf-toggle[data-shelf=snoozed]").click()
        pg.locator(".shelf-toggle[data-shelf=settled]").click()

        # Settle from the title chip. A double tap opens the sheet but cannot choose.
        select(pg, "idle")
        assert chip.inner_text() == "Settle"
        assert chip.bounding_box()["height"] >= 40
        assert pg.evaluate("document.querySelector('.title-card h1').getBoundingClientRect().width") > 200
        chip.dblclick()
        sheet.wait_for()
        sheet.get_by_role("button", name="Settle thread").click()
        assert sheet.is_visible() and triage_calls(pg) == []
        pg.wait_for_timeout(450)
        labels = pg.evaluate("[...document.querySelectorAll('.snooze-preset')].map(b=>b.querySelector('span').textContent)")
        assert labels[:2] == ["In 1 hour", "In 3 hours"] and labels[-1] == "Indefinitely", labels
        # On a Sunday, Monday 09:00 is tomorrow's 09:00 and the duplicate is dropped (resolveSnoozePresets).
        sunday = pg.evaluate("new Date().getDay()") == 0
        assert ({"Tomorrow"} if sunday else {"Tomorrow", "Next week"}) <= set(labels), labels
        assert fits(pg, "#triage-sheet") == [], fits(pg, "#triage-sheet")
        if shots:
            pg.screenshot(path=f"{shots}/settle-sheet-{width}.png")
        sheet.get_by_role("button", name="Settle thread").click()
        sheet.wait_for(state="detached")
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Thread settled')")
        assert triage_calls(pg) == [["triage.settle", {"environmentId": "mac", "threadId": "idle", "expectedLatestRunId": "r1"}]], triage_calls(pg)
        # The settled thread stays open, and the collapsed shelf lists it.
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Settled'")
        assert pg.evaluate("current().id") == "idle"
        assert "idle" not in listed(pg)[:4] and listed(pg)[-1] == "idle", listed(pg)
        assert shelves(pg)[1] == ["Settled · 3", "false"], shelves(pg)
        if shots:
            pg.screenshot(path=f"{shots}/settle-settled-{width}.png")

        # Un-settle brings it back.
        open_sheet(pg)
        assert sheet.get_by_role("button", name="Un-settle thread").is_visible()
        assert pg.locator(".snooze-preset").count() == 0
        sheet.get_by_role("button", name="Un-settle thread").click()
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Settle'")
        assert "idle" in listed(pg)[:5], listed(pg)

        # Snooze for an hour from the tap, then wake.
        open_sheet(pg)
        before = pg.evaluate("Date.now()")
        pg.locator(".snooze-preset[data-preset='after:60']").click()
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Snoozed · 1h'")
        method, args = triage_calls(pg)[-1]
        assert method == "triage.snooze"
        delta = pg.evaluate("u=>Date.parse(u)-Date.now()", args["snoozedUntil"])
        assert 3590_000 < delta <= 3600_000 and set(args) == {"environmentId", "threadId", "snoozedUntil"}, (delta, args)
        assert notice.inner_text().startswith("Snoozed · In 1 hour"), notice.inner_text()
        assert shelves(pg)[0] == ["Snoozed · 2", "false"] and listed(pg)[5] == "idle", (shelves(pg), listed(pg))
        open_sheet(pg)
        if shots:
            pg.screenshot(path=f"{shots}/settle-snoozed-sheet-{width}.png")
        assert fits(pg, "#triage-sheet") == []
        sheet.get_by_role("button", name="Wake thread").click()
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Settle'")
        assert triage_calls(pg)[-1] == ["triage.unsnooze", {"environmentId": "mac", "threadId": "idle"}]

        # T3's refusal is shown; nothing moves.
        select(pg, "run")
        pg.evaluate("reply={status:'rejected',error:'Failed to settle thread. This thread is still running. Stop it before settling.'}")
        open_sheet(pg)
        sheet.get_by_role("button", name="Settle thread").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Stop it before settling')")
        assert chip.inner_text() == "Settle" and "run" in listed(pg)
        pg.evaluate("reply={status:'unknown'}")
        open_sheet(pg)
        sheet.get_by_role("button", name="Settle thread").click()
        pg.wait_for_function("document.querySelector('#notice').textContent.startsWith('Change unconfirmed')")
        pg.evaluate("reply=null")

        # Snooze waits until the approval is answered; settling stays available.
        select(pg, "gate")
        open_sheet(pg)
        assert pg.locator(".snooze-preset:disabled").count() == pg.locator(".snooze-preset").count() > 0
        assert "Answer the pending approval" in sheet.inner_text()
        pg.keyboard.press("Escape")
        sheet.wait_for(state="detached")

        # Subagents are read-only here.
        pg.locator(".shelf-toggle[data-shelf=settled]").click()
        pg.locator("#threads .thread-item:has(.thread-row[data-thread-key='[\"mac\",\"done\"]']) .agent-toggle").click()
        select(pg, "kid")
        assert chip.count() == 0
        n = len(triage_calls(pg))

        # Reopening restores a settled thread and its shelf.
        select(pg, "done")
        assert chip.inner_text() == "Settled"
        pg.locator(".shelf-toggle[data-shelf=settled]").click()
        assert shelves(pg)[-1][1] == "false"
        pg.reload()
        pg.wait_for_function("state.threads.length===10&&current()?.id==='done'")
        assert pg.evaluate("state.tab") == "all"
        assert listed(pg)[-1] == "done", listed(pg)
        pg.locator("#triage-chip").wait_for()
        assert chip.inner_text() == "Settled"
        if shots:
            pg.screenshot(path=f"{shots}/settle-restored-{width}.png")
        assert len(triage_calls(pg)) == 0 and n >= 5
        context.close()
        print(width, height, "passed settle and snooze shelves, sheet, outcomes, wake and restore")
    browser.close()
sys.exit(0)
