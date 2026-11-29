"""Usage-limit recovery card, run-error notice, Limited/Failed list states and the recovery snooze, in WebKit.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
import sys
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
const at=m=>new Date(Date.now()+m*60000).toISOString();
window.reset=at(150);
const failure=(extra={})=>({failed:true,limited:true,chatGpt:null,error:"You've hit your 5-hour limit · resets 7pm",
  errorClass:"usage_limit",runId:"r1",resetAt:reset,stoppedAt:at(-10),recovery:null,requestPending:false,unseen:true,...extra});
const row=(id,title,extra={})=>({id,environmentId:"mac",title,project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},providerLabel:"Claude",modelLabel:"Claude Sonnet",
  state:"idle",activeRunId:null,latestRunId:"r1",updatedAt:at(-10),settled:false,settledAt:null,
  snoozedUntil:null,snoozeWoken:false,snoozeBlocked:null,failure:null,...extra});
window.rows=[
  row("limit","Refactor billing service",{failure:failure()}),
  row("auto","Migrate search index",{failure:failure({recovery:{runId:"r1",resetAt:reset,autoResume:true,snooze:false}})}),
  row("nap","Port charts to canvas",{snoozedUntil:reset,failure:failure({recovery:{runId:"r1",resetAt:reset,autoResume:true,snooze:true}})}),
  row("noreset","Draft release notes",{failure:failure({resetAt:null})}),
  row("passed","Audit dependency licenses",{failure:failure({resetAt:at(-2)})}),
  row("boom","Rebuild preview images",{failure:failure({limited:false,errorClass:"provider_error",resetAt:null,
    error:'{"error":{"message":"Upstream provider returned 502 Bad Gateway"},"request_id":"req_7Hc2"}'})}),
  row("seen","Clean up feature flags",{failure:failure({limited:false,errorClass:"unknown",resetAt:null,unseen:false,error:"Process exited with code 1"})}),
  row("gpt","Tune retry backoff",{failure:failure({limited:false,errorClass:"provider_error",chatGpt:"usage"})}),
  row("gptw","Summarize incident",{failure:failure({chatGpt:"workspace",resetAt:null})}),
  row("kid","Subagent: check fixtures",{readOnly:true,parentThreadId:"limit",state:"finished",failure:failure()}),
  row("held","Settle migration plan",{settled:true,settledAt:at(-1),failure:failure()}),
  row("ok","Publish interface notes"),
];
window.calls=[];
window.natives=[];
window.reply=null;
window.failWith=null;
const history=[...Array(12)].map((_,i)=>({id:"m"+i,role:i%2?"assistant":"user",createdAt:at(-60+i),
  text:i%2?"Working through step "+i+". The billing service now reads rates from the shared table.":"Continue with step "+(i+1)+"."}));
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op==="link.open"||m.op==="clipboard.copy"){
    natives.push(m);
    if(m.op==="clipboard.copy")setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"clipboard",requestId:m.requestId,ok:true}})),30);
    return;
  }
  if(m.op!=="rpc")return;
  const id=m.args?.threadId, r=rows.find(r=>r.id===id);
  let result=null, error=null, delay=0;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread")result={messages:history,approvals:[],activeRunId:null};
  if(m.method==="limitRecovery.set"||m.method.startsWith("triage.")){
    calls.push({method:m.method,args:m.args});
    delay=150;
    if(failWith){error=failWith;failWith=null;}
    else if(reply)result=reply;
    else if(m.method==="limitRecovery.set"){
      const f=r.failure;
      f.recovery={runId:m.args.runId,resetAt:m.args.resetAt,autoResume:f.recovery?.autoResume??false,snooze:f.recovery?.snooze??false};
      if(m.args.autoResume!==undefined)f.recovery.autoResume=m.args.autoResume;
      if(m.args.snooze!==undefined){
        f.recovery.snooze=m.args.snooze;
        r.snoozedUntil=m.args.snooze?m.args.resetAt:null;
      }
      result={status:"updated"};
    } else result={status:"woken"};
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,
    ...(error?{error}:{result:structuredClone(result)})}})),delay);
}}}};
'''


def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title", arg=thread_id)


def stamp(pg, iso):
    return pg.evaluate("v=>new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(Date.parse(v))", iso)


def buttons(pg, selector="#limit-card"):
    return pg.evaluate("s=>[...document.querySelectorAll(s+' button')].map(b=>[b.textContent,b.disabled])", selector)


def rec_calls(pg):
    return pg.evaluate("calls.map(c=>[c.method,c.args])")


def chip(pg, thread_id):
    return pg.evaluate("id=>document.querySelector(`#threads .thread-row[data-thread-key='[\"mac\",\"${id}\"]'] .state`)?.textContent??null", thread_id)


def chip_color(pg, thread_id):
    return pg.evaluate("id=>getComputedStyle(document.querySelector(`#threads .thread-row[data-thread-key='[\"mac\",\"${id}\"]'] .state`)).color", thread_id)


def title_state(pg):
    return pg.locator(".title-card .title-status > .state").inner_text()


def wait_label(pg, text):
    pg.wait_for_function("t=>[...document.querySelectorAll('#limit-card button')].some(b=>b.textContent===t)", arg=text)


def fits(pg, width, height, selector):
    """The slot stays on screen, its buttons keep 44px targets, and the conversation keeps most of its height."""
    return pg.evaluate("""([s,w,h])=>{
      const bad=[], slot=document.querySelector(s), conv=document.querySelector('.conversation'), hist=document.getElementById('history');
      const r=slot.getBoundingClientRect(), c=conv.getBoundingClientRect();
      if(r.bottom>c.bottom+0.5||r.top<c.top||r.left<c.left||r.right>c.right+0.5)bad.push('slot outside conversation');
      if(r.bottom>h+0.5)bad.push('slot offscreen');
      // The conversation keeps at least 55% of its column.
      if(hist.clientHeight<0.55*c.height)bad.push('history '+hist.clientHeight+' of '+c.height);
      for(const b of slot.querySelectorAll('button')){
        const q=b.getBoundingClientRect();
        if(q.height<44)bad.push('short:'+b.textContent+':'+q.height);
        if(b.scrollWidth>b.clientWidth+1)bad.push('clipped:'+b.textContent);
        if(q.right>r.right+0.5||q.bottom>r.bottom+0.5)bad.push('outside:'+b.textContent);
      }
      return bad;
    }""", [selector, width, height])


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True, **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===12")
        card = pg.locator("#limit-card")
        notice = pg.locator("#limit-notice")
        reset = pg.evaluate("reset")
        when = stamp(pg, reset)

        # The list marks usage-limited threads Limited and unseen failures Failed, as T3 does.
        pg.locator(".filters .tab", has_text="All threads").click()
        assert chip(pg, "limit") == "Limited", chip(pg, "limit")
        assert chip(pg, "boom") == "Failed", chip(pg, "boom")
        assert chip(pg, "seen") == "Idle", "an opened failure reads as ready"
        assert chip(pg, "gpt") == "Failed", "T3's list marks only usage_limit as Limited"
        assert chip(pg, "ok") == "Idle"
        assert chip_color(pg, "limit") != chip_color(pg, "boom") != chip_color(pg, "ok")
        # A snooze held by recovery sits on the Snoozed shelf like any snooze.
        pg.locator(".shelf-toggle[data-shelf=snoozed]").click()
        assert chip(pg, "nap") == "Snoozed · 3h", chip(pg, "nap")
        if shots:
            pg.screenshot(path=f"{shots}/limit-list-{width}.png")
        pg.locator(".shelf-toggle[data-shelf=snoozed]").click()

        # Stopped on a usage limit: when it resets, Resume at reset and Snooze until reset.
        select(pg, "limit")
        card.wait_for()
        assert card.locator(".limit-text").inner_text() == f"Usage limit reached. Resets {when}.", card.inner_text()
        assert buttons(pg) == [["Resume at reset", False], ["Snooze until reset", False]], buttons(pg)
        assert title_state(pg) == "Limited"
        assert pg.locator("#limit-notice").count() == 0, "the card replaces the error notice"
        assert fits(pg, width, height, "#limit-card") == [], fits(pg, width, height, "#limit-card")
        # Latest stays clear of the card.
        pg.evaluate("document.getElementById('history').scrollTop=0;document.getElementById('history').onscroll?.()")
        jump = pg.locator("#jump-latest")
        jump.wait_for()
        assert jump.bounding_box()["y"] + jump.bounding_box()["height"] <= card.bounding_box()["y"] + 0.5
        if shots:
            pg.screenshot(path=f"{shots}/limit-card-{width}.png")
        jump.click()

        # Resume at reset schedules auto-resume for that run and reset.
        card.get_by_role("button", name="Resume at reset").click()
        wait_label(pg, "Cancel auto-resume")
        assert rec_calls(pg) == [["limitRecovery.set", {"environmentId": "mac", "threadId": "limit", "runId": "r1", "resetAt": reset, "autoResume": True}]], rec_calls(pg)
        assert card.locator(".limit-text").inner_text() == f"Usage limit reached. Resumes {when}."
        if shots:
            pg.screenshot(path=f"{shots}/limit-scheduled-{width}.png")

        # Snooze until reset parks the thread on the Snoozed shelf; the card owns that snooze.
        card.get_by_role("button", name="Snooze until reset").click()
        wait_label(pg, "Wake now")
        assert rec_calls(pg)[-1] == ["limitRecovery.set", {"environmentId": "mac", "threadId": "limit", "runId": "r1", "resetAt": reset, "snooze": True}]
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Snoozed · 3h'")
        assert pg.evaluate("PanelTriage.section(current())") == "snoozed"
        assert buttons(pg) == [["Cancel auto-resume", False], ["Wake now", False]], buttons(pg)
        # The Settle sheet wakes it through recovery, not as a plain user snooze.
        pg.locator("#triage-chip").click()
        sheet = pg.locator("#triage-sheet")
        sheet.wait_for()
        pg.wait_for_timeout(450)
        assert "wakes when its usage limit resets" in sheet.inner_text(), sheet.inner_text()
        if shots:
            pg.screenshot(path=f"{shots}/limit-snooze-sheet-{width}.png")
        sheet.get_by_role("button", name="Wake thread").click()
        wait_label(pg, "Snooze until reset")
        assert rec_calls(pg)[-1] == ["limitRecovery.set", {"environmentId": "mac", "threadId": "limit", "runId": "r1", "resetAt": reset, "snooze": False}], rec_calls(pg)
        assert not any(c[0] == "triage.unsnooze" for c in rec_calls(pg))
        pg.wait_for_function("document.querySelector('#notice').textContent==='Thread woken.'")
        pg.wait_for_function("document.querySelector('#triage-chip')?.textContent==='Settle'")
        # Cancel auto-resume.
        card.get_by_role("button", name="Cancel auto-resume").click()
        wait_label(pg, "Resume at reset")
        assert rec_calls(pg)[-1][1] == {"environmentId": "mac", "threadId": "limit", "runId": "r1", "resetAt": reset, "autoResume": False}
        assert len(rec_calls(pg)) == 4

        # Failures stay on the card: T3's reason, else the card's own message, else the connector's.
        pg.evaluate("reply={status:'rejected',error:'The provider limit changed before recovery could be configured.'}")
        card.get_by_role("button", name="Resume at reset").click()
        pg.wait_for_function("document.querySelector('#limit-card .limit-error')?.textContent==='The provider limit changed before recovery could be configured.'")
        assert buttons(pg)[0] == ["Resume at reset", False]
        assert fits(pg, width, height, "#limit-card") == [], fits(pg, width, height, "#limit-card")
        if shots:
            pg.evaluate("noticeNode.hidden=true")
            pg.screenshot(path=f"{shots}/limit-failure-{width}.png")
        pg.evaluate("reply={status:'rejected'}")
        card.get_by_role("button", name="Resume at reset").click()
        pg.wait_for_function("document.querySelector('#limit-card .limit-error')?.textContent==='Could not change limit recovery.'")
        pg.evaluate("reply=null;failWith='Thread is archived, deleted or no longer available.'")
        card.get_by_role("button", name="Snooze until reset").click()
        pg.wait_for_function("document.querySelector('#limit-card .limit-error')?.textContent==='Thread is archived, deleted or no longer available.'")
        # A successful change clears the message.
        card.get_by_role("button", name="Resume at reset").click()
        wait_label(pg, "Cancel auto-resume")
        assert pg.locator("#limit-card .limit-error").count() == 0

        # Already scheduled.
        select(pg, "auto")
        assert card.locator(".limit-text").inner_text() == f"Usage limit reached. Resumes {when}."
        assert buttons(pg) == [["Cancel auto-resume", False], ["Snooze until reset", False]]
        # Reset passed: Resume now; snoozing until a past reset is off.
        select(pg, "passed")
        past = stamp(pg, pg.evaluate("rows.find(r=>r.id==='passed').failure.resetAt"))
        assert card.locator(".limit-text").inner_text() == f"Usage limit reached. Reset {past}."
        assert buttons(pg) == [["Resume now", False], ["Snooze until reset", True]], buttons(pg)
        n = len(rec_calls(pg))
        card.get_by_role("button", name="Resume now").click()
        pg.wait_for_function("n=>calls.length>n", arg=n)
        assert rec_calls(pg)[-1][1]["autoResume"] is True
        # No reported reset: nothing to schedule.
        select(pg, "noreset")
        assert card.locator(".limit-text").inner_text() == "Usage limit reached. The provider did not report a reset time. Retry manually when your limit is available."
        assert buttons(pg) == []
        if shots:
            pg.screenshot(path=f"{shots}/limit-noreset-{width}.png")
        # Settled threads and subagents show the reason without recovery.
        select(pg, "held")
        assert card.is_visible() and buttons(pg) == []
        select(pg, "kid")
        assert card.locator(".limit-text").inner_text() == f"Usage limit reached. Resets {when}."
        assert buttons(pg) == []

        # ChatGPT limits, as OpenAI's guidelines specify.
        select(pg, "gpt")
        assert card.locator(".limit-title").inner_text() == "ChatGPT usage limit reached"
        assert card.locator(".limit-text").inner_text() == f"Resets {when}."
        assert buttons(pg) == [["Manage usage", False], ["Resume at reset", False], ["Snooze until reset", False]], buttons(pg)
        assert fits(pg, width, height, "#limit-card") == [], fits(pg, width, height, "#limit-card")
        if shots:
            pg.screenshot(path=f"{shots}/limit-chatgpt-{width}.png")
        card.get_by_role("link", name="Manage usage").click()
        assert pg.evaluate("natives.at(-1)") == {"op": "link.open", "url": "https://chatgpt.com/#settings/Usage"}
        select(pg, "gptw")
        assert card.locator(".limit-text").inner_text().startswith("You've reached your workspace's limit for using your ChatGPT plan in other apps.")
        card.get_by_role("button", name="Copy request for admin").click()
        pg.wait_for_function("document.querySelector('#limit-card .limit-text')?.textContent==='Request copied. Send it to your workspace admin.'")
        copied = pg.evaluate("natives.at(-1)")
        assert copied["op"] == "clipboard.copy" and copied["text"].startswith("I've reached the limit for using my ChatGPT plan in T3 Code.")

        # Any other run error: a quieter one-line notice, worded by its class.
        select(pg, "boom")
        notice.wait_for()
        assert card.count() == 0
        assert notice.locator(".limit-lead").inner_text() == "Error occurred"
        assert notice.locator(".limit-notice-text").inner_text() == "Error occurred Upstream provider returned 502 Bad Gateway"
        assert "error" in notice.get_attribute("class")
        assert title_state(pg) == "Failed"
        assert chip(pg, "boom") == "Idle", "the open thread's failure is being seen"
        assert fits(pg, width, height, "#limit-notice") == [], fits(pg, width, height, "#limit-notice")
        if shots:
            pg.screenshot(path=f"{shots}/limit-error-{width}.png")
        # Quieter than the card: one line, no taller than its buttons need.
        limit_height = pg.evaluate("document.querySelector('#limit-notice').getBoundingClientRect().height")
        assert limit_height <= (60 if width == 1280 else 90), limit_height
        notice.get_by_role("button", name="Show full error").click()
        assert '"request_id":"req_7Hc2"' in notice.locator(".limit-notice-text").inner_text()
        assert notice.get_by_role("button", name="Show less").get_attribute("aria-expanded") == "true"
        assert fits(pg, width, height, "#limit-notice") == [], fits(pg, width, height, "#limit-notice")
        if shots:
            pg.screenshot(path=f"{shots}/limit-error-open-{width}.png")
        notice.get_by_role("button", name="Dismiss error").click()
        assert notice.count() == 0
        # A short error has nothing more to show.
        select(pg, "seen")
        assert notice.locator(".limit-notice-text").inner_text() == "Error occurred Process exited with code 1"
        assert buttons(pg, "#limit-notice") == [["", False]]
        # A thread that never failed has neither.
        select(pg, "ok")
        assert card.count() == 0 and notice.count() == 0
        assert title_state(pg) == "Idle"
        assert pg.evaluate("document.querySelector('.conversation').classList.contains('has-limit-slot')") is False
        context.close()
        print(width, height, "passed limit recovery card, actions, failures, error notice, list states and snooze")
    browser.close()
sys.exit(0)
