"""Changes view in WebKit against a mocked bridge: entry point, file list, diffs, states, scopes and live updates.

Set PANEL_SHOTS to a directory to save screenshots.
"""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

ui = Path(__file__).resolve().parents[2] / "ui/index.html"
shots = os.getenv("PANEL_SHOTS")
bridge = r'''
const row=(id,title,extra={})=>({id,environmentId:"mac",title,project:"Relay",projectId:"relay",
  projectIcon:{kind:"monogram",text:"RE",color:"green"},providerLabel:"OpenAI Codex",modelLabel:"GPT-6.2",
  state:"idle",activeRunId:null,updatedAt:new Date().toISOString(),...extra});
const rows=[row("work","Refactor the relay client"),row("plain","Answer a question"),
  row("broken","Investigate the flaky build"),row("empty","Revert the experiment")];
window.revision={work:"rev1",broken:"rev1",empty:"rev1"};
const summary=id=>revision[id]?{revision:revision[id],latestTurnCount:3,fileCount:7,additions:612,deletions:9,
  turns:[{turnCount:3,fileCount:1,additions:2,deletions:1},{turnCount:1,fileCount:6,additions:610,deletions:8}]}:null;
const count=(lines,skip)=>lines.filter(l=>l[0]!==skip&&l[0]!=="\\").length;
const hunk=(oldStart,newStart,lines,section="")=>({oldStart,oldLines:count(lines,"+"),newStart,newLines:count(lines,"-"),section,lines});
const plus=(n,label)=>Array.from({length:n},(_,i)=>"+"+label+" line "+(i+1));
const file=(path,status,hunks,extra={})=>{
  const all=hunks.flatMap(h=>h.lines);
  return {path,oldPath:null,status,additions:all.filter(l=>l[0]==="+").length,deletions:all.filter(l=>l[0]==="-").length,
    lineCount:all.length,charCount:all.join("").length,hunks,...extra};
};
const longLine="+  // "+"Retries back off exponentially so a flapping relay is not hammered. ".repeat(4);
const client=file("src/relay/client.ts","modified",[
  hunk(10,10,[" import { connect } from './socket';","-const retries = 3;","+const retries = 5;","+const backoff = 250;"," ",
    " export function open(url) {",longLine],"export class Client {"),
  hunk(120,122,[" }","-export default Client;","+export default Client;","\\ No newline at end of file"]),
]);
const schemaAll=plus(900,"schema");
window.fullSchema=file("src/generated/schema.ts","added",[hunk(0,1,schemaAll)]);
window.fullApi=file("src/api.ts","added",[hunk(0,1,plus(120,"api"))]);
const files=[
  client,
  file("docs/guide.md","added",[hunk(0,1,plus(40,"guide"))]),
  file("old/legacy.js","deleted",[hunk(1,0,["-module.exports = {};","-// legacy"])]),
  {path:"assets/logo.png",oldPath:null,status:"added",additions:0,deletions:0,binary:true,lineCount:0,charCount:0,hunks:[]},
  {path:"lib/moved.ts",oldPath:"src/moved.ts",status:"renamed",additions:0,deletions:0,lineCount:0,charCount:0,hunks:[]},
  file("data/fixtures.json","added",[hunk(0,1,plus(450,"fixture"))]),
  {...fullSchema,hunks:[hunk(0,1,schemaAll.slice(0,30))],cut:true},
  {...fullApi,hunks:[hunk(0,1,plus(30,"api"))],cut:true},
  {path:"vendor/bundle.js",oldPath:null,status:"modified",additions:1200,deletions:800,lineCount:2000,charCount:90000,withheld:true},
];
window.fullBundle=file("vendor/bundle.js","modified",[hunk(1,1,["-var a=1;","+var a=2;"])]);
const totals=list=>({fileCount:list.length,additions:list.reduce((n,f)=>n+f.additions,0),deletions:list.reduce((n,f)=>n+f.deletions,0)});
window.calls=[];
window.failures={broken:1};
window.webkit={messageHandlers:{panel:{postMessage(m){
  if(m.op!=="rpc")return;
  calls.push({method:m.method,args:m.args});
  const id=m.args?.threadId;
  let result=null,error=null,delay=20;
  if(m.method==="snapshot")result={environments:[{id:"mac",name:"MacBook",online:true}],threads:rows};
  if(m.method==="thread")result={messages:[{id:"u",role:"user",text:"Tidy up the relay client."},
    {id:"a",role:"assistant",text:"Done. I raised the retry count and documented it."}],approvals:[],questions:[],
    activeRunId:null,changes:summary(id),
    plan:id==="work"?{id:"p1",total:3,completed:1,hiddenSteps:0,steps:[{id:"a",status:"completed",text:"Read the client"},
      {id:"b",status:"running",text:"Raise the retry count"},{id:"c",status:"pending",text:"Document it"}]}:null};
  if(m.method==="changes"){
    delay=80;
    const {fromTurnCount:from,toTurnCount:to,path}=m.args;
    if(failures[id]>0){failures[id]--;error="Failed to load full thread diff.";}
    else if(path==="src/generated/schema.ts")result={fromTurnCount:from,toTurnCount:to,file:fullSchema};
    else if(path==="src/api.ts")result={fromTurnCount:from,toTurnCount:to,file:fullApi};
    else if(path==="vendor/bundle.js")result={fromTurnCount:from,toTurnCount:to,file:fullBundle};
    else{
      const list=id==="empty"?[]:from===2?[client]:files;
      result={fromTurnCount:from,toTurnCount:to,...totals(list),fileCount:id==="empty"?0:list.length,truncated:id==="work"&&from===0,files:list};
    }
  }
  setTimeout(()=>dispatchEvent(new CustomEvent("panel-native",{detail:{type:"rpc",id:m.id,...(error?{error}:{result:structuredClone(result)})}})),delay);
}}}};
'''


