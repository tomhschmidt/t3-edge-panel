// Test-only storage and clipboard fixtures. No T3 agent, messages or system clipboard are used.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.PANEL_PLAYWRIGHT || "playwright-core");
const ui = path.resolve(__dirname, "../../ui");

(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PANEL_BROWSER
      ? { executablePath: process.env.PANEL_BROWSER }
      : {}),
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 360 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() => {
      window.copies = [];
      window.webkit = {
        messageHandlers: {
          panel: {
            postMessage(m) {
              if (m.op === "rpc")
                queueMicrotask(() =>
                  window.dispatchEvent(
                    new CustomEvent("panel-native", {
                      detail: {
                        type: "rpc",
                        id: m.id,
                        result: { environments: [], threads: [] },
                      },
                    }),
                  ),
                );
              if (m.op === "clipboard.copy") copies.push(m);
            },
          },
        },
      };
    });
    await p.goto(pathToFileURL(path.join(ui, "index.html")).href);
    if (!(await p.evaluate(() => !!window.panelDraftRecovery)))
      await p.addScriptTag({ path: path.join(ui, "recovered-drafts.js") });
    await p.addStyleTag({ path: path.join(ui, "recovered-drafts.css") });
    const rows = await p.evaluate(() => {
      const key = (env, id) => "t3-edge.draft." + JSON.stringify([env, id]);
      const set = (env, id, value) =>
        localStorage.setItem(key(env, id), JSON.stringify(value));
      set("desktop", "same", { text: "Live draft" });
      set("remote", "same", {
        text: "Old \n  reply",
        uncertain: true,
        meta: { title: "Build race", project: "App", host: "Remote" },
      });
      set("desktop", "legacy", { text: "Legacy reply with no metadata" });
      set("remote", "empty", { text: "" });
      localStorage.setItem("unrelated-item", "leave-me");
      localStorage.setItem("t3-edge.draft.invalid", "{}");
      localStorage.setItem(key("remote", "broken"), "{");
      const result = panelDraftRecovery.list([
        { id: "same", environmentId: "desktop" },
      ]);
      panelDraftRecovery.open(result.find((o) => o.environmentId === "remote"));
      return result;
    });
    assert.equal(rows.length, 2);
    assert.equal(
      rows.find((r) => r.threadId === "legacy").title,
      "Thread legacy",
    );
    assert.equal(rows.find((r) => r.environmentId === "remote").host, "Remote");
    assert.equal(
      await p.locator("dialog[open] .recovered-preview").textContent(),
      "Old \n  reply",
    );
    assert.match(
      await p.getByRole("dialog").textContent(),
      /Delivery unconfirmed/,
    );
    assert.equal(await p.getByRole("dialog").getByRole("button").count(), 2);
    await p.getByRole("button", { name: "Copy reply", exact: true }).click();
    const request = await p.evaluate(() => copies[0]);
    assert.equal(request.text, "Old \n  reply");
    await p.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("panel-native", {
          detail: { type: "clipboard", requestId: "other", ok: true },
        }),
      ),
    );
    assert.equal(await p.getByRole("button", { name: "Copying…" }).count(), 1);
    await p.evaluate(
      (id) =>
        window.dispatchEvent(
          new CustomEvent("panel-native", {
            detail: { type: "clipboard", requestId: id, ok: false },
          }),
        ),
      request.requestId,
    );
    await p.getByRole("button", { name: "Retry copy", exact: true }).click();
    await p.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("panel-native", {
          detail: {
            type: "clipboard",
            requestId: copies[1].requestId,
            ok: true,
          },
        }),
      ),
    );
    assert.equal(
      await p.getByRole("button", { name: "Copied", exact: true }).count(),
      1,
    );
    await p.getByRole("button", { name: "Close", exact: true }).click();
    await p.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(
      await p.evaluate(
        () =>
          JSON.parse(localStorage.getItem('t3-edge.draft.["desktop","same"]'))
            .text,
      ),
      "Live draft",
    );
    assert.equal(
      await p.evaluate(
        () =>
          JSON.parse(localStorage.getItem('t3-edge.draft.["remote","same"]'))
            .uncertain,
      ),
      true,
    );
    const fallback = await p.evaluate(() => {
      const memory = new Map([['["lost","T"]', { text: "Memory only" }]]);
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("blocked");
        },
      });
      const recovered = panelDraftRecovery.list([], memory);
      panelDraftRecovery.open(recovered[0]);
      return recovered;
    });
    assert.equal(fallback.length, 1);
    assert.equal(
      await p.locator("dialog[open] .recovered-preview").textContent(),
      "Memory only",
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS legacy and uncertain orphan drafts, environment-specific identity, read-only original, copy ack/failure/retry, disabled storage fallback.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
