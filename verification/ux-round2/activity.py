"""Exercise approvals and tool activity against an in-memory bridge in a clean browser."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
bridge = r'''
const rows = ["a","b"].map(environmentId=>({id:"thread",environmentId,project:"Test",
  projectIcon:{kind:"emoji",emoji:"📎"},title:environmentId==="a"?"First thread":"Second thread",state:"needs_input"}));
const options=[{id:"accept",label:"Allow once"},{id:"decline",label:"Deny"}];
window.pending=[{id:"a1",title:"Run checks",detail:"npm test",options},
 {id:"b2",title:"Read manifest",detail:"cat dist/manifest.json",options},
 {id:"special",title:"Custom prompt",detail:"Answer in T3",options:[]}];
window.calls=[];
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op==="clipboard.copy"){
    calls.push(m);
    dispatchEvent(new CustomEvent("panel-native",{detail:{type:"clipboard",requestId:m.requestId,ok:true}}));
    return;
  }
  if(m.op!=="rpc")return;
  calls.push(m);
  const e=m.args.environmentId;
  if(m.method==="toolDetail") {
    const eligible=calls.filter(c=>c.method==="toolDetail"&&c.args.environmentId===e);
    const error=eligible.length===1&&e==="a"?"Unable to read tool output":undefined;
    const result={text:e+" full stdout\n  preserve indent and end  \n"};
    setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,error,result}})),150);
    return;
  }
  let result=m.method==="snapshot"?{threads:rows,environments:rows.map(t=>({id:t.environmentId,name:t.environmentId,online:true}))}:
    m.method==="thread"?{messages:[
      {id:"c1",role:"user",text:"Tell me what changed"},
      {id:"t1",role:"tool",title:"Run tests",text:"full stdout\nsecond line",summary:"first diagnostic",status:"failed",createdAt:"2025-05-02T15:45:00Z"},
      {id:"t2",role:"tool",text:"Old tool\nold raw output"},
      {id:"deferred",role:"tool",title:"Long output",text:"only a preview",loadDetail:true,detailRevision:"r1"}],
      approvals: e==="b"?[pending.find(r=>r.id==="a1")]:pending}:{ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),m.method==="approval"?50:0);
}}}};
'''
with sync_playwright() as p:
    engine=os.getenv("PANEL_ENGINE","webkit")
    browser=getattr(p,engine).launch(headless=True,**({"executable_path":os.environ["PANEL_BROWSER"]} if engine=="chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width,height in [(2560,720),(1280,360)]:
        context=browser.new_context(viewport={"width":width,"height":height})
        pg=context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.locator(".approval-count").wait_for()
        assert pg.locator(".approval-count").inner_text()=="3"
        assert pg.get_by_text("Tell me what changed",exact=True).is_visible()
        tool=pg.locator('[data-message-id="t1"]')
        assert tool.locator("time").get_attribute("datetime")=="2025-05-02T15:45:00.000Z"
        assert tool.get_by_text("Failed",exact=True).is_visible()
        tool.locator("summary").click()
        assert "second line" in tool.locator("pre").inner_text()
        tool.get_by_role("button",name="Copy tool details").click()
        assert pg.evaluate("calls.find(c=>c.op==='clipboard.copy').text")=="full stdout\nsecond line"
        assert pg.locator('[data-message-id="t2"] summary').inner_text()=="Old tool"
        deferred=pg.locator('[data-message-id="deferred"]')
        assert pg.evaluate("calls.filter(c=>c.method==='toolDetail').length")==0
        deferred.locator("summary").click()
        deferred.get_by_text("Loading tool output…").wait_for()
        assert not deferred.get_by_role("button",name="Copy tool details").is_visible()
        deferred.get_by_role("button",name="Retry").click()
        deferred.get_by_role("button",name="Copy tool details").click()
        exact="a full stdout\n  preserve indent and end  \n"
        assert pg.evaluate("calls.filter(c=>c.op==='clipboard.copy').at(-1).text")==exact
        assert deferred.locator("pre").text_content()==exact
        assert pg.evaluate("calls.filter(c=>c.method==='toolDetail').at(-1).args")==dict(environmentId="a",threadId="thread",itemId="deferred")
        pg.evaluate("render()")
        deferred.locator("pre").wait_for()
        assert deferred.locator("pre").text_content()==exact
        assert pg.evaluate("calls.filter(c=>c.method==='toolDetail').length")==2
        def request(id):return pg.locator('[data-request-id="'+id+'"]')
        def decisions():return pg.evaluate("calls.filter(c=>c.method==='approval').map(c=>c.args)")
        request('b2').click();dialog=pg.get_by_role('dialog')
        assert dialog.is_visible() and "cat dist/manifest.json" in dialog.inner_text()
        assert pg.evaluate('document.activeElement.textContent')=="Back"
        assert decisions()==[]
        dialog.get_by_role('button',name='Previous request').click()
        assert "npm test" in dialog.inner_text()
        dialog.get_by_role('button',name='Next request').click()
        assert "cat dist/manifest.json" in dialog.inner_text()
        pg.evaluate("async()=>{pending.reverse();await refreshDetail(current())}")
        assert "Request 2 of 3" in dialog.inner_text()
        pg.evaluate("async()=>{pending.find(r=>r.id==='b2').detail='A changed command';await refreshDetail(current())}")
        dialog.wait_for(state="hidden")
        assert decisions()==[]
        assert pg.locator("#notice").inner_text()=="Read manifest is no longer current."
        request('special').click()
        assert dialog.get_by_role('button',name='Full workspace').is_visible()
        assert not dialog.get_by_role('button',name='Allow once').count()
        pg.keyboard.press('Escape')
        request('b2').click()
        deny=dialog.get_by_role('button',name='Deny')
        assert deny.locator('path').get_attribute('d')==pg.evaluate('paths.no')
        deny.dblclick(force=True)
        pg.wait_for_timeout(220)
        assert decisions()==[{"environmentId":"a","threadId":"thread","requestId":"b2","decision":"decline"}],decisions()
        assert request('b2').count()==0 and "Denied" in pg.locator('#notice').inner_text()
        assert pg.locator('.approval-count').inner_text()=="2"
        request('a1').click()
        pg.evaluate('()=>{selectThread(state.threads.find(t=>t.environmentId==="b"));}')
        dialog.wait_for(state='hidden')
        assert len(decisions())==1
        deferred.locator("summary").click()
        deferred.locator("pre").wait_for()
        assert deferred.locator("pre").text_content().startswith("b full stdout")
        request('a1').click()
        dialog.get_by_role('button',name='Allow once').click()
        pg.wait_for_timeout(150)
        assert decisions()[-1]=={"environmentId":"b","threadId":"thread","requestId":"a1","decision":"accept"}
        context.close()
        print(width,height,"passed approval inspection, stale identity, double-tap, next request, legacy and full tool output")
    browser.close()
