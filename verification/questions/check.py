"""Answer agent questions against an in-memory bridge: choices, typed answers, review, stale and fallback requests."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SCREENSHOTS")
bridge = r'''
const rows=[{id:"thread",environmentId:"a",project:"Relay",projectIcon:{kind:"emoji",emoji:"📎"},title:"Ship the release",state:"needs_input"}];
window.questions=[
 {id:"ask",kind:"user_input",title:"Scope",answerable:true,mode:"live",dismissible:false,revision:"r1",questions:[
   {id:"scope",header:"Scope",question:"Which **packages** should I update?",multiSelect:true,allowCustomAnswer:true,required:null,options:[
     {value:"Web",label:"Web",description:"apps/web"},{value:"server-pkg",label:"Server",description:"apps/server"},
     {value:"Mobile",label:"Mobile"},{value:"Docs",label:"Docs"}]},
   {id:"plan",header:"Plan",question:"How should I proceed?",multiSelect:false,allowCustomAnswer:true,required:null,options:[
     {value:"Fast",label:"Fast",description:"Skip slow checks",preview:"npm test -- --fast"},{value:"Careful",label:"Careful"}]}]},
 {id:"later",kind:"user_input",title:"Notes",answerable:true,mode:"message",dismissible:true,revision:"m1",questions:[
   {id:"note",header:"Notes",question:"Anything else?",multiSelect:false,allowCustomAnswer:true,required:false,options:[]}]},
 {id:"odd",kind:"user_input",title:"Agent question",answerable:false,mode:"live",dismissible:false,revision:"x1",questions:[],
   detail:"This question has content the panel can’t show. Answer it in Full workspace."}];
window.calls=[];
window.webkit={messageHandlers:{panel:{postMessage(m){
  calls.push(m);
  if(m.op!=="rpc")return;
  let result;
  if(m.method==="snapshot") result={threads:rows,environments:[{id:"a",name:"MacBook",online:true}]};
  else if(m.method==="thread") result={messages:[{id:"m1",role:"assistant",text:"I have a question before I continue."}],approvals:[],questions};
  else if(m.method==="answerQuestion"||m.method==="dismissQuestion"){
    questions=questions.filter(q=>q.id!==m.args.requestId);
    result={status:"confirmed"};
  } else result={ok:true};
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,result:structuredClone(result)}})),20);
}}}};
'''

def no_overflow(pg):
    assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight")
    for selector in ["#question-next", "#question-send", ".question-footer button"]:
        node = pg.locator(selector)
        if node.count():
            box = node.first.bounding_box()
            assert box["y"] + box["height"] <= pg.viewport_size["height"] + 1, selector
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
        sent = lambda: pg.evaluate("calls.filter(c=>c.method==='answerQuestion'||c.method==='dismissQuestion').map(c=>({method:c.method,...c.args}))")
        entry = lambda id: pg.locator('[data-question-id="' + id + '"]')
        entry("ask").wait_for()
        assert pg.locator(".question-rail-head .approval-count").inner_text() == "3"
        assert pg.get_by_role("button", name="Dictate reply").count() == 0
        assert "2 questions · Which packages should" in entry("ask").inner_text()
        if shots: pg.screenshot(path=f"{shots}/questions-rail-{width}.png")

        entry("ask").click()
        pg.locator(".question-center h1").wait_for()
        assert pg.locator(".question-center h1").inner_text() == "Scope"
        assert "Choose any that apply" in pg.locator(".question-kicker").inner_text()
        assert pg.locator(".question-text strong").inner_text() == "packages"
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/questions-choose-{width}.png")
        assert pg.locator("#question-next").is_enabled()  # an empty multi-select answers "none of these"
        option = lambda name: pg.locator(".question-option", has_text=name)
        option("Server").click(); option("Web").click(); option("Mobile").click(); option("Mobile").click()
        assert option("Server").get_attribute("aria-pressed") == "true"
        assert option("Mobile").get_attribute("aria-pressed") == "false"
        pg.locator("#question-next").click()
        assert pg.locator(".question-center h1").inner_text() == "Plan"
        assert "npm test -- --fast" in pg.locator(".question-preview").inner_text()
        assert not pg.locator("#question-next").is_enabled()

        # Typed text replaces a single choice, as in T3.
        option("Careful").click()
        pg.wait_for_timeout(50)
        pg.get_by_role("button", name="Keyboard").click()
        pg.locator("#keyinput").wait_for()
        for key in ["h", "i"]: pg.locator(".key", has_text=key).first.click()
        pg.get_by_role("button", name="Done").click()
        assert "hi" in pg.locator(".question-custom").inner_text()
        assert option("Careful").get_attribute("aria-pressed") == "false"
        pg.get_by_role("button", name="Edit your answer: hi").wait_for()

        # A single choice advances to review on its own.
        option("Fast").click()
        pg.locator("#question-send").wait_for()
        review = pg.locator(".question-review").inner_text()
        assert "Server, Web" in review and "Fast" in review and "**" not in review, review
        no_overflow(pg)
        if shots: pg.screenshot(path=f"{shots}/questions-review-{width}.png")
        assert sent() == []

        # Editing from review returns to the question with its answers intact.
        pg.locator(".question-review-row", has_text="Plan").click()
        assert option("Fast").get_attribute("aria-pressed") == "true"
        pg.locator(".question-step", has_text="Review").click()
        pg.locator("#question-send").dblclick(force=True)
        pg.wait_for_timeout(250)
        assert sent() == [{"method": "answerQuestion", "environmentId": "a", "threadId": "thread", "requestId": "ask",
                           "expectedRevision": "r1", "answers": {"scope": ["server-pkg", "Web"], "plan": "Fast"}}], sent()
        assert "Answer sent · Scope. Next: Notes" in pg.locator("#notice").inner_text()
        assert entry("ask").count() == 0 and pg.locator(".question-rail-head .approval-count").inner_text() == "2"

        # A request that changes while open is reviewed again; one answered elsewhere closes.
        entry("later").click()
        assert "Optional" in pg.locator(".question-kicker").inner_text()
        pg.evaluate("async()=>{questions.find(q=>q.id==='later').revision='m2';await refreshDetail(current())}")
        pg.wait_for_timeout(50)
        assert "The question changed" in pg.locator("#notice").inner_text()
        # A background refresh may already be in flight with the old list; refresh until it lands.
        pg.evaluate("async()=>{questions=questions.filter(q=>q.id!=='later');for(let i=0;i<40&&state.page==='question';i++){await refreshDetail(current());await new Promise(r=>setTimeout(r,50))}}")
        entry("odd").wait_for()
        assert "Notes was answered or closed." in pg.locator("#notice").inner_text()

        # Content the panel can't show opens Full workspace instead.
        entry("odd").click()
        assert "can’t show" in pg.locator(".question-fallback").inner_text()
        assert pg.locator(".question-option").count() == 0 and pg.locator("#question-send").count() == 0
        pg.locator(".question-actions .action", has_text="Full workspace").click()
        assert pg.evaluate("calls.some(c=>c.op==='workspace.open'&&c.threadId==='thread')")
        pg.get_by_role("button", name="Back to thread").click()
        assert pg.locator("#history").is_visible()

        # Message-mode questions can be dismissed after confirming.
        pg.evaluate("async()=>{questions.push({id:'later',kind:'user_input',title:'Notes',answerable:true,mode:'message',dismissible:true,revision:'m3',questions:[{id:'note',header:'Notes',question:'Anything else?',multiSelect:false,allowCustomAnswer:true,required:null,options:[]}]});await refreshDetail(current())}")
        entry("later").click()
        assert not pg.locator("#question-next").is_enabled()
        pg.get_by_role("button", name="Dismiss question").click()
        pg.get_by_role("dialog").get_by_role("button", name="Dismiss question").click()
        pg.wait_for_timeout(250)
        assert sent()[-1] == {"method": "dismissQuestion", "environmentId": "a", "threadId": "thread", "requestId": "later", "expectedRevision": "m3"}
        assert "Dismissed · Notes" in pg.locator("#notice").inner_text()
        context.close()
        print(width, height, "passed question choices, typed answer, review, send, stale, fallback and dismiss")
    browser.close()
