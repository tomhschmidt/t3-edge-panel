from pathlib import Path
import re,os,sys,json
here=Path(__file__).resolve().parent
from playwright.sync_api import sync_playwright, Locator
click_impl=Locator.click
def settled_click(self,*args,**kwargs):
    val=click_impl(self,*args,**kwargs)
    self.page.wait_for_timeout(115)
    return val
Locator.click=settled_click
url=(here.parents[1]/'ui'/'index.html').as_uri()
def test(browser,width,height):
    context=browser.new_context(viewport={'width':width,'height':height})
    page=context.new_page()
    page.set_default_timeout(4500)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.add_init_script(path=here/'fixture.js')
    page.goto(url)
    page.locator('#history table').wait_for(state='attached')
    def button(text):return page.get_by_role('button',name=text,exact=True)
    def row(text):return page.locator('.thread-row').filter(has=page.get_by_text(text,exact=True))
    def scroll(s):return page.locator(s).evaluate('e=>e.scrollTop')
    def gesture(s,up=True):
        b=page.locator(s).bounding_box()
        x=b['x']+.35*b['width']; y=b['y']+(.72 if up else .28)*b['height']
        page.mouse.move(x,y); page.mouse.down()
        page.mouse.move(x,y+(-.4 if up else .4)*b['height'],steps=8)
        page.mouse.up()
        page.wait_for_timeout(100)
    out={}
    assert page.locator('.thread-row').count()==2
    assert row("Laptop subagent").count()==1
    button("All threads").click()
    assert row("Laptop subagent").count()==0 and row("Detached mini subagent").count()==1
    page.get_by_role('button',name='Show 1 subagents for Parent on laptop').click()
    assert row("Laptop subagent").count()==1 and row("Nested subagent").count()==0
    page.get_by_role('button',name='Show 1 subagents for Laptop subagent').click()
    assert row("Nested subagent").count()==1
    row("Nested subagent").click()
    assert button("Open parent thread").count()==1 and button('Type reply').count()==0
    button('Open parent thread').click()
    assert page.locator('h1').inner_text()=='Laptop subagent'
    button('Open parent thread').click()
    assert page.locator('h1').inner_text()=='Parent on laptop'
    out['nested,detached,working groups']=True
    before=scroll('#threads');gesture('#threads');after=scroll('#threads')
    assert after-before>30 and page.locator('h1').inner_text()=='Parent on laptop',(before,after)
    before=scroll('#history');gesture('#history',False);after=scroll('#history')
    assert before-after>25,(before,after)
    assert button('Jump to latest message').is_visible()
    retained=page.locator('#history').evaluate('e=>{const a=[...e.querySelectorAll("article")].find(a=>a.getBoundingClientRect().bottom>e.getBoundingClientRect().top);return [a.dataset.messageId,a.getBoundingClientRect().top-e.getBoundingClientRect().top]}')
    page.evaluate('''async()=>{acceptMessages.unshift({id:"older",role:"user",text:"## Additional previous message"});acceptMessages.push({id:"next",role:"assistant",text:"New assistant response"});await refreshDetail(current())}''')
    shift=page.locator('[data-message-id="'+retained[0]+'"]').evaluate('e=>e.getBoundingClientRect().top-document.querySelector("#history").getBoundingClientRect().top')
    assert abs(shift-retained[1])<=3,(shift,retained)
    row('Parent on mini').click()
    row('Parent on laptop').click()
    restored=page.locator('[data-message-id="'+retained[0]+'"]').evaluate('e=>e.getBoundingClientRect().top-document.querySelector("#history").getBoundingClientRect().top')
    assert abs(restored-retained[1])<=3,(restored,retained)
    button('Jump to latest message').click()
    assert not button('Jump to latest message').is_visible()
    out['gestures, anchor, switch, Latest']=True
    root=page.locator('[data-message-id=md]')
    for q in ['h2','blockquote','ol','strong','em','code','table','li.md-task','pre']:
        assert root.locator(q).count()>0,q
    root.get_by_role('button',name='Copy code').click()
    root.get_by_role('button',name='Copied').wait_for()
    assert page.evaluate("acceptEvents.findLast(e=>e.op==='clipboard.copy').text")=='const x = "<&>";\n  stop();\n'
    root.get_by_role('link',name='Documentation').click()
    assert page.evaluate("acceptEvents.findLast(e=>e.op==='link.open').url")=='https://example.invalid/demo'
    out['markdown and code copy']=True
    assert page.locator('.title-project').inner_text()=='Pipeline Editor'
    assert 'OpenAI Codex' in page.locator('.title-model').inner_text()
    page.wait_for_function("document.querySelector('.title-model img')?.naturalWidth>0")
    bbox=page.locator('.title-project svg').evaluate('e=>{const b=e.getBBox();return[b.width,b.height]}')
    assert all(v>0 for v in bbox),bbox
    out['lucide rocket geometry']=bbox
    row('Parent on mini').click()
    assert '🍿' in page.locator('.title-project').inner_text()
    assert 'Claude Code' in page.locator('.title-model').inner_text()
    page.wait_for_function("document.querySelector('.title-model img')?.naturalWidth>0")
    button('Type reply').click()
    page.locator('#keyinput').fill('A fixture-only mini draft')
    button('Done').click()
    assert page.locator('#draft').input_value()=='A fixture-only mini draft'
    button('Keep draft').click()
    button('Drafts 1').click()
    assert page.locator('.thread-row').count()==1 and row('Parent on mini').count()==1
    row('Parent on mini').click()
    assert page.locator('#draft').input_value()=='A fixture-only mini draft'
    page.reload();button('Drafts 1').click()
    assert row('Parent on mini').count()==1
    row('Parent on mini').click()
    page.locator('#draft').fill('')
    button('Keep draft').click()
    assert button('Drafts 0').is_visible() and page.locator('.thread-row').count()==0
    button('All threads').click()
    assert page.locator('button.tab').count()==2
    out['drafts and separate same-ID environments']=True
    badOps=page.evaluate("acceptEvents.filter(e=>e.method==='send'||e.op.startsWith('dictation')).length")
    assert not badOps
    assert not errors, errors
    out['root viewport fits']=page.locator('#app').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1')
    assert out['root viewport fits']
    context.close()
    print(width,height,json.dumps(out),flush=True)
with sync_playwright() as p:
    kind=sys.argv[1]
    args=dict(headless=True)
    if kind=='chromium':args['executable_path']='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    b=getattr(p,kind).launch(**args)
    try:
        for w,h in [(2560,720),(1280,360)]:test(b,w,h)
    finally:b.close()
