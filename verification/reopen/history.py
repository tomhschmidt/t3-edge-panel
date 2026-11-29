"""Check long transcript rendering in isolated WebKit: python3 verification/reopen/history.py."""

from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = """
const fixtureRows = ['local','remote'].map(environmentId => ({environmentId,
    id:'shared',projectId:'test',project:'Example', title:environmentId+' fixture',state:'running'}));
const fixtureMessages = Array.from({length:900}, (_,i) => i%3 ? {
    id:'m'+i, role:'tool', title:'Command / fixture.py', status:'completed',
    createdAt:'2026-11-28T01:01:00Z', text:'Command output '+i
} : {id:'m'+i,role:'assistant',text:'## Step '+i+'\\n\\n- Inspect the branch\\n- Run the tests'});
window.fixtureMessages = fixtureMessages;
const environments = fixtureRows.map(r=>({id:r.environmentId,name:r.environmentId,online:true}));
window.webkit={messageHandlers:{panel:{postMessage(msg){
    if (msg.op !== 'rpc') return;
    const result = msg.method==='snapshot' ? {environments,threads:fixtureRows}
      : msg.method==='thread' ? {approvals:[], messages:msg.args.environmentId==='local'
        ? fixtureMessages : [{id:'m897',role:'user',text:'Remote text only'}]}
      : {};
    setTimeout(()=>dispatchEvent(new CustomEvent('panel-native',{detail:{type:'rpc',id:msg.id,result:structuredClone(result)}})), 0);
}}}};
"""
ANCHOR = """h=>{
    const top=h.getBoundingClientRect().top;
    const a=[...h.querySelectorAll('article')].find(a=>a.getBoundingClientRect().bottom>top);
    return [a.dataset.messageId,a.getBoundingClientRect().top-top];
}"""


