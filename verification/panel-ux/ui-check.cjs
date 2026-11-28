const assert = require("node:assert/strict");
const { chromium } = require(process.env.PANEL_PLAYWRIGHT);
const path = require("node:path");
const { pathToFileURL } = require("node:url");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.PANEL_BROWSER, headless:true});
  try {
    const page = await browser.newPage({viewport:{width:2560,height:720}});
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await page.addInitScript(()=>{
      window.events = [];
      const row = (id,title,extra={}) => ({
        id,title,environmentId:"a",project:"Workbench",projectId:"p",modelLabel:"GPT-6.2",providerLabel:"Codex",state:"idle",...extra
      });
      window.rows = [row("root","Improve the thread switcher"),row("child","Inspect the keyboard",{readOnly:true,parentThreadId:"root"}),
        row("child2","Check the scroll gesture",{readOnly:true,parentThreadId:"root"}),
        row("third","Review pending changes",{project:"App shell"}),
        ...Array.from({length:18},(_,i)=>row("f"+i,"Build task "+(i+1)))];
      window.messages = Array.from({length:16},(_,i)=>({id:"m"+i,role:i%3?"assistant":"user",
        text:i===15?"## Verification\n\nThe **EDGE panel** is ready.\n\n| Check | Result |\n|---|---|\n| Thread switching | Passed |\n\n```sh\nnpm test\n```":"### Pass "+i+"\n\nRead the latest agent response and review its changes before continuing.\n\n- Inspect the diff\n- Run the test suite"}));
      const emit=detail=>dispatchEvent(new CustomEvent("panel-native",{detail}));
      window.webkit={messageHandlers:{panel:{postMessage(m){
        if(m.op==="clipboard.copy"){events.push(m);return setTimeout(()=>emit({type:"clipboard",requestId:m.requestId,ok:true}),0);}
        if(m.op!=="rpc")return;
        const result=m.method==="snapshot"?{environments:[{id:"a",name:"MacBook",online:true}],threads:rows}
          :m.method==="thread"?{messages,approvals:[]}:null;
        setTimeout(()=>emit({type:"rpc",id:m.id,result}),0);
      }}}};
    });
    await page.goto(pathToFileURL(path.resolve(__dirname,"../../ui/index.html")).href);
    await page.waitForSelector("#history table");
    const count=await page.locator(".thread-row").count();
    assert.equal(count,20);
    const toggle=page.getByRole("button",{name:/Show 2 subagents/});
    await toggle.click();
    await page.waitForFunction(()=>document.querySelectorAll(".thread-row").length===22);
    const first=page.locator(".thread-row").first();
    await first.scrollIntoViewIfNeeded();
    await page.mouse.move(275,285); await page.mouse.down(); await page.mouse.move(272,175,{steps:10}); await page.mouse.up();
    await page.waitForTimeout(350);
    assert.ok(await page.locator("#threads").evaluate(e=>e.scrollTop>40),"thread drag scrolled");
    assert.equal(await page.evaluate(()=>current().id),"root");
    await page.evaluate(()=>{const h=document.querySelector("#history");h.scrollTop=190;h.dispatchEvent(new Event("scroll"));});
    assert.equal(await page.locator("#jump-latest").isVisible(),true);
    const oldTop=await page.locator("#history").evaluate(e=>e.scrollTop);
    await page.evaluate(async()=>{messages.push({id:"stream",role:"assistant",text:"Streaming update"});await refreshDetail(current());});
    assert.ok(Math.abs(await page.locator("#history").evaluate(e=>e.scrollTop)-oldTop)<5);
    await page.locator("#jump-latest").click();
    assert.equal(await page.locator("#jump-latest").isVisible(),false);
    await page.getByRole("button",{name:"Copy code",exact:true}).click();
    assert.ok(await page.evaluate(()=>events.some(m=>m.text.trim()==="npm test")));
    await page.evaluate(()=>{editDraft("Review the transcript before sending.");render();});
    await page.getByRole("button",{name:"Drafts 1"}).click();
    await page.waitForFunction(()=>document.querySelectorAll(".thread-row").length===1);
    await page.locator(".thread-row").click();
    assert.equal(await page.locator("#draft").inputValue(),"Review the transcript before sending.");
    await page.locator("#draft").fill(Array.from({length:100},(_,i)=> "Line "+i).join("\n"));
    await page.locator("#draft").evaluate(f=>{ f.setSelectionRange(123,145); f.scrollTop=510; window.originalEditor=f; });
    const pos=await page.locator("#draft").evaluate(f=>[f.scrollTop,f.selectionStart,f.selectionEnd]);
    await page.evaluate(()=>refreshReview());
    const after=await page.locator("#draft").evaluate(f=>[f.scrollTop,f.selectionStart,f.selectionEnd]);
    assert.deepEqual(after,pos);
    const box=await page.locator("#draft").boundingBox();
    await page.mouse.move(box.x+55,box.y+80);await page.mouse.down();
    await page.evaluate(()=>{window.originalEditor=document.getElementById("draft");refreshReview();});
    assert.equal(await page.evaluate(()=>originalEditor===document.getElementById("draft")),true);
    await page.mouse.up();
    await page.waitForFunction(()=>originalEditor!==document.getElementById("draft"));
    await page.locator("#draft").fill("Review the transcript before sending.");
    await page.reload();
    await page.waitForSelector("#history table");
    assert.equal(await page.getByRole("button",{name:"Drafts 1"}).count(),1);
    await page.locator("#history").evaluate(h=>{const c=h.querySelector("table");h.scrollTop+=c.getBoundingClientRect().top-h.getBoundingClientRect().top-165;});
    await page.screenshot({path:path.resolve(__dirname,"render.png")});
    assert.deepEqual(errors,[]);
    console.log("PASS grouped subagents, drag without accidental selection, Markdown table and code copy, reading position, Latest and draft recovery on reload.");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
