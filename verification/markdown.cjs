// Run with the same PANEL_PLAYWRIGHT and PANEL_BROWSER environment as ui-regression.cjs.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.PANEL_PLAYWRIGHT || "playwright-core");
const ui = path.resolve(__dirname, "../ui");

(async function test() {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PANEL_BROWSER
      ? { executablePath: process.env.PANEL_BROWSER }
      : {}),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 2560, height: 720 },
    });
    const errors = [],
      requests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (req) => requests.push(req.url()));
    await page.route("https://panel.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<main id="app"><section></section><section class="cell conversation"><div class="inset stream scroll"><article class="msg"><span class="label agent">Agent</span><div id="message"></div></article></div></section><section></section></main>',
      }),
    );
    await page.goto("https://panel.test/");
    await page.addStyleTag({ path: path.join(ui, "panel.css") });
    await page.addStyleTag({ path: path.join(ui, "markdown.css") });
    await page.addScriptTag({
      path: path.join(ui, "vendor/markdown-it.min.js"),
    });
    await page.addScriptTag({ path: path.join(ui, "markdown.js") });
    await page.evaluate(() => {
      window.capture = [];
      window.webkit = {
        messageHandlers: {
          panel: {
            postMessage(m) {
              capture.push(m);
              if (m.op === "clipboard.copy")
                queueMicrotask(() =>
                  window.dispatchEvent(
                    new CustomEvent("panel-native", {
                      detail: {
                        type: "clipboard",
                        requestId: m.requestId,
                        ok: !window.denyCopy,
                      },
                    }),
                  ),
                );
            },
          },
        },
      };
    });
    const fence = "const id = 'thread';\n  return id;\n";
    const md = [
      "# Working set",
      "",
      "Review **important** *changes* and ~~old work~~. Use `t3`.",
      "",
      "> A quote",
      "",
      "3. Third",
      "4. Fourth",
      "",
      "- [x] Done",
      "  - [ ] Nested",
      "",
      "| File | State |",
      "|:---|---:|",
      "| cli.js | Pass |",
      "",
      "[Documentation](https://example.test/help) · [Go to heading](#working-set)",
      "![Screenshot](https://blocked.test/private.png)",
      "",
      "<aside>raw tag remains text</aside>",
      "",
      "```js",
      fence.trimEnd(),
      "```",
      "",
      "```",
      "z".repeat(500),
      "```",
    ].join("\n");
    const render = (text) =>
      page.evaluate(
        (value) =>
          document
            .querySelector("#message")
            .replaceChildren(window.panelMarkdown.render(value)),
        text,
      );
    await render(md);
    assert.equal(await page.locator("h1").innerText(), "Working set");
    assert.equal(await page.locator("strong").innerText(), "important");
    assert.equal(await page.locator("em").innerText(), "changes");
    assert.equal(await page.locator("s,del").innerText(), "old work");
    assert.equal(await page.locator("ol").getAttribute("start"), "3");
    assert.equal(await page.locator("blockquote").innerText(), "A quote");
    assert.equal(await page.locator("li.md-task li.md-task").count(), 1);
    assert.deepEqual(
      await page
        .locator(".md-task-box")
        .evaluateAll((boxes) => boxes.map((b) => b.getAttribute("aria-label"))),
      ["Completed", "Incomplete"],
    );
    assert.equal(await page.locator("td").last().innerText(), "Pass");
    assert.equal(await page.locator("aside,img,iframe").count(), 0);
    assert.ok(
      (await page.locator("#message").innerText()).includes(
        "<aside>raw tag remains text</aside>",
      ),
    );
    await page
      .getByRole("link", { name: "Documentation", exact: true })
      .click();
    assert.equal(await page.evaluate(() => capture.at(-1).op), "link.open");
    assert.equal(
      await page.evaluate(() => capture.at(-1).url),
      "https://example.test/help",
    );
    await page.locator(".md-copy").first().click();
    assert.equal(await page.locator(".md-copy").first().innerText(), "Copied");
    assert.equal(await page.evaluate(() => capture.at(-1).text), fence);
    await page.evaluate(() => (window.denyCopy = true));
    await page.locator(".md-copy").last().click();
    assert.equal(
      await page.locator(".md-copy").last().innerText(),
      "Copy failed",
    );
    console.log(
      "PASS headings, emphasis, tasks, lists, quotes, tables, inert HTML, native link and exact code copy",
    );
    for (const [width, height] of [
      [2560, 720],
      [1280, 360],
    ]) {
      await page.setViewportSize({ width, height });
      assert.equal(
        await page
          .locator("pre")
          .last()
          .evaluate((p) => p.scrollWidth > p.clientWidth),
        true,
      );
      assert.ok(
        await page
          .locator("#app")
          .evaluate((p) => p.scrollWidth <= p.clientWidth + 1),
      );
    }
    await render("Partial\n\n```js\n  const");
    assert.equal(
      (await page.locator("pre code").textContent()).trimEnd(),
      "  const",
    );
    await render("Partial\n\n```js\n  const x = 2;\n```\n\n**Done**");
    assert.equal(await page.locator("strong").innerText(), "Done");
    await render(
      "[Local file](file:///private/file)\n\n[Relative](./source.js)\n\n![Image](https://blocked.test/image.png)",
    );
    assert.deepEqual(
      await page
        .locator(".markdown-body a")
        .evaluateAll((all) => all.map((a) => a.href)),
      ["https://blocked.test/image.png"],
    );
    assert.equal(
      requests.some((url) => url.startsWith("https://blocked.test")),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS streamed fences, local-only rendering, safe URL handling and narrow-table/code scroll",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
