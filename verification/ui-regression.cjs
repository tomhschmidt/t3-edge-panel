// Test-only bridge. No T3 installation, agent, or microphone is accessed.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.PANEL_PLAYWRIGHT || "playwright-core");

(async function run() {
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
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const fixture = (window.fixture = {
        rows: [],
        runId: "run-A",
        sends: [],
        nativeActions: [],
        nextSend: { status: "sent" },
        hold: false,
      });
      const emit = (detail) =>
        window.dispatchEvent(new CustomEvent("panel-native", { detail }));
      window.webkit = {
        messageHandlers: {
          panel: {
            postMessage(m) {
              if (m.op !== "rpc") {
                fixture.nativeActions.push(m);
                return;
              }
              let result;
              if (m.method === "snapshot")
                result = {
                  environments: [{ id: "local", name: "Mac", online: true }],
                  threads: fixture.rows,
                };
              if (m.method === "thread")
                result = {
                  messages: [],
                  approvals: [],
                  canSteer: true,
                  activeRunId: fixture.runId,
                };
              if (m.method === "send") {
                fixture.sends.push(m.args);
                result = fixture.nextSend;
              }
              setTimeout(() => emit({ type: "rpc", id: m.id, result }), 0);
            },
          },
        },
      };
    });
    const load = async () => {
      await page.goto(
        pathToFileURL(path.resolve(__dirname, "../ui/index.html")).href,
      );
      await page.waitForFunction(() => !state.loading);
    };
    const rows = (n, state = "idle", runId = null) =>
      Array.from({ length: n }, (_, i) => ({
        id: "T" + (i + 1),
        environmentId: "local",
        project: "Test project",
        title: "Thread " + (i + 1),
        state,
        activeRunId: runId,
      }));
    const setRows = async (data) => {
      await page.evaluate(async (rows) => {
        fixture.rows = rows;
        await refresh();
      }, data);
    };
    await load();
    await setRows(rows(1));
    await page.evaluate(() => {
      state.devices = [{ id: "preferred", name: "Shure MV7+" }];
      state.selectedMic = "preferred";
      startVoice(current());
      applyVoice({requestId: state.voice.id, state: "recording", microphone: "MacBook Pro Microphone"});
    });
    assert.equal(await page.getByText("MacBook Pro Microphone", {exact: true}).count(), 1);
    await page.evaluate(() => cancelVoice());
    console.log("PASS recording names the actual input after the preferred microphone disconnects");
    await load();
    await setRows(rows(117));
    assert.equal(await page.locator(".thread-row").count(), 117);
    assert.equal(await page.evaluate(() => state.tab), "all");
    await load();
    await page.getByRole("button", { name: /^Working/ }).click();
    await setRows(rows(117));
    assert.equal(await page.evaluate(() => state.tab), "working");
    assert.equal(await page.locator(".thread-row").count(), 0);
    console.log(
      "PASS first idle inventory shows all 117 open threads; explicit Working survives refresh",
    );

    await setRows(rows(1, "running", "run-A"));
    await page.evaluate(() => refreshDetail(current()));
    await page.evaluate(() => {
      editDraft("Apply the targeted correction");
      go("review");
    });
    await page.getByRole("button", { name: "Steer current run" }).click();
    const second = rows(1, "running", "run-B");
    await page.evaluate((data) => {
      fixture.rows = data;
      fixture.runId = "run-B";
      return refresh();
    }, second);
    await page.getByRole("button", { name: "Steer", exact: true }).click();
    assert.equal(await page.evaluate(() => fixture.sends.length), 0);
    await page.waitForFunction(
      () => state.histories.get(state.selected)?.activeRunId === "run-B",
    );
    await page.evaluate(async () => {
      await refreshDetail(current());
      render();
    });
    await page.getByRole("button", { name: "Steer current run" }).click();
    await page.evaluate(
      () =>
        (fixture.nextSend = {
          status: "rejected",
          error: "The active run changed.",
        }),
    );
    await page.getByRole("button", { name: "Steer", exact: true }).click();
    await page.waitForFunction(() => fixture.sends.length === 1 && !state.busy);
    assert.equal(
      await page.evaluate(() => fixture.sends[0].expectedRunId),
      "run-B",
    );
    assert.equal(await page.evaluate(() => draft().uncertain), false);
    assert.equal(
      await page.evaluate(() => draft().text),
      "Apply the targeted correction",
    );
    console.log(
      "PASS stale steer selection blocks; fresh selection includes bound run ID; server rejection preserves editable text",
    );

    await page.evaluate(() => (fixture.nextSend = { status: "unknown" }));
    await page.getByRole("button", { name: "Queue reply" }).click();
    await page.waitForFunction(() => draft().uncertain && !state.busy);
    const lock = await page.evaluate(() => JSON.stringify(draft()));
    await page.getByRole("button", { name: "Keep draft" }).click();
    assert.equal(
      await page.getByRole("button", { name: "Dictate reply" }).isDisabled(),
      true,
    );
    await page.evaluate(() => {
      startVoice(current());
      editKeyboard();
      editDraft("corrupted");
      undoEdit();
      // A final callback can race a completed Send or target transition.
      state.voice = {
        id: "late-voice",
        key: state.selected,
        ...target(current()),
        range: [0, 0],
      };
      applyVoice({
        requestId: "late-voice",
        state: "final",
        text: "do not insert",
      });
    });
    assert.equal(
      await page.evaluate(() =>
        fixture.nativeActions.some((m) => m.op === "dictation.start"),
      ),
      false,
    );
    assert.equal(await page.evaluate(() => JSON.stringify(draft())), lock);
    console.log(
      "PASS uncertain reply immutable across touch, keyboard and late dictation callbacks",
    );

    await page.evaluate(() => {
      go("live");
      state.undo = ["undo from previous thread"];
      state.caret = [3, 12];
    });
    await setRows([
      {
        id: "replacement",
        title: "New selection",
        project: "Test",
        environmentId: "local",
        state: "idle",
      },
    ]);
    assert.deepEqual(
      await page.evaluate(() => [state.selected, state.undo, state.caret]),
      ["", [], null],
    );
    await page.getByRole("button", { name: /New selection/ }).click();
    await page.evaluate(() => undoEdit());
    assert.equal(await page.evaluate(() => draft().text), "");
    await setRows([
      {
        id: "replacement",
        title: "Watched PR",
        project: "Test",
        environmentId: "local",
        state: "waiting",
        activeRunId: null,
      },
    ]);
    await page.evaluate(async () => {
      fixture.runId = null;
      await refreshDetail(current());
      go("review");
    });
    await page.waitForFunction(() => !state.fetching.size);
    await page.evaluate(async () => {
      await refreshDetail(current());
      render();
    });
    assert.equal(
      await page
        .getByRole("button", { name: "Send reply", exact: true })
        .count(),
      1,
    );
    console.log(
      "PASS watching a PR without an active run offers immediate Send",
    );
    assert.deepEqual(errors, []);
    console.log("PASS archived selection clears old caret and undo history");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
