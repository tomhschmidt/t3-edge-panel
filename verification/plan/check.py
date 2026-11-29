"""Agent task list: the title-card chip, the expanded checklist, live updates and unsupported steps at both EDGE sizes."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SCREENSHOTS")
bridge = r'''
const rows=[{id:"thread",environmentId:"a",project:"Relay",projectIcon:{kind:"emoji",emoji:"📎"},title:"Ship the release notes for the panel",state:"running",providerLabel:"Codex",modelLabel:"GPT-5"},
  {id:"quiet",environmentId:"a",project:"Relay",title:"No plan here",state:"running"}];
const step=(id,text,status,extra={})=>({id,text,status,...extra});
window.plan={id:"plan-1",runId:"run-2",runActive:true,total:7,completed:3,hiddenSteps:0,
  explanation:"Release notes first, then the changelog and a final check.",updatedAt:"2026-11-28T10:00:00Z",
  steps:[step("s1","Read the open pull requests","completed",{durationMs:4200}),
    step("s2","Group changes by area","completed",{durationMs:65000}),
    step("s3","Draft the summary","completed"),
    step("s4","Write the release notes for the touch panel and the backend connector","running"),
    {id:"s5",status:"pending",unsupported:true},
    step("s6","Update CHANGELOG.md","pending"),
    step("s7","Run the full test suite","pending")]};
window.calls=[];
const messages=Array.from({length:8},(_,i)=>({id:"m"+i,role:i%2?"assistant":"user",text:"Message "+i+" about the release."}));
window.webkit={messageHandlers:{panel:{postMessage(m){
  calls.push(m);
  if(m.op!=="rpc")return;
  let result;
  if(m.method==="snapshot") result={threads:rows,environments:[{id:"a",name:"MacBook",online:true}]};
  else if(m.method==="thread") result={messages,approvals:[],questions:[],plan:m.args.threadId==="thread"?plan:null};
  else result={ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),20);
}}}};
'''

def no_overflow(pg):
    assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight")

def box(pg, selector):
    return pg.locator(selector).first.bounding_box()

with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        chip = pg.locator("#plan-chip")
        chip.wait_for()
        assert pg.locator(".plan-count").inner_text() == "3/7"
        assert pg.locator(".plan-current").inner_text() == "Write the release notes for the touch panel and the backend connector"
        assert chip.get_attribute("aria-expanded") == "false"
        assert chip.get_attribute("aria-label") == "Show tasks, 3 of 7 completed"
        fill = pg.evaluate("parseFloat(document.querySelector('.plan-fill').style.width)")
        assert abs(fill - 42.9) < 0.1, fill
        # The chip sits beside the title: it is a touch target and the title card keeps its height.
        card, c, title = box(pg, ".title-card"), box(pg, "#plan-chip"), box(pg, ".title-card h1")
        assert c["height"] >= 44 and c["width"] >= 44, c
        assert c["y"] >= card["y"] and c["y"] + c["height"] <= card["y"] + card["height"] + 1, (c, card)
        assert title["x"] + title["width"] <= c["x"] + 1, (title, c)
        assert card["height"] <= height * 0.25, card
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/plan-chip-{width}.png")

        chip.click()
        sheet = pg.locator("#plan-sheet")
        sheet.wait_for()
        assert chip.get_attribute("aria-expanded") == "true"
        assert pg.locator(".plan-sheet-count").inner_text() == "3 of 7 completed"
        assert "Release notes first" in pg.locator(".plan-explanation").inner_text()
        steps = pg.locator(".plan-step")
        assert steps.count() == 7
        assert pg.locator(".plan-completed").count() == 3 and pg.locator(".plan-running").count() == 1
        assert pg.locator(".plan-pending").count() == 3
        assert "Step can’t be shown here" in pg.locator(".plan-step.plan-unsupported").inner_text()
        assert pg.locator(".plan-duration").all_inner_texts() == ["4.2s", "1m 5s"]
        assert pg.locator(".plan-running .plan-sr").text_content() == "In progress: "
        # The checklist stays inside the conversation and its Hide button is a touch target.
        s, conv, hide = box(pg, "#plan-sheet"), box(pg, ".conversation"), box(pg, ".plan-hide")
        assert s["y"] + s["height"] <= conv["y"] + conv["height"] + 1, (s, conv)
        assert hide["height"] >= 44 and hide["width"] >= 44, hide
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/plan-open-{width}.png")

        # A live update re-renders the open checklist in place.
        pg.evaluate("async()=>{plan.completed=4;plan.steps[3].status='completed';plan.steps[4].status='running';await refreshDetail(current())}")
        pg.wait_for_function("document.querySelector('.plan-sheet-count')?.textContent==='4 of 7 completed'")
        assert pg.locator(".plan-running.plan-unsupported").count() == 1
        assert pg.locator(".plan-current").inner_text() == "Step can’t be shown here"

        pg.locator(".plan-hide").click()
        assert sheet.count() == 0 and chip.get_attribute("aria-expanded") == "false"

        # When every step is complete the chip says so.
        pg.evaluate("async()=>{plan.completed=7;plan.steps.forEach(s=>s.status='completed');await refreshDetail(current())}")
        pg.wait_for_function("document.querySelector('.plan-current')?.textContent==='All done'")
        assert pg.locator(".plan-count").inner_text() == "7/7"
        assert "plan-done" in chip.get_attribute("class")
        if shots: pg.screenshot(path=f"{shots}/plan-done-{width}.png")

        # A long list scrolls inside the sheet and notes the steps left to Full workspace.
        pg.evaluate("async()=>{plan.steps=Array.from({length:40},(_,i)=>({id:'n'+i,text:'Step number '+(i+1),status:i<10?'completed':i===10?'running':'pending'}));plan.total=45;plan.completed=10;plan.hiddenSteps=5;await refreshDetail(current())}")
        pg.wait_for_function("document.querySelector('.plan-count')?.textContent==='10/45'")
        chip.click()
        assert pg.locator(".plan-more").inner_text() == "5 more in Full workspace"
        assert pg.evaluate("(()=>{const s=document.getElementById('plan-sheet');return s.scrollHeight>s.clientHeight})()")
        s, conv = box(pg, "#plan-sheet"), box(pg, ".conversation")
        assert s["y"] + s["height"] <= conv["y"] + conv["height"] + 1, (s, conv)
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/plan-long-{width}.png")

        # Threads without a task list keep the plain title card; returning closes the list.
        pg.locator(".thread-row", has_text="No plan here").click()
        pg.locator(".title-card h1", has_text="No plan here").wait_for()
        assert chip.count() == 0 and "has-plan" not in pg.locator(".title-card").get_attribute("class")
        pg.locator(".thread-row", has_text="Ship the release").click()
        chip.wait_for()
        assert sheet.count() == 1  # the open state belongs to that thread and plan
        context.close()
        print(width, height, "passed task chip, checklist, live update, unsupported step, long list and plain thread")
    browser.close()
