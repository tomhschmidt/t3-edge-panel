"""Liveness cues (running, waiting, subagents, background work, streaming) and the narrow action rail, in WebKit.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
const row=(id,title,extra={})=>({id,environmentId:"mac",title,project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},providerDriver:"codex",providerLabel:"OpenAI Codex",
  modelLabel:"GPT-6.2",state:"running",activeRunId:"r1",updatedAt:new Date().toISOString(),...extra});
window.rows=[
  row("run","Trace navigation latency"),
  row("parent","Audit release pipeline"),
  row("kid","Subagent: scan logs",{readOnly:true,parentThreadId:"parent"}),
  row("kid2","Subagent: summarize",{readOnly:true,parentThreadId:"parent",state:"idle",activeRunId:null}),
  row("bg","Serve docs preview",{state:"waiting",activeRunId:null,
    background:{count:2,waiting:true,title:"Waiting on 1 subagent and 1 command"}}),
  row("stream","Draft migration notes"),
  row("blocked","Wait for reviewer agent",{state:"waiting"}),
  row("gate","Verify release candidate",{state:"needs_input"}),
  row("idle","Publish interface notes",{state:"idle",activeRunId:null}),
];
window.transcripts={
  stream:[{id:"u",role:"user",text:"Write the migration notes."},{id:"a",role:"assistant",text:"Starting with the schema changes",streaming:true}],
};
const options=[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  const id=m.args?.threadId;
  let result=null;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread"){
    const r=rows.find(r=>r.id===id);
    result={messages:transcripts[id]||[{id:"u",role:"user",text:"Compare the two builds."},{id:"a",role:"assistant",text:"The slow path starts in the route resolver."}],
      approvals:id==="gate"?[{id:"q",title:"Run release checks",detail:"npm run check",options}]:[],
      activeRunId:r?.activeRunId??null};
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
'''

def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title", arg=thread_id)

def anim(pg, selector, pseudo=None):
    return pg.evaluate("([s,p])=>{const n=document.querySelector(s);return n?getComputedStyle(n,p).animationName:null}", [selector, pseudo])

def rail_fits(pg):
    """Every rail control keeps its full label, a 44px target and stays inside the rail."""
    return pg.evaluate("""()=>{
      const rail=document.querySelector('.cell.actions').getBoundingClientRect();
      const bad=[];
      for(const n of document.querySelectorAll('.cell.actions button, .cell.actions .label')){
        const r=n.getBoundingClientRect();
        if(r.left<rail.left-0.5||r.right>rail.right+0.5||r.bottom>rail.bottom+0.5)bad.push('outside:'+n.textContent);
        if(n.tagName==='BUTTON'&&r.height<44)bad.push('short:'+n.textContent+':'+r.height);
        // Text that a box clips (overflow hidden or an ellipsis); previews may truncate by design.
        for(const s of [n,...n.querySelectorAll('span,strong,small')]){
          if(s.closest('.approval-preview'))continue;
          if(getComputedStyle(s).overflowX==='visible')continue;
          if(s.scrollWidth>s.clientWidth+1)bad.push('clipped:'+s.textContent);
        }
      }
      return bad;
    }""")

with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===9")
        pg.get_by_role("button", name="All threads", exact=True).click()

        # Running: the row and header chips ripple, in phase with the shared clock.
        select(pg, "run")
        row = '.thread-row[data-thread-key*=\'"run"\']'
        assert anim(pg, row + " .state.working.live .dot", "::after") == "live-ripple"
        assert anim(pg, ".title-status .state.working.live .dot", "::after") == "live-ripple"
        assert pg.evaluate("parseFloat(document.querySelector('.title-status .state').style.getPropertyValue('--live-sync'))<=0")
        typing = pg.locator("#history .agent-typing")
        typing.wait_for()
        assert typing.inner_text().strip() == "Agent working"
        assert anim(pg, "#history .typing-dots i") == "live-bounce"
        # The indicator is the last transcript node and survives re-renders.
        assert pg.evaluate("document.querySelector('#history').lastElementChild.classList.contains('agent-typing')")
        pg.evaluate("document.querySelector('.agent-typing').marker=1; render()")
        assert pg.evaluate("document.querySelector('.agent-typing').marker===1")
        # Animation never changes a row's size.
        sizes = [pg.locator(row).bounding_box() for _ in range(3) if not pg.wait_for_timeout(170)]
        assert all(s["height"] == sizes[0]["height"] and s["width"] == sizes[0]["width"] for s in sizes), sizes
        assert rail_fits(pg) == [], rail_fits(pg)
        if shots:
            pg.screenshot(path=f"{shots}/liveness-running-{width}.png")

        # Subagents: the parent's badge orbits; expanded, the running subagent row breathes.
        toggle = pg.locator(".agent-toggle")
        assert toggle.count() == 1
        assert "agents-live" in toggle.get_attribute("class")
        assert "(1 working)" in toggle.get_attribute("aria-label")
        assert anim(pg, ".agent-toggle", "::after") == "live-spin"
        toggle.click()
        pg.wait_for_function("document.querySelector('.thread-row.live-agent')")
        assert pg.locator(".thread-row.live-agent").count() == 1
        assert "Subagent: scan logs" in pg.locator(".thread-row.live-agent").inner_text()
        assert anim(pg, ".thread-row.live-agent", "::before") == "live-breathe"
        if shots:
            pg.screenshot(path=f"{shots}/liveness-subagents-{width}.png")

        # Background work: a turning ring on the row and T3's wording in the header; no typing dots.
        select(pg, "bg")
        bg_row = pg.locator('.thread-row[data-thread-key*=\'"bg"\'] .background-work')
        assert bg_row.inner_text().strip() == "2 in background"
        assert bg_row.get_attribute("aria-label") == "Waiting on 1 subagent and 1 command"
        assert pg.locator(".title-status .background-work").inner_text().strip() == "Waiting on 1 subagent and 1 command"
        assert anim(pg, ".title-status .background-spinner") == "live-spin"
        assert anim(pg, ".title-status .state.waiting.live .dot") == "live-breathe"
        assert pg.locator("#history .agent-typing").count() == 0
        if shots:
            pg.screenshot(path=f"{shots}/liveness-background-{width}.png")

        # Streaming text carries a caret instead of the typing dots.
        select(pg, "stream")
        assert pg.locator("#history .msg.streaming").count() == 1
        assert anim(pg, "#history .msg.streaming .markdown-body > p:last-child", "::after") == "live-caret"
        assert pg.locator("#history .agent-typing").count() == 0
        if shots:
            pg.screenshot(path=f"{shots}/liveness-streaming-{width}.png")

        # A run blocked on another thread waits; a request or an idle thread shows no dots.
        select(pg, "blocked")
        pg.locator("#history .agent-typing").wait_for()
        assert pg.locator("#history .agent-typing").inner_text().strip() == "Agent waiting"
        for thread_id in ["gate", "idle"]:
            select(pg, thread_id)
            assert pg.locator("#history .agent-typing").count() == 0, thread_id
            assert pg.locator(".title-status .live").count() == 0, thread_id
        if shots:
            select(pg, "gate")
            pg.screenshot(path=f"{shots}/liveness-approvals-{width}.png")
        assert rail_fits(pg) == [], rail_fits(pg)

        # A sent reply shows the dots until the agent's next item arrives.
        select(pg, "idle")
        pg.evaluate("state.awaitingReply.set(state.selected,{at:Date.now(),seen:1}); render()")
        pg.locator("#history .agent-typing").wait_for()
        pg.evaluate("transcripts.idle=[{id:'u',role:'user',text:'Go'},{id:'a',role:'assistant',text:'Done.'},{id:'b',role:'assistant',text:'Next.'}]; refreshDetail(current())")
        pg.wait_for_function("!document.querySelector('#history .agent-typing')")
        assert rail_fits(pg) == [], rail_fits(pg)
        if shots:
            pg.screenshot(path=f"{shots}/liveness-idle-{width}.png")
        context.close()

    # Reduced motion: every cue stays visible but nothing animates.
    context = browser.new_context(viewport={"width": 1280, "height": 360}, reduced_motion="reduce")
    pg = context.new_page()
    pg.set_default_timeout(5000)
    pg.add_init_script(script=bridge)
    pg.goto(ui.as_uri())
    pg.wait_for_function("state.threads.length===9")
    pg.get_by_role("button", name="All threads", exact=True).click()
    select(pg, "run")
    pg.locator("#history .agent-typing").wait_for()
    pg.locator(".agent-toggle").click()
    pg.wait_for_function("document.querySelector('.thread-row.live-agent')")
    for selector, pseudo in [(".title-status .state.working.live .dot", "::after"), ("#history .typing-dots i", None),
                             (".agent-toggle", "::after"), (".thread-row.live-agent", "::before")]:
        assert anim(pg, selector, pseudo) == "none", (selector, anim(pg, selector, pseudo))
    assert pg.evaluate("getComputedStyle(document.querySelector('.title-status .state.working.live .dot'),'::after').opacity") == "0.25"
    select(pg, "bg")
    assert anim(pg, ".title-status .background-spinner") == "none"
    assert anim(pg, ".title-status .state.waiting.live .dot") == "none"
    select(pg, "stream")
    assert anim(pg, "#history .msg.streaming .markdown-body > p:last-child", "::after") == "none"
    assert pg.evaluate("getComputedStyle(document.querySelector('#history .msg.streaming .markdown-body > p:last-child'),'::after').content") != "none"
    context.close()
    browser.close()
print("liveness ok")