def select(pg, thread_id):
    pg.evaluate("id=>{selectThread(state.threads.find(t=>t.id===id));}", thread_id)
    pg.wait_for_function("id=>state.histories.get(state.selected)&&current().id===id&&document.querySelector('.title-card h1')?.textContent===current().title", arg=thread_id)


def changes_calls(pg):
    return pg.evaluate("calls.filter(c=>c.method==='changes').map(c=>[c.args.threadId,c.args.fromTurnCount,c.args.toTurnCount,c.args.path??null])")


def thread_calls(pg):
    return pg.evaluate("calls.filter(c=>c.method==='thread').length")


def fits(pg, selector):
    """Every button keeps its label, a 44px target and stays on screen."""
    return pg.evaluate("""s=>{
      const bad=[];
      for(const n of document.querySelectorAll(s)){
        const r=n.getBoundingClientRect();
        if(!r.width)continue;
        // Entries further down a scrolling list are reached by scrolling it.
        const box=n.parentElement.closest('.scroll')?.getBoundingClientRect();
        if(box&&(r.top<box.top-0.5||r.bottom>box.bottom+0.5))continue;
        if(r.height<44)bad.push('short:'+n.textContent+':'+r.height);
        if(r.bottom>innerHeight+0.5||r.right>innerWidth+0.5||r.left<-0.5||r.top<-0.5)bad.push('offscreen:'+n.textContent);
        if(n.scrollWidth>n.clientWidth+1)bad.push('clipped:'+n.textContent);
      }
      return bad;
    }""", selector)


def open_file(pg, path):
    pg.locator(f'.changes-file[data-path="{path}"]').click()
    pg.wait_for_function("p=>document.querySelector('.changes-file.selected')?.dataset.path===p", arg=path)


def rgb(pg, selector):
    return pg.evaluate("s=>getComputedStyle(document.querySelector(s)).backgroundColor.match(/[\\d.]+/g).slice(0,3).map(Number)", selector)


def shot(pg, name, width):
    if shots:
        pg.screenshot(path=f"{shots}/changes-{name}-{width}.png")


