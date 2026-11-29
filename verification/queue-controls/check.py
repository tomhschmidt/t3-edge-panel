"""Queue controls: a paused queue after Stop, Resume queue, and Send now with a confirming tap, in WebKit."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
bridge = r'''
window.mode="stopped";
window.queue=[
  {runId:"r1",messageId:"m1",text:"Queued in the browser",from:"user",editable:true,attachments:0},
  {runId:"r2",messageId:"m2",text:"Second queued reply",from:"user",editable:true,attachments:0},
];
window.held=true;
window.failResume=null;
window.calls=[];
function activeRun(){return mode==="steer"?"live":null;}
function row(){return {id:"thread",environmentId:"a",project:"Test",projectIcon:{kind:"emoji",emoji:"📎"},
  title:"Stopped thread",state:mode==="steer"?"running":"idle",...(activeRun()?{activeRunId:activeRun()}:{})};}
function sendMode(){return mode==="steer"?"steer":mode==="nosteer"?null:"start";}
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push(m);
  let result={ok:true}, error=null;
  if(m.method==="snapshot") result={threads:[row()],environments:[{id:"a",name:"a",online:true}]};
  if(m.method==="thread") result={activeRunId:activeRun(),canSteer:mode==="steer",approvals:[],
    messages:[{id:"m0",role:"user",text:"Start the job",createdAt:"2026-11-28T15:00:00Z"},
      ...queue.map((q,i)=>({id:q.messageId,role:"user",text:q.text,queued:true,createdAt:"2026-11-28T15:0"+(i+1)+":00Z"}))],
    queued:queue.map((q,i)=>({...q,position:i+1,total:queue.length,held,sendMode:sendMode(),targetRunId:activeRun()}))};
  if(m.method==="queued.resume"){
    if(failResume){error=failResume;failResume=null;}
    else{held=false;result={status:"resumed"};}
  }
  if(m.method==="queued.sendNow"){
    queue=queue.filter(q=>q.runId!==m.args.runId);held=false;
    result={status:mode==="steer"?"steered":"sent"};
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,
    ...(error?{error}:{result:structuredClone(result)})}})),20);
}}}};
'''
shots = os.getenv("PANEL_SHOTS")
with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True, **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height}, has_touch=True)
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        entry = pg.locator(".queued-entry")
        entry.wait_for()

        def calls(method):
            return pg.evaluate("m=>calls.filter(c=>c.method===m).map(c=>c.args)", method)

        def fits(locator, name):
            box = locator.bounding_box()
            assert box and box["x"] >= 0 and box["y"] >= 0, (name, box)
            assert box["x"] + box["width"] <= width + 0.5 and box["y"] + box["height"] <= height + 0.5, (name, box)
            assert box["height"] >= 44 or width > 1280 or name == "dialog", (name, box)

        # After Stop, the rail entry says the queue is paused.
        assert entry.get_attribute("aria-label") == "2 queued replies, queue paused"
        assert "Queue paused" in entry.inner_text()
        assert "queued-held" in entry.get_attribute("class")
        if shots:
            pg.screenshot(path=os.path.join(shots, f"queue-paused-live-{width}.png"))

        entry.tap()
        dialog = pg.get_by_role("dialog")
        assert "Queue paused. Nothing starts until you resume it." in dialog.inner_text()
        resume = dialog.get_by_role("button", name="Resume queue")
        send = dialog.get_by_role("button", name="Send now, queued reply 1")
        for name, loc in [("dialog", dialog), ("Resume queue", resume), ("Send now", send),
                          ("Edit", dialog.get_by_role("button", name="Edit queued reply 1")),
                          ("Remove", dialog.get_by_role("button", name="Remove queued reply 1 from queue"))]:
            fits(loc, name)
        if shots:
            pg.screenshot(path=os.path.join(shots, f"queue-paused-dialog-{width}.png"))

        # Send now asks for a second tap; Keep queued backs out without a request.
        send.tap()
        assert "Start a turn with this reply now? The rest of the queue resumes after it." in dialog.inner_text()
        if shots:
            pg.screenshot(path=os.path.join(shots, f"queue-send-confirm-{width}.png"))
        dialog.get_by_role("button", name="Keep queued").tap()
        assert calls("queued.sendNow") == []

        # A refused resume shows T3's reason and keeps the queue paused.
        pg.evaluate("failResume='Could not resume queue. Continue the limited thread before resuming its queue.'")
        resume.tap()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Continue the limited thread')")
        pg.wait_for_function("document.querySelector('.queued-hold-text').textContent.startsWith('Queue paused')")
        assert resume.is_enabled()
        # Resume queue: one request for the thread; the paused state clears.
        resume.tap()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Queue resumed.')")
        assert calls("queued.resume") == [{"environmentId": "a", "threadId": "thread"}] * 2
        pg.wait_for_function("!document.querySelector('.queued-hold:not([hidden])')")
        dialog.get_by_role("button", name="Back").tap()
        dialog.wait_for(state="hidden")
        pg.wait_for_function("!document.querySelector('.queued-entry').textContent.includes('Queue paused')")
        assert entry.get_attribute("aria-label") == "2 queued replies, not sent"

        # With no active run, Send now starts a turn for that reply.
        entry.tap()
        dialog.get_by_role("button", name="Next queued reply").tap()
        dialog.get_by_role("button", name="Send now, queued reply 2").tap()
        assert "Start a turn with this reply now?" in dialog.inner_text()
        assert "resumes after it" not in dialog.inner_text()
        dialog.get_by_role("button", name="Send now", exact=True).tap()
        dialog.wait_for(state="hidden")
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Started a turn with the queued reply.')")
        assert calls("queued.sendNow") == [{"environmentId": "a", "threadId": "thread", "runId": "r2", "messageId": "m2", "expectedRunId": None}]
        pg.wait_for_function("document.querySelector('.queued-count')?.textContent==='1'")

        # While a steerable run is active, Send now steers into that run.
        pg.evaluate("mode='steer'; queue.push({runId:'r3',messageId:'m3',text:'Steer this in',from:'panel',editable:true,attachments:0})")
        pg.evaluate("refresh()")
        pg.wait_for_function("document.querySelector('.queued-count')?.textContent==='2'")
        assert pg.get_by_role("button", name="Stop agent").is_visible()
        entry.tap()
        dialog.get_by_role("button", name="Send now, queued reply 1").tap()
        assert "Send this reply into the current turn now?" in dialog.inner_text()
        dialog.get_by_role("button", name="Send now", exact=True).tap()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('Sent into the current turn.')")
        assert calls("queued.sendNow")[-1] == {"environmentId": "a", "threadId": "thread", "runId": "r1", "messageId": "m1", "expectedRunId": "live"}

        # A run that can't be steered offers no Send now.
        pg.evaluate("mode='nosteer'")
        pg.evaluate("refresh()")
        pg.wait_for_function("document.querySelector('.queued-count')?.textContent==='1'")
        entry.tap()
        assert dialog.get_by_role("button", name="Send now, queued reply 1").count() == 0
        dialog.get_by_role("button", name="Back").tap()
        dialog.wait_for(state="hidden")

        # The Stop confirmation points at Resume queue rather than Full workspace.
        pg.evaluate("mode='steer'")
        pg.evaluate("refresh()")
        pg.get_by_role("button", name="Stop agent").wait_for()
        pg.wait_for_timeout(450)
        pg.get_by_role("button", name="Stop agent").tap()
        stop = pg.locator("#stop-confirm")
        stop.wait_for()
        assert "Queued replies stay paused until you tap Resume queue" in stop.inner_text()
        assert "Full workspace" not in stop.inner_text()
        context.close()
        print(width, height, "passed paused queue, resume, refused resume, send-now start and steer, stop copy")
    browser.close()
