"""Tool and thought rows, in WebKit at both EDGE sizes.

As in T3, a tool or thought row is one muted line, smaller than the conversation, that truncates
with an ellipsis. A thought previews its trace as plain text; opening it says Thought (or Thinking
while it streams) and shows the full markdown in a bounded scroller, and a streaming update keeps
it open. Set PANEL_SHOTS for screenshots.
"""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
window.rows=[{id:"run",environmentId:"mac",title:"Fix the flaky upload test",project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},providerDriver:"claudeAgent",providerLabel:"Claude",
  modelLabel:"Opus 5.5",state:"running",activeRunId:"r1",updatedAt:new Date().toISOString()}];
const at="2026-11-28T10:00:00Z";
const long="I need to find out why **upload.test.ts** fails only on CI. "+"The retry path re-reads the stream after it has been consumed, so the second attempt sends an empty body. ".repeat(6);
window.thought={id:"live",role:"reasoning",text:"Now I'll check `retry()`",streaming:true,createdAt:at};
window.transcript=()=>[
  {id:"u",role:"user",text:"The upload test is flaky on CI. Can you fix it?",createdAt:"2026-11-28T09:59:00Z"},
  {id:"t1",role:"reasoning",text:long+"\n\n- first\n- second",streaming:false,createdAt:at},
  {id:"c1",role:"tool",title:"rg -n \"retry\" src/upload --glob '*.ts' --context 3 --max-count 40 --sort path",kind:"command_execution",status:"completed",createdAt:at,text:"src/upload/retry.ts:12: retry()"},
  {id:"c2",role:"tool",title:"Read src/upload/retry.ts",kind:"dynamic_tool",status:"completed",createdAt:at,text:"export function retry() {}"},
  {id:"a",role:"assistant",text:"The retry re-reads a consumed stream. I'll buffer the body first.",createdAt:at},
  thought,
];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  let result={ok:true};
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread")result={messages:transcript(),approvals:[],activeRunId:"r1"};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
'''

def style(pg, selector, prop):
    return pg.evaluate("([s,p])=>getComputedStyle(document.querySelector(s))[p]", [selector, prop])

with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        pg = browser.new_context(viewport={"width": width, "height": height}).new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===1")
        pg.evaluate("selectThread(state.threads[0])")
        pg.wait_for_selector('article[data-message-id="t1"] .reasoning-preview')

        title = 'article[data-message-id="c1"] .tool-title'
        preview = 'article[data-message-id="t1"] .reasoning-preview'
        body = 'article[data-message-id="a"] .markdown-body'
        for s in (title, preview):
            assert style(pg, s, "whiteSpace") == "nowrap" and style(pg, s, "textOverflow") == "ellipsis", s
            assert float(style(pg, s, "fontSize")[:-2]) < float(style(pg, body, "fontSize")[:-2]) * .9, s
            assert style(pg, s, "color") == style(pg, ".tool-time", "color"), s
        assert pg.evaluate("s=>{const e=document.querySelector(s);return e.scrollWidth>e.clientWidth}", preview)
        text = pg.text_content(preview)
        assert text.startswith("I need to find out why upload.test.ts fails") and "**" not in text, text
        assert pg.evaluate("()=>getComputedStyle(document.querySelector('article[data-message-id=\"c2\"]')).borderTopWidth") == "0px"
        assert pg.text_content('article[data-message-id="live"] .reasoning-preview') == "Now I'll check retry()"
        if shots: pg.screenshot(path=f"{shots}/reasoning-{width}-closed.png")

        pg.click('article[data-message-id="t1"] summary')
        assert pg.text_content(preview) == "Thought"
        assert pg.locator('article[data-message-id="t1"] .reasoning-trace li').count() == 2
        assert style(pg, 'article[data-message-id="t1"] .reasoning-trace', "overflowY") == "auto"

        pg.click('article[data-message-id="live"] summary')
        live = 'article[data-message-id="live"] .reasoning-preview'
        assert pg.text_content(live) == "Thinking"
        pg.evaluate("""()=>{thought.text+=' and its caller.';const t=current();const d=state.histories.get(state.selected);
          state.histories.set(state.selected,{...d,messages:transcript()});render();}""")
        pg.wait_for_function("()=>document.querySelector('article[data-message-id=\"live\"] .reasoning-trace')?.textContent.includes('its caller')")
        pg.wait_for_function("()=>document.querySelector('article[data-message-id=\"live\"] details').open")
        assert pg.text_content(live) == "Thinking"
        assert pg.locator(".agent-typing").count() == 1
        if shots: pg.screenshot(path=f"{shots}/reasoning-{width}-open.png")
        print("ok", width)
    browser.close()