def exercise(browser, size):
    ctx = browser.new_context(viewport=dict(zip(["width", "height"], size)), has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(script=FIXTURE)
    page.goto((ROOT / "ui/index.html").as_uri())
    history = page.locator("#history")
    articles = history.locator("article")
    expect(articles.last).to_have_attribute("data-message-id", "m899")
    assert articles.count() == 48
    expect(history.get_by_role("button", name="Earlier messages")).to_be_attached()
    elements = history.locator("*").count()

    # Capture identity and keep a real disclosure open through ordinary renders and polling.
    page.evaluate("""() => {
        const h=document.querySelector('#history'), a=h.querySelector('article');
        window.original={h,a,details:h.querySelector('details')};
        original.details.open=true;
    }""")
    times = page.evaluate("""async () => {
        const samples=[];
        for(let i=0; i<5; i++){const start=performance.now();render();samples.push(performance.now()-start)}
        await refreshDetail(current());
        return samples;
    }""")
    assert page.evaluate("""original.h===document.querySelector('#history') &&
        original.a===original.h.querySelector('article') && original.details.isConnected && original.details.open""")

    # Reading older pages must not mount the whole transcript, even after traversing its entire length.
    seen = set()
    earlier = history.get_by_role("button", name="Earlier messages", exact=True)
    newer = history.get_by_role("button", name="Newer messages", exact=True)
    while True:
        ids = articles.evaluate_all("rows=>rows.map(r=>r.dataset.messageId)")
        assert 0 < len(ids) <= 48
        seen.update(ids)
        if earlier.count() == 0:
            break
        earlier.tap()
        expect(articles.first).not_to_have_attribute("data-message-id", ids[0])
    assert seen == {f"m{i}" for i in range(900)}
    expect(articles.first).to_have_attribute("data-message-id", "m0")
    newer.tap()
    expect(articles.first).not_to_have_attribute("data-message-id", "m0")
    history.evaluate("e=>e.scrollTop=Math.floor((e.scrollHeight-e.clientHeight)/2)")
    anchor = history.evaluate(ANCHOR)
    page.evaluate("""async()=>{fixtureMessages.unshift({id:'prepend',role:'user',text:'Older item'});
        fixtureMessages.push({id:'append',role:'assistant',text:'Newest item'});await refreshDetail(current())}""")

    def check_anchor():
        marker = history.locator(f'[data-message-id="{anchor[0]}"]')
        offset = marker.evaluate(
            "e=>e.getBoundingClientRect().top-document.querySelector('#history').getBoundingClientRect().top"
        )
        assert abs(offset - anchor[1]) <= 2, (anchor, offset)

    check_anchor()
    page.locator(".thread-row").filter(has_text="remote fixture").tap()
    expect(history).to_contain_text("Remote text only")
    assert articles.count() == 1
    page.locator(".thread-row").filter(has_text="local fixture").tap()
    check_anchor()
    page.get_by_role("button", name="Jump to latest message").tap()
    expect(articles.last).to_have_attribute("data-message-id", "append")
    assert articles.count() == 48
    expect(page.get_by_role("button", name="Jump to latest message")).to_be_hidden()
    # Updating one message changes its rendered text without recreating its untouched neighbor.
    page.evaluate("""async()=>{window.neighbor=document.querySelector('#history article');
        window.neighborRemoved=false;
        const observer=new MutationObserver(changes => {
            for(const change of changes) if([...change.removedNodes].includes(neighbor)) window.neighborRemoved=true;
        });
        observer.observe(document.querySelector('#history'), {childList:true});
        fixtureMessages[fixtureMessages.length-1].text='Streaming edit';await refreshDetail(current())}""")
    expect(articles.last).to_contain_text("Streaming edit")
    assert page.evaluate("!neighborRemoved && neighbor===document.querySelector('#history article')")
    assert not errors, errors
    print(
        f"{size}: 900 events; {elements} mounted descendants, 48 articles, five rerenders {[round(t, 1) for t in times]} ms; passed paging, updates, retention and scope"
    )
    ctx.close()


def partial_pages(browser, size, count):
    ctx = browser.new_context(viewport=dict(zip(["width", "height"], size)), has_touch=True)
    page = ctx.new_page()
    page.add_init_script(script=FIXTURE.replace("length:900", f"length:{count}"))
    page.goto((ROOT / "ui/index.html").as_uri())
    history = page.locator("#history")
    articles = history.locator("article")
    earlier = history.get_by_role("button", name="Earlier messages", exact=True)
    newer = history.get_by_role("button", name="Newer messages", exact=True)

    def check_page(start, end, visible_id):
        expect(articles.first).to_have_attribute("data-message-id", f"m{start}")
        assert articles.evaluate_all("rows=>rows.map(r=>r.dataset.messageId)") == [
            f"m{i}" for i in range(start, end)
        ]
        assert history.locator(f'[data-message-id="m{visible_id}"]').evaluate("""a=>{
            const row = a.getBoundingClientRect(), viewport = a.parentElement.getBoundingClientRect();
            return row.top < viewport.bottom && row.bottom > viewport.top;
        }"""), f"m{visible_id} outside viewport"

    # For 49 and 97 messages the earliest page holds exactly one item.
    expect(articles.last).to_have_attribute("data-message-id", f"m{count - 1}")
    for end in range(count - 48, 0, -48):
        earlier.tap()
        check_page(max(0, end - 48), end, end - 1)
    before = history.evaluate(ANCHOR)
    page.evaluate("""async () => {fixtureMessages.push({
        id:'m'+fixtureMessages.length,role:'assistant',text:'New arrival'});
        await refreshDetail(current());}""")
    check_page(0, 1, 0)
    after = history.evaluate(ANCHOR)
    assert before[0] == after[0] and abs(before[1] - after[1]) <= 2, (before, after)
    for start in range(1, count, 48):
        newer.tap()
        check_page(start, start + 48, start)
    newer.tap()
    check_page(count, count + 1, count)
    page.evaluate("render()")
    check_page(count, count + 1, count)
    earlier.tap()
    check_page(count - 48, count, count - 1)
    print(
        f"{size}: {count} events passed adjacent Earlier/Newer pages, exposed boundary and append retention"
    )
    ctx.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.webkit.launch()
        try:
            for size in [(1280, 360), (2560, 720)]:
                exercise(browser, size)
                for count in (49, 97):
                    partial_pages(browser, size, count)
        finally:
            browser.close()
