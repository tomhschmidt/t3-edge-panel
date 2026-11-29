"""WebKit check: the usage strip follows the selected thread's host."""
from pathlib import Path
import json
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
url = (here.parents[1] / 'ui' / 'index.html').as_uri()
fixture = r'''
const later = new Date(Date.now() + 3 * 3600000).toISOString();
const updated = new Date().toISOString();
const w = (label, usedPercent, extra = {}) => ({label, usedPercent, resetsAt: later, ...extra});
const mac = {
  codex: {windows: [w("5h", 10)], updatedAt: updated, source: "mac"},
  claude: {windows: [w("Weekly", 35)], updatedAt: updated, source: "mac"},
  gemini: {windows: [w("5h", 30)], updatedAt: updated, source: "mac"},
};
const laptop = {environmentId: "laptop", host: "MacBook", local: true, ...mac};
const usageLimits = {dashboard: laptop, environments: {laptop, mini: {
  environmentId: "mini", host: "Mac mini", local: false,
  codex: {windows: [w("5h", 60), w("Monthly credit limit", 95, {summary: false})], updatedAt: updated, source: "host"},
  claude: {windows: [], updatedAt: null, needsUsageAccess: true, source: "host"},
  gemini: {...mac.gemini, fallback: "unreported"},
}}};
const row = (id, environmentId, title) => ({id, title, environmentId, project: "Project", projectId: "p",
  modelLabel: "GPT", providerLabel: "Codex", providerDriver: "codex", state: "idle",
  projectIcon: {kind: "monogram", text: "P", color: "cyan"}});
const rows = [row("a", "laptop", "Laptop thread"), row("b", "mini", "Mini thread")];
const emit = detail => dispatchEvent(new CustomEvent("panel-native", {detail}));
Object.defineProperty(window, "webkit", {configurable: true, value: {messageHandlers: {panel: {postMessage(m) {
  if (m.op !== "rpc") return;
  const r = m.method === "snapshot" ? {environments: [{id: "laptop", name: "MacBook", online: true},
      {id: "mini", name: "Mac mini", online: true}], threads: rows,
      ...(m.args.includeUsageLimits ? {usageLimits} : {})}
    : m.method === "thread" ? {messages: [{id: "m", role: "user", text: "Hello"}], approvals: []} : {data: null};
  setTimeout(() => emit({type: "rpc", id: m.id, result: r}), 0);
}}}}});
'''


def test(browser, width, height):
    context = browser.new_context(viewport={'width': width, 'height': height})
    page = context.new_page()
    page.set_default_timeout(4500)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(script=fixture)
    page.goto(url)
    strip = page.locator('.quota-button')
    row = lambda text: page.locator('.thread-row').filter(has=page.get_by_text(text, exact=True))
    page.get_by_role('button', name='All threads', exact=True).click()
    row('Laptop thread').click()
    page.wait_for_function('document.querySelector(".quota-button")?.textContent.includes("90%")')
    assert strip.locator('.quota-host').inner_text() == 'Lowest quota remaining'
    assert strip.locator('.quota-cell strong').all_inner_texts() == ['90%', '65%', '70%']

    row('Mini thread').click()
    page.wait_for_function('document.querySelector(".quota-host")?.textContent.includes("Mac mini")')
    # The credit cap is shown in detail but does not set the lowest figure.
    assert strip.locator('.quota-cell strong').all_inner_texts() == ['40%', '—', '70%']
    label = strip.get_attribute('aria-label')
    assert 'Claude needs usage access' in label and 'Gemini 70% from this Mac' in label, label
    fits = strip.evaluate('e=>e.scrollWidth<=e.clientWidth+1')

    strip.click()
    dialog = page.locator('dialog.quota-dialog')
    assert dialog.locator('h2').inner_text() == 'Usage limits · Mac mini'
    text = dialog.inner_text()
    for expected in ['Monthly credit limit', '5% left', 'Allow usage access for Claude in T3 on Mac mini',
                     'Mac mini does not report Gemini limits. Showing this Mac’s account.', 'This Mac · Updated']:
        assert expected in text, (expected, text)
    assert 'This Mac · Updated' not in dialog.locator('.quota-provider').first.inner_text()
    page.get_by_role('button', name='Close', exact=True).click()

    row('Laptop thread').click()
    page.wait_for_function('document.querySelector(".quota-host")?.textContent === "Lowest quota remaining"')
    strip.click()
    assert dialog.locator('h2').inner_text() == 'Usage limits · MacBook'
    assert 'This Mac’s account' not in dialog.inner_text()
    page.get_by_role('button', name='Close', exact=True).click()
    fits = fits and page.locator('#app').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1')
    assert fits
    assert not errors, errors
    context.close()
    print(width, height, json.dumps({'strip follows host': True, 'fits': fits}), flush=True)


with sync_playwright() as p:
    browser = p.webkit.launch(headless=True)
    try:
        for size in [(2560, 720), (1280, 360)]:
            test(browser, *size)
    finally:
        browser.close()
