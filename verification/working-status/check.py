"""What the agent is doing and for how long: phrase, ticking time, truncation and stopping, in WebKit.

Rows and thread views come from the backend's threadRow and detail (fixture.mjs). Playwright's
clock drives the time, so every elapsed value is exact. Set PANEL_SHOTS to a directory to save
screenshots.
"""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import json, os, subprocess
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
ui = here.parents[1] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
T0 = datetime(2026, 11, 29, 12, 0, 0, tzinfo=timezone.utc)


def fixture(phase):
    return json.loads(subprocess.check_output(["node", str(here / "fixture.mjs"), phase, T0.isoformat().replace("+00:00", "Z")]))


bridge = r'''
window.fixture = %s;
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  const result=m.method==="snapshot"?{environments:[{id:"mac",name:"MacBook",online:true}],threads:fixture.rows}:
    m.method==="thread"?fixture.details[m.args.threadId]:{ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
''' % json.dumps(fixture("live"))


def text(pg, selector):
    return pg.evaluate("s=>document.querySelector(s)?.textContent??null", selector)


def row(key):
    return '#threads .thread-row[data-thread-key=\'["mac","%s"]\']' % key


def land(pg, seconds):
    """Jump to T0 + seconds, then let one more second tick: the page is at T0 + seconds + 1."""
    pg.clock.pause_at(T0 + timedelta(seconds=seconds))
    pg.clock.run_for(1000)


def select(pg, thread_id):
    pg.evaluate("id=>selectThread(state.threads.find(t=>t.id===id))", thread_id)
    for _ in range(20):
        pg.clock.run_for(50)
        if pg.evaluate("id=>Boolean(state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title)", thread_id):
            return
    raise AssertionError("thread did not open: " + thread_id)


def title_status(pg):
    return [text(pg, ".title-status .working-phrase"), text(pg, ".title-status .working-elapsed")]


def row_status(pg, key):
    return [text(pg, row(key) + " .working-phrase"), text(pg, row(key) + " .working-elapsed"),
            text(pg, row(key) + " .row-metadata .state")]


def watch(pg):
    pg.evaluate("""()=>{window.mutations=[];window.cardMarker=document.querySelector('.title-card');
      window.observer=new MutationObserver(list=>{for(const m of list)mutations.push({type:m.type,
        node:m.target.nodeType===3?m.target.parentNode.className:m.target.className})});
      observer.observe(document.querySelector('#app'),{subtree:true,childList:true,characterData:true,attributes:true});}""")


def watched(pg):
    return pg.evaluate("""()=>{for(const m of observer.takeRecords())mutations.push({type:m.type,
        node:m.target.nodeType===3?m.target.parentNode.className:m.target.className});
      observer.disconnect();return {mutations,same:cardMarker===document.querySelector('.title-card')}}""")


