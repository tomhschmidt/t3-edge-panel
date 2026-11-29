"""Act on a proposed plan against an in-memory bridge: rail entry, reading, confirm, implement, feedback, stale and fallback plans."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SCREENSHOTS")
bridge = r'''
const rows=[{id:"thread",environmentId:"a",project:"Relay",projectIcon:{kind:"emoji",emoji:"📎"},title:"Plan the cache rewrite",state:"needs_input"}];
const steps=Array.from({length:14},(_,i)=>"- Step "+(i+1)+": update `module"+(i+1)+".ts` and its tests").join("\n");
window.plan={id:"plan-1",title:"Rewrite the cache layer",available:true,revision:"r1",
  markdown:"Replace the ad-hoc cache with a **bounded LRU**.\n\n## Changes\n\n"+steps+"\n\n## Verification\n\n```sh\nnpm test -- cache\n```\n\n### Rollout\n\nShip behind a flag."};
window.calls=[];
window.webkit={messageHandlers:{panel:{postMessage(m){
  calls.push(m);
  if(m.op!=="rpc")return;
  let result;
  if(m.method==="snapshot") result={threads:rows,environments:[{id:"a",name:"MacBook",online:true}]};
  else if(m.method==="thread") result={messages:[{id:"m1",role:"assistant",text:"Here is my plan."}],approvals:[],questions:[],proposedPlan:plan};
  else if(m.method==="implementPlan"){ plan=null; result={status:"confirmed"}; }
  else result={ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),20);
}}}};
'''

def no_overflow(pg):
    assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight")
    for selector in ["#plan-implement", ".plan-actions .action-pair .action", ".question-footer button"]:
        node = pg.locator(selector)
        for i in range(node.count()):
            box = node.nth(i).bounding_box()
            assert box["y"] + box["height"] <= pg.viewport_size["height"] + 1, selector
            assert box["x"] + box["width"] <= pg.viewport_size["width"] + 1, selector
            assert box["height"] >= 44, (selector, box)

with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        sent = lambda: pg.evaluate("calls.filter(c=>c.method==='implementPlan'||c.method==='send').map(c=>({method:c.method,...c.args}))")
        entry = pg.locator('[data-plan-id="plan-1"]')
        entry.wait_for()
        assert pg.locator(".plan-rail-head .label").inner_text().lower() == "proposed plan"
        assert pg.get_by_role("button", name="Dictate reply").count() == 0
        assert "Rewrite the cache layer" in entry.inner_text() and "Replace the ad-hoc cache" in entry.inner_text()
        assert "**" not in entry.inner_text()
        if shots: pg.screenshot(path=f"{shots}/plan-rail-{width}.png")

        # The page shows the plan as Markdown, scrollable, with an outline of its sections.
        entry.click()
        pg.locator(".plan-center h1").wait_for()
        assert pg.locator(".plan-center h1").inner_text() == "Rewrite the cache layer"
        assert pg.locator(".plan-markdown strong").first.inner_text() == "bounded LRU"
        assert pg.locator(".plan-markdown pre").count() == 1
        body = pg.locator(".plan-body")
        assert pg.evaluate("document.querySelector('.plan-body').scrollHeight > document.querySelector('.plan-body').clientHeight")
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/plan-page-{width}.png")
        outline = pg.locator(".plan-outline-entry")
        assert [outline.nth(i).inner_text() for i in range(outline.count())] == ["Changes", "Verification", "Rollout"]
        outline.nth(2).click()
        pg.wait_for_timeout(100)
        assert pg.evaluate("document.querySelector('.plan-body').scrollTop") > 0
        # A one-finger drag (Vardek's mouse press, drag, release) scrolls the plan.
        pg.evaluate("document.querySelector('.plan-body').scrollTop=0")
        box = body.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] * .8
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x, y - 60, steps=6); pg.mouse.up()
        assert pg.evaluate("document.querySelector('.plan-body').scrollTop") > 20
        scrolled = pg.evaluate("document.querySelector('.plan-body').scrollTop")

        # A plan that changes while open is reviewed again from the top.
        pg.evaluate("async()=>{plan={...plan,revision:'r2',markdown:plan.markdown+'\\n\\nAlso clean up.'};for(let i=0;i<40&&!document.querySelector('.plan-markdown')?.textContent.includes('Also clean up.');i++){await refreshDetail(current());await new Promise(r=>setTimeout(r,50))}}")
        assert "The plan changed" in pg.locator("#notice").inner_text()
        assert "Also clean up." in pg.locator(".plan-markdown").inner_text()

        # Implement needs a second, deliberate tap.
        pg.locator("#plan-implement").click()
        dialog = pg.get_by_role("dialog")
        assert "leaves plan mode" in dialog.inner_text()
        dialog.get_by_role("button", name="Keep reviewing").click()
        assert sent() == []
        assert pg.locator(".plan-center").count() == 1
        if shots:
            pg.locator("#plan-implement").click()
            pg.screenshot(path=f"{shots}/plan-confirm-{width}.png")
            pg.get_by_role("dialog").get_by_role("button", name="Keep reviewing").click()

        # Ask for changes uses the thread's reply flow and keeps the plan on the rail.
        pg.get_by_role("button", name="Type feedback").click()
        pg.locator("#keyinput").wait_for()
        pg.get_by_role("button", name="Done").click()
        pg.locator("#draft").wait_for()
        pg.evaluate("go('live')")
        entry.wait_for()
        entry.click()

        pg.locator("#plan-implement").click()
        pg.get_by_role("dialog").get_by_role("button", name="Implement plan").click()
        pg.wait_for_timeout(250)
        assert sent() == [{"method": "implementPlan", "environmentId": "a", "threadId": "thread", "planId": "plan-1", "expectedRevision": "r2"}], sent()
        assert "Implementing · Rewrite the cache layer." in pg.locator("#notice").inner_text()
        assert entry.count() == 0
        assert pg.get_by_role("button", name="Dictate reply").count() == 1

        # A plan replaced elsewhere closes the page.
        pg.evaluate("async()=>{plan={id:'plan-2',title:'Proposed plan',available:true,revision:'s1',markdown:'Short plan.'};for(let i=0;i<40&&!document.querySelector('[data-plan-id=\"plan-2\"]');i++){await refreshDetail(current());await new Promise(r=>setTimeout(r,50))}}")
        pg.locator('[data-plan-id="plan-2"]').click()
        assert pg.locator(".plan-outline").count() == 0 and "waiting in plan mode" in pg.locator(".plan-note").inner_text()
        pg.evaluate("async()=>{plan=null;for(let i=0;i<40&&state.page==='plan';i++){await refreshDetail(current());await new Promise(r=>setTimeout(r,50))}}")
        assert "Proposed plan was implemented or replaced." in pg.locator("#notice").inner_text()
        assert pg.locator("#history").is_visible()

        # A plan the panel can't show opens Full workspace instead.
        # A background refresh may already be in flight with the old plan; refresh until it lands.
        pg.evaluate("async()=>{plan={id:'plan-3',title:'Proposed plan',available:false,revision:'x1',detail:'This plan has content the panel can’t show. Read it in Full workspace.'};for(let i=0;i<40&&!document.querySelector('[data-plan-id=\"plan-3\"]');i++){await refreshDetail(current());await new Promise(r=>setTimeout(r,50))}}")
        pg.locator('[data-plan-id="plan-3"]').click()
        assert "can’t show" in pg.locator(".question-fallback").inner_text()
        assert pg.locator("#plan-implement").count() == 0
        pg.locator(".plan-actions .action", has_text="Full workspace").click()
        assert pg.evaluate("calls.some(c=>c.op==='workspace.open'&&c.threadId==='thread')")
        pg.get_by_role("button", name="Back to thread").click()
        assert pg.locator("#history").is_visible()
        assert len(sent()) == 1
        context.close()
        print(width, height, "passed plan rail, reading, outline, drag scroll, stale, confirm, implement, feedback and fallback", scrolled)
    browser.close()