with sync_playwright() as p:
    engine = os.getenv("PANEL_ENGINE", "webkit")
    browser = getattr(p, engine).launch(headless=True, **({"executable_path": os.environ["PANEL_BROWSER"]} if engine == "chromium" and os.getenv("PANEL_BROWSER") else {}))
    for width, height in [(2560, 720), (1280, 360)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        pg = context.new_page()
        pg.set_default_timeout(5000)
        pg.add_init_script(script=bridge)
        pg.goto(ui.as_uri())
        pg.wait_for_function("state.threads.length===4")
        chip = pg.locator("#changes-chip")

        # Entry point: only a thread whose projection reports changed files gets one.
        select(pg, "plain")
        assert chip.count() == 0
        select(pg, "work")
        chip.wait_for()
        assert chip.inner_text().split() == ["CHANGES", "7", "files", "+612", "−9"], chip.inner_text()
        assert pg.locator(".title-line #changes-chip + #triage-chip").count() in (0, 1)
        assert fits(pg, "#changes-chip") == [], fits(pg, "#changes-chip")
        assert "Review changes, 7 files changed" in chip.get_attribute("aria-label")
        # Beside the Tasks chip and Settle, the title keeps room to read.
        assert pg.locator("#plan-chip").count() == 1
        assert pg.evaluate("document.querySelector('.title-line h1').getBoundingClientRect().width") > (180 if width == 1280 else 360)
        assert changes_calls(pg) == [], "the entry point needs no diff request"
        shot(pg, "entry", width)

        # Opening shows the whole thread first, with the file list and the first file's diff.
        chip.click()
        pg.locator(".changes-file").nth(8).wait_for()
        assert pg.evaluate("state.page") == "changes"
        assert changes_calls(pg) == [["work", 0, 3, None]]
        assert pg.locator(".changes-files .changes-file").count() == 9
        assert pg.locator(".changes-rail-head").first.inner_text().split() == ["CHANGES", "9", "files", "+2,714", "\u2212804"], pg.locator(".changes-rail-head").first.inner_text()
        assert pg.locator(".changes-file.selected").get_attribute("data-path") == "src/relay/client.ts"
        assert pg.locator(".changes-path").text_content() == "src/relay/client.ts"
        assert pg.locator(".changes-band").inner_text().startswith("PARTIAL DIFF")
        assert pg.locator('.changes-scope[data-range="all"]').get_attribute("aria-pressed") == "true"
        assert pg.locator(".changes-scope").all_inner_texts() == ["All turns\nTurns 1–3", "Turn 3\n1 file changed", "Turn 1\n6 files changed"], pg.locator(".changes-scope").all_inner_texts()
        # Add and remove lines are coloured and numbered from the hunk header.
        assert pg.locator(".changes-line.add").count() == 4 and pg.locator(".changes-line.del").count() == 2
        add, delete = rgb(pg, ".changes-line.add"), rgb(pg, ".changes-line.del")
        assert add[1] > add[0] and delete[0] > delete[1], (add, delete)
        nums = pg.evaluate("[...document.querySelectorAll('.changes-row')].slice(0,5).map(r=>[...r.querySelectorAll('.changes-num,.changes-sign')].map(n=>n.textContent))")
        assert nums == [["", "", ""], ["10", "10", ""], ["11", "", "-"], ["", "11", "+"], ["", "12", "+"]], nums
        assert pg.locator(".changes-hunk .changes-code").first.text_content() == "@@ -10,4 +10,6 @@ export class Client {"
        assert pg.locator(".changes-eof .changes-code").text_content() == "New file has no newline at end of file."
        # Legible on the strip: Menlo at 12px or more, and a useful number of lines in view.
        size = pg.evaluate("parseFloat(getComputedStyle(document.querySelector('.changes-code')).fontSize)")
        assert size >= 12, size
        visible = pg.evaluate("(()=>{const d=document.querySelector('#changes-diff');return d.clientHeight/document.querySelector('.changes-line').getBoundingClientRect().height})()")
        assert visible >= 9, visible
        assert fits(pg, ".changes-rail button, .changes-actions button") == [], fits(pg, ".changes-rail button, .changes-actions button")
        assert pg.evaluate("document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight")
        shot(pg, "diff", width)

        # Long lines scroll sideways while the line numbers stay put.
        diff = pg.locator("#changes-diff")
        assert pg.evaluate("(()=>{const d=document.querySelector('#changes-diff');return d.scrollWidth>d.clientWidth+20})()")
        pg.evaluate("document.querySelector('#changes-diff').scrollLeft=240")
        lefts = pg.evaluate("[document.querySelector('#changes-diff').getBoundingClientRect().left,document.querySelector('.changes-line .changes-gutter').getBoundingClientRect().left]")
        assert abs(lefts[0] - lefts[1]) < 2, lefts
        # Wrapping keeps everything in view instead.
        pg.get_by_role("button", name="Enable line wrapping").click()
        assert "wrap" in diff.get_attribute("class")
        assert pg.evaluate("(()=>{const d=document.querySelector('#changes-diff');return d.scrollWidth<=d.clientWidth+1})()")
        shot(pg, "wrap", width)
        pg.get_by_role("button", name="Disable line wrapping").click()
        assert "wrap" not in diff.get_attribute("class")

        # A one-finger drag (Vardek's mouse press, drag, release) scrolls the diff.
        open_file(pg, "docs/guide.md")
        assert pg.locator(".changes-kicker .changes-status").inner_text() == "Added"
        box = diff.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] - 10
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x, y - box["height"] / 2, steps=6); pg.mouse.up()
        assert pg.evaluate("document.querySelector('#changes-diff').scrollTop") > 20
        # The file list scrolls the same way at the small size.
        files_scroll = pg.evaluate("(()=>{const l=document.querySelector('#changes-files');return l.scrollHeight>l.clientHeight})()")
        if files_scroll:
            fl = pg.locator("#changes-files").bounding_box()
            fx, fy = fl["x"] + fl["width"] / 2, fl["y"] + fl["height"] - 10
            pg.mouse.move(fx, fy); pg.mouse.down(); pg.mouse.move(fx, fy - 80, steps=6); pg.mouse.up()
            assert pg.evaluate("document.querySelector('#changes-files').scrollTop") > 10

        # Deleted, binary, renamed-only files.
        open_file(pg, "old/legacy.js")
        assert pg.locator(".changes-line.del").count() == 2 and pg.locator(".changes-line.add").count() == 0
        assert pg.locator(".changes-kicker .changes-status").inner_text() == "Deleted"
        open_file(pg, "assets/logo.png")
        assert "Non-text file" in diff.inner_text() and "Diff preview is not available for this file format." in diff.inner_text()
        open_file(pg, "lib/moved.ts")
        assert diff.inner_text().strip() == "This file was renamed without modifications."
        assert pg.locator(".changes-path").text_content() == "src/moved.ts → lib/moved.ts"
        assert pg.locator('.changes-file[data-path="lib/moved.ts"] .changes-file-dir').inner_text() == "from src/moved.ts"

        # A large file waits for Load diff, as in T3.
        open_file(pg, "data/fixtures.json")
        assert "Large diffs are not rendered by default." in diff.inner_text()
        assert pg.locator(".changes-line").count() == 0
        pg.locator(".changes-load", has_text="Load diff").click()
        assert pg.locator(".changes-line.add").count() == 450
        assert changes_calls(pg) == [["work", 0, 3, None]], "a complete file renders without a request"

        # A large file the response shortened loads in full on its own.
        open_file(pg, "src/generated/schema.ts")
        assert "Large diffs are not rendered by default." in diff.inner_text()
        pg.locator(".changes-load", has_text="Load diff").click()
        pg.wait_for_function("document.querySelectorAll('.changes-line.add').length===900")
        assert "too large" not in diff.inner_text()
        assert changes_calls(pg)[-1] == ["work", 0, 3, "src/generated/schema.ts"]

        # A file cut by the response budget shows its start, then loads the rest.
        open_file(pg, "src/api.ts")
        assert pg.locator(".changes-line.add").count() == 30
        assert "This diff is too large to show in full." in diff.inner_text()
        pg.evaluate("document.querySelector('#changes-diff').scrollTop=1e6")
        shot(pg, "cut", width)
        pg.locator(".changes-load", has_text="Load diff").click()
        pg.wait_for_function("document.querySelectorAll('.changes-line.add').length===120")
        assert changes_calls(pg)[-1] == ["work", 0, 3, "src/api.ts"]

        # A file withheld by the response budget loads the same way.
        open_file(pg, "vendor/bundle.js")
        assert "Large diffs are not rendered by default." in diff.inner_text()
        assert pg.locator(".changes-line").count() == 0
        pg.locator(".changes-load", has_text="Load diff").click()
        pg.wait_for_function("document.querySelectorAll('.changes-line').length===2")
        assert changes_calls(pg)[-1] == ["work", 0, 3, "vendor/bundle.js"]

        # One turn: T3's range from the turn before it.
        pg.locator('.changes-scope[data-range="turn:3"]').click()
        pg.wait_for_function("document.querySelectorAll('.changes-file').length===1")
        assert changes_calls(pg)[-1] == ["work", 2, 3, None]
        assert pg.locator(".changes-band").count() == 0
        assert pg.locator('.changes-scope[data-range="turn:3"]').get_attribute("aria-pressed") == "true"
        shot(pg, "turn", width)
        # Back to the whole thread from memory.
        before = len(changes_calls(pg))
        pg.locator('.changes-scope[data-range="all"]').click()
        pg.wait_for_function("document.querySelectorAll('.changes-file').length===9")
        assert len(changes_calls(pg)) == before

        # Live updates: an unrelated refresh does not reload; a new diff summary does.
        threads = thread_calls(pg)
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))")
        pg.wait_for_function("n=>calls.filter(c=>c.method==='thread').length>n", arg=threads)
        pg.wait_for_timeout(250)
        assert len(changes_calls(pg)) == before
        pg.evaluate("revision.work='rev2'")
        pg.evaluate("dispatchEvent(new CustomEvent('panel-native',{detail:{type:'changed'}}))")
        pg.wait_for_function("n=>calls.filter(c=>c.method==='changes').length>n", arg=before)
        assert changes_calls(pg)[-1] == ["work", 0, 3, None]
        pg.wait_for_function("!document.querySelector('.changes-updating')")
        assert pg.locator(".changes-file").count() == 9

        # Back returns to the conversation.
        pg.get_by_role("button", name="Back to thread").click()
        assert pg.evaluate("state.page") == "live"
        pg.locator("#history").wait_for()
        assert chip.get_attribute("data-revision") == "rev2"
        assert chip.inner_text().split()[1] == "7", "a diff T3 cut short keeps the projection's counts"

        # A failed request shows T3's error and can be retried.
        select(pg, "broken")
        chip.click()
        pg.locator(".changes-message", has_text="Review unavailable").wait_for()
        assert "Failed to load full thread diff." in pg.locator(".changes-center").inner_text()
        shot(pg, "error", width)
        pg.get_by_role("button", name="Refresh diff").click()
        pg.locator(".changes-file").nth(8).wait_for()

        # Back in the thread, the entry shows the net counts All turns loaded (it was cut short for "work").
        pg.get_by_role("button", name="Back to thread").click()
        assert chip.inner_text().split() == ["CHANGES", "9", "files", "+2,714", "\u2212804"], chip.inner_text()

        # A selection whose changes net out.
        select(pg, "empty")
        chip.click()
        pg.locator(".changes-message", has_text="No net changes in this selection.").wait_for()
        assert pg.locator(".changes-file").count() == 0
        shot(pg, "empty", width)

        # While loading.
        pg.get_by_role("button", name="Back to thread").click()
        select(pg, "work")
        pg.evaluate("revision.work='rev3'")
        # A refresh already in flight would answer with the old revision.
        pg.wait_for_function("!state.fetching.has(state.selected)")
        pg.evaluate("refreshDetail(current())")
        pg.wait_for_function("document.querySelector('#changes-chip')?.dataset.revision==='rev3'")
        chip.click()
        pg.locator(".changes-message", has_text="Loading diff").wait_for()
        pg.locator(".changes-file").nth(8).wait_for()

        context.close()
        print(width, height, "passed entry point, file list, diffs, styling, scroll, wrap, binary, rename, large, cut, withheld, turns, live update, back, error, empty and loading")
    browser.close()