with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    for width, height in [(1280, 360), (2560, 720)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.add_init_script(script=bridge)
        pg.clock.install(time=T0)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===8")
        pg.clock.pause_at(T0 + timedelta(seconds=10))
        pg.get_by_role("button", name="All threads", exact=True).click()

        # T3's two duration formats.
        assert pg.evaluate("[83e3,3600e3,3605e3,3725e3,59e3].map(PanelWorkingStatus.fine)") == ["1m 23s", "1h", "1h 5s", "1h 2m 5s", "59s"]
        assert pg.evaluate("[83e3,3725e3,59e3,-5e3].map(PanelWorkingStatus.coarse)") == ["1m", "1h 2m", "59s", "0s"]

        # The title card names the running command and counts like T3's thread view.
        select(pg, "run")
        land(pg, 20)
        assert title_status(pg) == ["Running npm", "1m 33s"], title_status(pg)
        assert pg.evaluate("getComputedStyle(document.querySelector('.title-status .state.working.live .dot'),'::after').animationName") == "live-ripple"
        # The open thread's row uses the same phrase with T3's list duration; others say Working.
        assert row_status(pg, "run")[:2] == ["Running npm", "1m"], row_status(pg, "run")
        assert row_status(pg, "think")[:2] == ["Working", "26s"], row_status(pg, "think")
        assert row_status(pg, "long")[:2] == ["Working", "1h 2m"], row_status(pg, "long")
        assert row_status(pg, "bg")[:2] == ["Waiting", "4m"], row_status(pg, "bg")
        assert row_status(pg, "gate") == [None, None, "Needs input"], row_status(pg, "gate")
        assert row_status(pg, "idle") == [None, None, "Idle"], row_status(pg, "idle")
        # The transcript's own cue is unchanged.
        assert pg.locator("#history .agent-typing").inner_text().strip() == "Agent working"
        if shots:
            pg.screenshot(path=f"{shots}/working-status-run-{width}.png")

        # One tick rewrites only elapsed text nodes; nothing re-renders.
        watch(pg)
        pg.clock.run_for(1000)
        seen = watched(pg)
        assert seen["same"], "title card re-rendered"
        assert seen["mutations"] and all(m == {"type": "characterData", "node": "working-elapsed"} for m in seen["mutations"]), seen
        assert title_status(pg) == ["Running npm", "1m 34s"], title_status(pg)
        land(pg, 47)
        assert title_status(pg)[1] == "2m 0s" and row_status(pg, "run")[1] == "2m", (title_status(pg), row_status(pg, "run"))

        # Thinking, then a parent waiting on its subagents, then that subagent's own view.
        select(pg, "think")
        land(pg, 60)
        assert title_status(pg) == ["Thinking", "1m 6s"], title_status(pg)
        # A new step that adds no message reaches the chip on the next tick, without a re-render.
        pg.evaluate("fixture.details.think.working={...fixture.details.think.working,label:'Running ls'};void refreshDetail(current())")
        watch(pg)
        pg.clock.run_for(1000)
        seen = watched(pg)
        assert title_status(pg) == ["Running ls", "1m 7s"] and row_status(pg, "think")[0] == "Running ls", title_status(pg)
        assert seen["same"] and all(m["type"] in ("characterData", "childList", "attributes") and m["node"].startswith("working-") for m in seen["mutations"]), seen
        select(pg, "parent")
        land(pg, 70)
        assert title_status(pg) == ["Waiting on 2 subagents", "11m 11s"], title_status(pg)
        pg.locator(".agent-toggle").click()
        # A tap ends its drag tracking on a timer before the list re-renders.
        pg.clock.run_for(100)
        assert row_status(pg, "kid")[:2] == ["Working", ""], row_status(pg, "kid")
        select(pg, "kid")
        land(pg, 80)
        assert title_status(pg) == ["Running node", "2m 56s"], title_status(pg)
        assert row_status(pg, "kid")[:2] == ["Running node", "2m"], row_status(pg, "kid")
        if shots:
            pg.screenshot(path=f"{shots}/working-status-subagent-{width}.png")

        # Background work: T3's title on the ring, and the wait timed from the run's end.
        select(pg, "bg")
        land(pg, 90)
        assert text(pg, ".title-status .background-work") == "Waiting · Check broken links"
        assert title_status(pg) == ["Waiting", "5m 41s"], title_status(pg)
        if shots:
            pg.screenshot(path=f"{shots}/working-status-background-{width}.png")

        # A long phrase ends in an ellipsis on one line; the model, time and title keep their room.
        select(pg, "idle")
        idle_card = pg.evaluate("document.querySelector('.title-card').getBoundingClientRect().height")
        select(pg, "long")
        land(pg, 100)
        layout = pg.evaluate("""()=>{
          const q=s=>document.querySelector(s), r=s=>q(s).getBoundingClientRect();
          const phrase=q('.title-status .working-phrase');
          return {truncated:phrase.scrollWidth>phrase.clientWidth+1, overflow:getComputedStyle(phrase).textOverflow,
            meta:r('.title-meta'), model:r('.title-model'), status:r('.title-status'), elapsed:r('.title-status .working-elapsed'),
            card:r('.title-card'), title:q('.title-status .working-status').title}}""")
        assert layout["truncated"] and layout["overflow"] == "ellipsis", layout
        assert layout["card"]["height"] == idle_card, (layout["card"], idle_card)
        assert layout["model"]["width"] > 60 and layout["model"]["right"] <= layout["status"]["left"] + 0.5, layout
        assert layout["elapsed"]["width"] > 20 and layout["elapsed"]["right"] <= layout["card"]["right"], layout
        assert layout["status"]["right"] <= layout["card"]["right"] and layout["meta"]["height"] < 2.2 * layout["model"]["height"], layout
        assert layout["title"].startswith("Read and summarize every architecture decision record"), layout["title"]
        assert title_status(pg)[1] == "1h 3m 46s", title_status(pg)
        long_row = pg.evaluate("s=>{const n=document.querySelector(s+' .working-phrase');return n.scrollWidth>n.clientWidth+1}", row("long"))
        assert long_row and row_status(pg, "long")[1] == "1h 3m", row_status(pg, "long")
        assert pg.evaluate("s=>document.querySelector(s+' .row-metadata').getBoundingClientRect().height<30", row("long"))
        if shots:
            pg.screenshot(path=f"{shots}/working-status-long-{width}.png")

        # Hidden by the host or the system: the timer stops, and catches up when shown again.
        before = title_status(pg)[1]
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'hidden'}}))")
        pg.clock.run_for(10)
        assert not pg.evaluate("PanelWorkingStatus.ticking()")
        pg.clock.run_for(5000)
        assert title_status(pg)[1] == before
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'visible'}}))")
        pg.clock.run_for(10)
        assert pg.evaluate("PanelWorkingStatus.ticking()") and title_status(pg)[1] == "1h 3m 51s", title_status(pg)
        pg.evaluate("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))")
        assert not pg.evaluate("PanelWorkingStatus.ticking()")
        pg.evaluate("delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))")
        assert pg.evaluate("PanelWorkingStatus.ticking()")

        # Leaving for a view without a status stops the timer; the review side keeps its own.
        pg.evaluate("go('review')")
        assert text(pg, ".review-side .working-phrase").startswith("Read and summarize"), text(pg, ".review-side .working-phrase")
        assert pg.evaluate("(()=>{const c=document.querySelector('.review-side .state').getBoundingClientRect(),s=document.querySelector('.review-side').getBoundingClientRect();return c.right<=s.right+0.5&&c.left>=s.left-0.5})()")
        if shots:
            pg.screenshot(path=f"{shots}/working-status-review-{width}.png")
        pg.evaluate("go('setup')")
        pg.clock.run_for(1100)
        assert pg.locator(".working-status").count() == 0 and not pg.evaluate("PanelWorkingStatus.ticking()")
        pg.evaluate("go('live')")
        pg.clock.run_for(100)
        assert pg.evaluate("PanelWorkingStatus.ticking()")

        # The run ends: the chip says Idle, and the timer stops with the last working thread.
        select(pg, "run")
        pg.evaluate("f=>{window.fixture=f;dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))}", fixture("ended"))
        pg.clock.run_for(1500)
        assert text(pg, ".title-status .state") == "Idle", text(pg, ".title-status .state")
        assert pg.locator(".working-status").count() == 0
        pg.clock.run_for(1100)
        assert not pg.evaluate("PanelWorkingStatus.ticking()")
        assert pg.locator("#history .agent-typing").count() == 0
        if shots:
            pg.screenshot(path=f"{shots}/working-status-ended-{width}.png")
        assert errors == [], errors
        context.close()

    # Reduced motion: the status itself never moves; the liveness cues keep their static forms.
    context = browser.new_context(viewport={"width": 1280, "height": 360}, reduced_motion="reduce")
    pg = context.new_page()
    pg.add_init_script(script=bridge)
    pg.clock.install(time=T0)
    pg.goto(ui.as_uri())
    pg.wait_for_function("state.threads.length===8")
    pg.clock.pause_at(T0 + timedelta(seconds=10))
    pg.get_by_role("button", name="All threads", exact=True).click()
    select(pg, "run")
    names = pg.evaluate("[...document.querySelectorAll('.working-status, .working-status *')].map(n=>getComputedStyle(n).animationName+' '+getComputedStyle(n).transitionDuration)")
    assert names and all(n == "none 0s" for n in names), names
    assert pg.evaluate("getComputedStyle(document.querySelector('.title-status .state.working.live .dot'),'::after').animationName") == "none"
    context.close()
    browser.close()
print("working status ok")
