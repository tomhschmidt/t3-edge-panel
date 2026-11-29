"""Unread dots appear from T3's read state, clear when opened, and send visits, in WebKit."""
from pathlib import Path
import os
from playwright.sync_api import expect, sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
bridge = r'''
const at = minutes => new Date(Date.UTC(2026,10,28,12,minutes)).toISOString();
const row = (id,title,project,state,extra={}) => ({environmentId:"local",id,title,project,projectId:project.toLowerCase(),state,
  updatedAt:at(0),unread:false,providerDriver:"codex",modelLabel:"GPT-6.2",providerLabel:"OpenAI Codex",
  projectIcon:{kind:"monogram",text:project.slice(0,2).toUpperCase(),color:"green"},...extra});
window.rows = [
  row("busy","Trace navigation latency","Relay","running",{updatedAt:at(9),activeRunId:"run"}),
  row("done","Verify release candidate","Relay","idle",{updatedAt:at(8),unread:true}),
  row("quiet","Publish interface notes","Docs","idle",{updatedAt:at(7)}),
  row("parent","Coordinate the audit","Relay","idle",{updatedAt:at(6)}),
  row("agent","Audit access tokens","Relay","idle",{updatedAt:at(5),unread:true,readOnly:true,parentThreadId:"parent"}),
  row("ask","Choose the rollout window","Docs","needs_input",{updatedAt:at(4)}),
];
window.calls=[];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push(m);
  const result=m.method==="snapshot"?{environments:[{id:"local",name:"MacBook",online:true}],threads:rows}:
    m.method==="thread"?{messages:[{id:"m-"+m.args.threadId,role:"assistant",text:"Notes for "+m.args.threadId}],approvals:[]}:
    m.method==="visit"?{status:"sent"}:{ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),0);
}}}};
'''

with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True)
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        visits = lambda: pg.evaluate("calls.filter(c=>c.method==='visit').map(c=>c.args)")
        rowFor = lambda id: pg.locator(f'.thread-row[data-thread-key=\'["local","{id}"]\']')
        changed = lambda: pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))")

        # The working thread restores first and is visited as an open.
        expect(pg.locator(".thread-row.selected")).to_have_attribute("data-thread-key", '["local","busy"]')
        pg.wait_for_function("calls.some(c=>c.method==='visit')")
        first = visits()[0]
        assert first["threadId"] == "busy" and first["opened"] is True and first["openId"], first

        pg.get_by_role("button", name="All threads").click()
        done = rowFor("done")
        expect(done).to_have_class("thread-row unread")
        expect(done.locator(".state.done")).to_have_text("Done")
        assert pg.locator(".thread-row.unread").count() == 1, "only the unread root shows before expanding"
        style = done.locator(".thread-name").evaluate(
            "n=>{const s=getComputedStyle(n,'::before');return [s.content,s.backgroundColor,parseFloat(s.width)]}")
        assert style[0] != "none" and style[1] == "rgb(158, 206, 106)" and style[2] > 2, style
        quiet = rowFor("quiet")
        assert "unread" not in quiet.get_attribute("class")
        assert abs(done.bounding_box()["height"] - quiet.bounding_box()["height"]) < 0.5, "unread rows keep list density"
        name = done.locator(".thread-name").bounding_box()
        assert name["x"] + name["width"] <= done.bounding_box()["x"] + done.bounding_box()["width"] + 0.5

        # Subagent grouping is intact and an unread agent shows its own dot when expanded.
        pg.get_by_role("button", name="Show 1 subagents for Coordinate the audit").click()
        agent = rowFor("agent")
        expect(agent).to_have_class("thread-row unread child-thread")
        assert "unread" not in rowFor("parent").get_attribute("class")

        # Projects view keeps the marker.
        pg.locator(".project-picker").click()
        pg.locator(".project-option", has_text="Relay").click()
        expect(rowFor("done")).to_have_class("thread-row unread")
        expect(rowFor("quiet")).to_have_count(0)
        pg.get_by_role("button", name="Clear project filter").click()

        # Needs input view lists only threads waiting on a reply, without the Done marker.
        pg.locator(".attention").click()
        expect(rowFor("ask")).to_be_visible()
        assert pg.locator(".thread-row.unread").count() == 0
        pg.get_by_role("button", name="All threads").click()

        # Opening clears the dot at once, before T3 echoes the watermark, and sends one open.
        before = len(visits())
        rowFor("done").click()
        assert "unread" not in rowFor("done").get_attribute("class")
        pg.wait_for_function(f"calls.filter(c=>c.method==='visit').length>{before}")
        opened = visits()[before]
        assert opened["threadId"] == "done" and opened["opened"] is True, opened
        # Switching away keeps it read while T3 still reports the old watermark.
        rowFor("quiet").click()
        changed()
        pg.wait_for_timeout(500)
        assert "unread" not in rowFor("done").get_attribute("class")
        # A new completion on a thread that is not on screen marks it again.
        pg.evaluate("rows.find(r=>r.id==='done').updatedAt=new Date(Date.UTC(2026,10,28,12,30)).toISOString()")
        changed()
        expect(rowFor("done")).to_have_class("thread-row unread")
        # New activity on the thread being read is visited without another open.
        pg.evaluate("Object.assign(rows.find(r=>r.id==='quiet'),{updatedAt:new Date(Date.UTC(2026,10,28,12,31)).toISOString(),unread:true})")
        before = len(visits())
        changed()
        pg.wait_for_function(f"calls.filter(c=>c.method==='visit').length>{before}")
        follow = visits()[before]
        assert follow == {"environmentId": "local", "threadId": "quiet"}, follow
        assert "unread" not in rowFor("quiet").get_attribute("class")

        # Opening a subagent records a visit for it too.
        show = pg.get_by_role("button", name="Show 1 subagents for Coordinate the audit")
        if show.count():
            show.click()
        rowFor("agent").click()
        pg.wait_for_function("calls.filter(c=>c.method==='visit').some(a=>a.args.threadId==='agent'&&a.args.opened)")
        assert "unread" not in rowFor("agent").get_attribute("class")

        # Leaving the panel stops visits.
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'hidden'}}))")
        pg.wait_for_function("calls.filter(c=>c.method==='visit').at(-1).args.viewing===false")
        context.close()
        print(width, height, "passed unread dot, Done label, density, subagents, projects, needs input, open, revisit and stop")
    browser.close()
