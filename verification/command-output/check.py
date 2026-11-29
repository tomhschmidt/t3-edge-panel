"""Live command output and file change line counts, in WebKit at both EDGE sizes.

Expanding a running command row streams its output: lines append live and follow the end until
the reader scrolls up, a re-rendered row keeps its stream, and collapsing the row, switching
threads or hiding the panel stops it. The final frame shows the settled output; an unsupported
host or a failed stream falls back to the one-shot tool output. Set PANEL_SHOTS for screenshots.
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
window.rows=[row("run","Run the release checks"),row("other","Draft migration notes"),
  row("old","Older host",{environmentId:"legacy"})];
const at="2026-11-28T10:00:00Z";
const tool=(id,title,extra)=>({id,role:"tool",title,createdAt:at,...extra});
window.revision=1;
window.transcript=()=>[
  {id:"u",role:"user",text:"Run the release checks.",createdAt:"2026-11-28T09:59:00Z"},
  tool("edit","Edit ui/panel.js",{kind:"file_change",status:"completed",additions:1240,deletions:37,loadDetail:true,detailRevision:"e"}),
  tool("done","npm run lint",{kind:"command_execution",status:"completed",loadDetail:true,detailRevision:"d"}),
  tool("cmd","npm test",{kind:"command_execution",status:"running",loadDetail:true,detailRevision:String(revision),summary:"npm test"}),
];
window.calls=[];
window.streamFails=false;
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push({method:m.method,args:m.args});
  const id=m.args?.threadId;
  let result={ok:true};
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true},{id:"legacy",name:"Old host",online:true}],threads:rows};
  if(m.method==="thread")result={messages:id==="other"?[{id:"x",role:"user",text:"Hello"}]:transcript(),approvals:[],activeRunId:"r1"};
  if(m.method==="toolDetail")result={text:m.args.itemId==="done"?"\u001b[31merror\u001b[0m 0 problems\n":"fetched output\n"};
  if(m.method==="commandOutput.start")result={streaming:m.args.environmentId!=="legacy"};
  if(m.method==="commandOutput.stop")result={stopped:1};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
window.push=(streamId,frame)=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"commandOutput",streamId,frame:{truncated:false,running:true,...frame}}}));
window.starts=()=>calls.filter(c=>c.method==="commandOutput.start");
window.stops=()=>calls.filter(c=>c.method==="commandOutput.stop");
'''

ROW = 'article[data-message-id="cmd"] details.tool-activity'
PRE = ROW + " pre.tool-raw"


def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title", arg=thread_id)


def stream_id(pg, n):
    pg.wait_for_function("n=>starts().length>=n", arg=n)
    return pg.evaluate("n=>starts()[n-1].args.streamId", n)


def text(pg):
    return pg.evaluate("s=>document.querySelector(s)?.textContent", PRE)


def expand(pg):
    pg.locator(ROW + " > summary").click()
    pg.wait_for_function("s=>document.querySelector(s)?.open", arg=ROW)


with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===3")
        pg.get_by_role("button", name="All threads", exact=True).click()
        select(pg, "run")

        # File change rows show T3's +additions −deletions in green and red.
        counts = pg.locator('article[data-message-id="edit"] .tool-diffstat')
        assert counts.inner_text().replace("\n", " ").split() == ["+1,240", "−37"], counts.inner_text()
        assert counts.get_attribute("aria-label") == "1240 additions, 37 deletions"
        colors = pg.evaluate("""()=>[...document.querySelectorAll('[data-message-id="edit"] .tool-diffstat span')].map(s=>getComputedStyle(s).color)""")
        assert colors == ["rgb(158, 206, 106)", "rgb(243, 160, 160)"], colors
        assert pg.locator('article[data-message-id="done"] .tool-diffstat').count() == 0
        # The running command shows the running ripple; finished rows do not.
        assert pg.evaluate("s=>getComputedStyle(document.querySelector(s+' .tool-live-dot'),'::after').animationName", ROW) == "live-ripple"
        assert pg.locator('article[data-message-id="done"] .tool-live-dot').count() == 0

        # Nothing streams until the row is expanded.
        assert pg.evaluate("starts().length") == 0
        expand(pg)
        first = stream_id(pg, 1)
        assert pg.evaluate("starts()[0].args") == {"environmentId": "mac", "threadId": "run", "itemId": "cmd", "streamId": first}
        pg.wait_for_function("s=>document.querySelector(s+' .tool-load-status').textContent==='Waiting for output…'", arg=ROW)
        assert pg.evaluate("calls.filter(c=>c.method==='toolDetail'&&c.args.itemId==='cmd').length") == 0

        # Frames fold like a terminal: colours become classes, \r rewrites the line, HTML stays text.
        pg.evaluate("id=>push(id,{kind:'replace',text:'\\u001b[32mstart\\u001b[0m\\n'})", first)
        pg.wait_for_function("s=>document.querySelector(s)?.textContent==='start\\n'", arg=PRE)
        assert pg.evaluate("s=>document.querySelector(s+' span.tc2')?.textContent", PRE) == "start"
        pg.evaluate("id=>push(id,{kind:'append',text:'10%\\r50%\\r<img src=x onerror=alert(1)>\\n'})", first)
        assert text(pg) == "start\n<img src=x onerror=alert(1)>\n"
        assert pg.evaluate("s=>document.querySelector(s).querySelectorAll('img').length", PRE) == 0
        assert pg.locator(ROW + " .tool-load-controls").is_hidden()

        # Lines append live and the box follows the end.
        for i in range(40):
            pg.evaluate("([id,i])=>push(id,{kind:'append',text:'line '+i+'\\n'})", [first, i])
        assert text(pg).endswith("line 39\n")
        gap = pg.evaluate("s=>{const n=document.querySelector(s);return n.scrollHeight-n.clientHeight-n.scrollTop}", PRE)
        assert gap <= 8 and pg.evaluate("s=>{const n=document.querySelector(s);return n.scrollHeight>n.clientHeight}", PRE), gap
        if shots:
            pg.screenshot(path=f"{shots}/command-output-live-{width}.png")

        # Scrolled up, the box stays put while output keeps arriving.
        pg.evaluate("s=>{const n=document.querySelector(s);n.scrollTop=10;n.dispatchEvent(new Event('scroll'))}", PRE)
        pg.evaluate("id=>push(id,{kind:'append',text:'line 40\\n'})", first)
        assert text(pg).endswith("line 40\n")
        assert pg.evaluate("s=>document.querySelector(s).scrollTop", PRE) == 10

        # A re-rendered row (new projection revision) keeps the same stream and its content.
        old = pg.evaluate_handle("s=>document.querySelector(s)", ROW)
        pg.evaluate("revision=2; refreshDetail(current())")
        pg.wait_for_function("old=>{const n=document.querySelector('" + ROW + "');return n&&n!==old&&n.open}", arg=old)
        assert text(pg).endswith("line 40\n")
        assert pg.evaluate("starts().length") == 1 and pg.evaluate("stops().length") == 0
        pg.evaluate("id=>push(id,{kind:'append',text:'line 41\\n'})", first)
        assert text(pg).endswith("line 41\n")

        # Collapsing stops the stream; later frames are ignored.
        pg.locator(ROW + " > summary").click()
        pg.wait_for_function("id=>stops().some(c=>c.args.streamId===id)", arg=first)
        before = text(pg)
        pg.evaluate("id=>push(id,{kind:'append',text:'late\\n'})", first)
        assert text(pg) == before

        # Expanding again starts a fresh stream; a truncated tail says so, and the final frame settles it.
        expand(pg)
        second = stream_id(pg, 2)
        assert second != first
        pg.evaluate("id=>push(id,{kind:'replace',text:'tail line\\n',truncated:true})", second)
        pg.wait_for_function("s=>document.querySelector(s+' .term-notice')?.textContent==='Earlier output not shown\\n'", arg=PRE)
        pg.evaluate("id=>push(id,{kind:'replace',text:'all 12 tests passed\\n',running:false})", second)
        assert text(pg) == "all 12 tests passed\n"
        stops = pg.evaluate("stops().length")
        if shots:
            pg.screenshot(path=f"{shots}/command-output-final-{width}.png")
        # The stream already ended: collapsing sends no stop.
        pg.locator(ROW + " > summary").click()
        pg.wait_for_function("s=>!document.querySelector(s).open", arg=ROW)
        pg.wait_for_timeout(50)
        assert pg.evaluate("stops().length") == stops

        # Switching threads stops the stream.
        expand(pg)
        third = stream_id(pg, 3)
        pg.evaluate("id=>push(id,{kind:'replace',text:'third\\n'})", third)
        select(pg, "other")
        pg.wait_for_function("id=>stops().some(c=>c.args.streamId===id)", arg=third)

        # Back to Vardek (the panel hides) stops the stream and clears backend streams.
        select(pg, "run")
        if not pg.evaluate("s=>document.querySelector(s).open", ROW):
            expand(pg)
        fourth = stream_id(pg, 4)
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'hidden'}}))")
        pg.wait_for_function("id=>stops().some(c=>c.args.streamId===id)", arg=fourth)
        pg.wait_for_function("stops().some(c=>c.args.streamId===undefined)")
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'visible'}}))")

        # Shown again, the row that stayed open resumes streaming.
        assert pg.evaluate("s=>document.querySelector(s).open", ROW)
        fifth = stream_id(pg, 5)
        # A stream error falls back to the one-shot tool output.
        pg.evaluate("id=>dispatchEvent(new CustomEvent('panel-native',{detail:{type:'commandOutput',streamId:id,error:'T3 connection closed'}}))", fifth)
        pg.wait_for_function("s=>document.querySelector(s)?.textContent==='fetched output\\n'", arg=PRE)

        # A finished command's fetched output is folded too.
        pg.locator('article[data-message-id="done"] > details > summary').click()
        done = 'article[data-message-id="done"] pre.tool-raw'
        pg.wait_for_function("s=>document.querySelector(s)?.textContent==='error 0 problems\\n'", arg=done)
        assert pg.evaluate("s=>document.querySelector(s+' span.tc1').textContent", done) == "error"

        # A host without commandOutputStreaming uses the one-shot fetch.
        select(pg, "old")
        expand(pg)
        pg.wait_for_function("s=>document.querySelector(s)?.textContent==='fetched output\\n'", arg=PRE)
        assert pg.evaluate("calls.filter(c=>c.method==='toolDetail'&&c.args.environmentId==='legacy').length") == 1
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth")
        context.close()

    # Reduced motion keeps a static running cue.
    context = browser.new_context(viewport={"width": 1280, "height": 360}, reduced_motion="reduce")
    pg = context.new_page()
    pg.add_init_script(script=bridge)
    pg.goto(ui.as_uri())
    pg.wait_for_function("state.threads.length===3")
    pg.get_by_role("button", name="All threads", exact=True).click()
    select(pg, "run")
    assert pg.evaluate("s=>getComputedStyle(document.querySelector(s+' .tool-live-dot'),'::after').animationName", ROW) == "none"
    context.close()
    browser.close()
print("command output ok")
