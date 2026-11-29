"""Queued replies: list, touch-safe removal and edit through the review screen, in WebKit."""
from pathlib import Path
import json
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
bridge = r'''
const row={id:"thread",environmentId:"a",project:"Test",projectIcon:{kind:"emoji",emoji:"📎"},
  title:"Busy thread",state:"running",activeRunId:"current"};
window.queue=[
  {runId:"r1",messageId:"m1",text:"Queued in the browser",from:"user",editable:true,attachments:0},
  {runId:"r2",messageId:"edge-message-2",text:"Queued from the EDGE\nsecond line",from:"panel",editable:true,attachments:0},
  {runId:"r3",messageId:"m3",text:"Guest words",from:"guest",editable:false,attachments:0},
];
window.nextEdit=null;
window.calls=[];
localStorage.setItem('t3-edge.draft.'+JSON.stringify(["a","thread"]),JSON.stringify({text:"My other draft",clientId:"keep-me",uncertain:false}));
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push(m);
  let result={ok:true};
  if(m.method==="snapshot") result={threads:[row],environments:[{id:"a",name:"a",online:true}]};
  if(m.method==="thread") result={activeRunId:"current",canSteer:true,approvals:[],
    messages:[{id:"m0",role:"user",text:"Start the job",createdAt:"2026-11-28T15:00:00Z"},
      ...queue.map((q,i)=>({id:q.messageId,role:"user",text:q.text,queued:true,createdAt:"2026-11-28T15:0"+(i+1)+":00Z"}))],
    queued:queue.map((q,i)=>({...q,position:i+1,total:queue.length}))};
  if(m.method==="queued.cancel"){queue=queue.filter(q=>q.runId!==m.args.runId);result={status:"cancelled"};}
  if(m.method==="queued.edit"){
    if(nextEdit){result=nextEdit;nextEdit=null;queue=queue.filter(q=>q.runId!==m.args.runId);}
    else{queue.find(q=>q.runId===m.args.runId).text=m.args.text;result={status:"saved"};}
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),20);
}}}};
'''
draft_key = "t3-edge.draft." + json.dumps(["a", "thread"], separators=(",", ":"))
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
        def saved_draft():
            return json.loads(pg.evaluate("k=>localStorage.getItem(k)", draft_key))
        assert entry.get_attribute("aria-label") == "3 queued replies, not sent"
        assert entry.locator(".queued-count").inner_text() == "3"
        assert "Queued in the browser" in entry.inner_text()
        # The rail entry and the existing reply controls all fit on the EDGE.
        for name in ["Dictate reply", "Back to Vardek"]:
            box = pg.get_by_role("button", name=name).bounding_box()
            assert box and box["y"] >= 0 and box["y"] + box["height"] <= height + 0.5, (name, box)
        ebox = entry.bounding_box()
        assert ebox["height"] >= 44, ebox
        assert pg.locator(".queued-message").count() == 3
        assert pg.locator('[data-message-id="m1"] .label').inner_text().lower() == "you · queued, not sent"
        assert pg.locator('[data-message-id="m0"] .label').inner_text().lower() == "you"

        if os.getenv("PANEL_SHOTS"):
            pg.screenshot(path=os.path.join(os.environ["PANEL_SHOTS"], f"queued-live-{width}.png"))
        entry.tap()
        dialog = pg.get_by_role("dialog")
        assert "Queued reply 1 of 3 · not sent" in dialog.inner_text()
        assert "Queued in T3" in dialog.inner_text()
        assert pg.evaluate("document.activeElement.textContent") == "Back"
        dialog.get_by_role("button", name="Next queued reply").tap()
        dialog.get_by_role("button", name="Next queued reply").tap()
        assert "Guest words" in dialog.inner_text() and "Queued reply 3 of 3" in dialog.inner_text()
        assert dialog.get_by_role("button", name="Edit queued reply 3").is_disabled()
        assert "can be removed but not rewritten" in dialog.inner_text()
        dialog.get_by_role("button", name="Previous queued reply").tap()
        dialog.get_by_role("button", name="Previous queued reply").tap()
        # Removal takes two separate taps; Keep queued backs out.
        dialog.get_by_role("button", name="Remove queued reply 1 from queue").tap()
        assert "It will not be sent" in dialog.inner_text()
        if os.getenv("PANEL_SHOTS"):
            pg.screenshot(path=os.path.join(os.environ["PANEL_SHOTS"], f"queued-confirm-{width}.png"))
        dialog.get_by_role("button", name="Keep queued").tap()
        assert calls("queued.cancel") == []
        dialog.get_by_role("button", name="Remove queued reply 1 from queue").tap()
        dialog.get_by_role("button", name="Remove", exact=True).tap()
        dialog.wait_for(state="hidden")
        pg.wait_for_function("document.querySelector('.queued-count')?.textContent==='2'")
        assert calls("queued.cancel") == [{"environmentId": "a", "threadId": "thread", "runId": "r1", "messageId": "m1"}]
        assert "Removed from queue." in pg.locator("#notice").inner_text()
        assert pg.locator('[data-message-id="m1"]').count() == 0

        # Edit reuses the review screen and saves through queued.edit, never send.
        entry.tap()
        dialog.get_by_role("button", name="Edit queued reply 1").tap()
        pg.get_by_text("Edit queued reply").wait_for()
        field = pg.locator("#draft")
        assert field.input_value() == "Queued from the EDGE\nsecond line"
        assert pg.get_by_role("button", name="Steer current run").count() == 0
        assert pg.get_by_role("button", name="Queue reply").count() == 0
        for name in ["Save queued reply", "Discard changes", "Edit with keyboard", "Dictate more"]:
            box = pg.get_by_role("button", name=name).bounding_box()
            assert box and box["y"] + box["height"] <= height + 0.5, (name, box)
        if os.getenv("PANEL_SHOTS"):
            pg.screenshot(path=os.path.join(os.environ["PANEL_SHOTS"], f"queued-edit-{width}.png"))
        field.fill("Edited on the EDGE")
        pg.get_by_role("button", name="Save queued reply").tap()
        pg.wait_for_function("document.querySelector('.queued-entry')")
        edits = calls("queued.edit")
        assert len(edits) == 1 and edits[0]["runId"] == "r2" and edits[0]["text"] == "Edited on the EDGE", edits
        assert edits[0]["baseText"] == "Queued from the EDGE\nsecond line" and edits[0]["editId"]
        assert calls("send") == []
        assert "Queued reply updated." in pg.locator("#notice").inner_text()
        assert saved_draft()["text"] == "My other draft" and saved_draft()["clientId"] == "keep-me"
        pg.wait_for_function("document.querySelector('[data-message-id=\"edge-message-2\"]')?.textContent.includes('Edited on the EDGE')")
        assert pg.get_by_role("button", name="Review draft").is_visible()

        # Discard leaves both the queued reply and the saved draft untouched.
        entry.tap()
        dialog.get_by_role("button", name="Edit queued reply 1").tap()
        pg.locator("#draft").fill("Throw away")
        pg.get_by_role("button", name="Discard changes").tap()
        pg.get_by_role("button", name="Review draft").tap()
        assert pg.locator("#draft").input_value() == "My other draft"
        assert pg.get_by_role("button", name="Queue reply").is_visible()
        pg.get_by_role("button", name="Keep draft").tap()

        # A reply that starts before the save keeps the thread's own draft.
        entry.tap()
        dialog.get_by_role("button", name="Edit queued reply 1").tap()
        pg.locator("#draft").fill("Too late")
        pg.evaluate("nextEdit={status:'started',error:'This reply already started, so it can no longer be changed.'}")
        pg.get_by_role("button", name="Save queued reply").tap()
        pg.wait_for_function("document.querySelector('#notice').textContent.includes('already started')")
        assert "discarded" in pg.locator("#notice").inner_text()
        assert saved_draft()["text"] == "My other draft"
        assert calls("send") == []
        pg.wait_for_function("document.querySelector('.queued-count')?.textContent==='1'")
        context.close()
        print(width, height, "passed queued list, two-tap removal, review-screen edit, discard and already-started")
    browser.close()
