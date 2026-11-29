import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import { commandOutputFrame, commandOutputLimits } from "../command-output.mjs";
import { detail } from "../model.mjs";

const terminal = (() => {
  const context = {};
  vm.runInNewContext(readFileSync(fileURLToPath(new URL("../../ui/terminal-output.js", import.meta.url)), "utf8"), context);
  return context.PanelTerminal;
})();
const fold = (...chunks) => {
  const term = terminal.create();
  for (const chunk of chunks) term.feed(chunk);
  return term;
};

test("frames keep T3's fields and a bounded tail", () => {
  assert.deepEqual(commandOutputFrame({ kind: "append", text: "a", truncated: false, running: true, extra: 1 }),
    { kind: "append", text: "a", truncated: false, running: true });
  for (const bad of [null, { kind: "patch", text: "", running: true }, { kind: "replace", text: 1, running: true },
    { kind: "replace", text: "", running: "yes" }])
    assert.equal(commandOutputFrame(bad), null);
  const big = commandOutputFrame({ kind: "replace", text: "x".repeat(commandOutputLimits.frameChars + 10) + "end", truncated: false, running: true });
  assert.equal(big.text.length, commandOutputLimits.frameChars);
  assert.ok(big.text.endsWith("end"));
  assert.equal(big.truncated, true);
});

test("file change rows carry T3's line counts", () => {
  const { messages } = detail({ projection: { turnItems: [
    { id: "a", type: "file_change", fileName: "a.js", additions: 1200, deletions: 3, status: "completed" },
    { id: "b", type: "file_change", fileName: "b.js", additions: 4, status: "completed" },
    { id: "c", type: "file_change", fileName: "c.js", status: "completed" },
    { id: "d", type: "file_change", fileName: "d.js", additions: -1, deletions: 1.5, status: "completed" },
    { id: "e", type: "command_execution", input: "ls", additions: 3, status: "completed" },
  ] } });
  const counts = messages.map((m) => [m.additions, m.deletions]);
  assert.deepEqual(counts, [[1200, 3], [4, 0], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
});

test("terminal folding rewrites lines, keeps colours as classes and drops other escapes", () => {
  // Carriage returns and erase-line rewrite a progress line.
  assert.equal(fold("10%\r50%\r100%\n").plainText(), "100%\n");
  assert.equal(fold("long line\r\u001b[Kshort\n").plainText(), "short\n");
  // Cursor up redraws an earlier line.
  assert.equal(fold("a\nb\n\u001b[2Aaa\n").plainText(), "aa\nb\n");
  // Escapes split across chunks wait for their end; OSC titles and private modes vanish.
  const split = fold("\u001b[3", "1mred\u001b[0m \u001b]0;title\u0007\u001b[?25lplain");
  assert.equal(split.plainText(), "red plain");
  assert.deepEqual([...new Set(split.lines[0].pens)], ["tc1", ""]);
  // Bright, 256-colour low indices and attributes map to fixed classes; RGB falls back to default.
  const pens = [...fold("\u001b[1;94mA\u001b[38;5;2mB\u001b[38;2;1;2;3mC\u001b[0;3;4;9mD").lines[0].pens];
  assert.deepEqual(pens, ["tc12 tb", "tc2 tb", "tb", "ti tu ts"]);
  // Clear screen leaves an empty window; backspace steps back.
  assert.equal(fold("old\n\u001b[2Jnew").plainText(), "new");
  assert.equal(fold("ab\bc").plainText(), "ac");
  // A frame sequence matches client-runtime applyCommandOutputFrame: replace resets, append extends.
  const term = terminal.create();
  term.apply({ kind: "replace", text: "one\n", truncated: true, running: true });
  term.apply({ kind: "append", text: "two\n", truncated: false, running: true });
  assert.equal(term.plainText(), "one\ntwo\n");
  assert.equal(term.truncated, true);
  term.apply({ kind: "replace", text: "final", truncated: false, running: false });
  assert.equal(term.plainText(), "final");
  assert.equal(term.truncated, false);
});

test("terminal folding bounds lines and characters and marks the head as dropped", () => {
  const many = terminal.create({ maxLines: 200, maxChars: 64 * 1024 });
  for (let i = 0; i < 500; i += 1) many.feed("line " + i + "\n");
  assert.ok(many.lines.length <= 200);
  assert.equal(many.lines.at(-2).text, "line 499");
  assert.equal(many.truncated, true);
  const wide = terminal.create({ maxLines: 200, maxChars: 1000 });
  wide.feed(("y".repeat(300) + "\n").repeat(10));
  assert.ok(wide.plainText().length <= 1000);
  const single = terminal.create({ maxLines: 200, maxChars: 100 });
  single.feed("z".repeat(250) + "end");
  assert.equal(single.plainText().length, 100);
  assert.ok(single.plainText().endsWith("end"));
  assert.equal(single.truncated, true);
});

async function backend(extraEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), "panel-command-output-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-command-output.mjs", import.meta.url));
  const script = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, script], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir, ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const events = [];
  const waiters = [];
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    if (m.event === "commandOutput") {
      events.push(m);
      for (const w of [...waiters]) if (w.test()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); }
      return;
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  return {
    events,
    invoke: (op, args) => new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    }),
    until(predicate) {
      if (predicate()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for command output events")), 3000);
        waiters.push({ test: predicate, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    },
    async log() {
      try {
        return (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
      } catch { return []; }
    },
    async close() {
      const exited = once(child, "exit");
      child.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("a running command streams frames to the panel until T3 sends the final output", async () => {
  const b = await backend();
  try {
    await b.invoke("snapshot", { waitForConnections: true });
    const thread = await b.invoke("thread", { environmentId: "test", threadId: "busy" });
    const edit = thread.messages.find((m) => m.id === "edit");
    assert.deepEqual([edit.additions, edit.deletions], [12, 3]);
    const target = { environmentId: "test", threadId: "busy" };

    // Live frames arrive in order and the stream ends with running:false.
    assert.deepEqual(await b.invoke("commandOutput.start", { ...target, itemId: "cmd", streamId: "s1" }), { streaming: true });
    await b.until(() => b.events.some((e) => e.streamId === "s1" && e.frame?.running === false));
    const frames = b.events.filter((e) => e.streamId === "s1").map((e) => e.frame);
    assert.deepEqual(frames.map((f) => [f.kind, f.running]),
      [["replace", true], ["append", true], ["append", true], ["replace", false]]);
    const term = terminal.create();
    for (const f of frames.slice(0, 3)) term.apply(f);
    assert.equal(term.plainText(), "start\n100%\n");
    assert.deepEqual((await b.invoke("commandOutput.stop", { streamId: "s1" })), { stopped: 0 });

    // Stopping an open stream interrupts T3's subscription.
    await b.invoke("commandOutput.start", { ...target, itemId: "slow", streamId: "s2" });
    await b.until(() => b.events.some((e) => e.streamId === "s2"));
    assert.deepEqual(await b.invoke("commandOutput.stop", { streamId: "s2" }), { stopped: 1 });
    const log = await b.log();
    const slowId = log.find((c) => c.payload?.itemId === "slow").id;
    assert.ok(log.some((c) => c.interrupt === slowId));
    // The finished stream was never interrupted.
    const cmdId = log.find((c) => c.payload?.itemId === "cmd").id;
    assert.ok(!log.some((c) => c.interrupt === cmdId));

    // An unknown item fails with T3's error.
    await b.invoke("commandOutput.start", { ...target, itemId: "missing", streamId: "s3" });
    await b.until(() => b.events.some((e) => e.streamId === "s3" && e.error));

    // Selecting another thread stops streams of the thread left behind.
    await b.invoke("commandOutput.start", { ...target, itemId: "slow", streamId: "s4" });
    await b.invoke("thread", { environmentId: "test", threadId: "other" });
    await b.until(() => b.events.some((e) => e.streamId === "s4" && e.stopped));

    // At most four streams run; the oldest is stopped first.
    await b.invoke("thread", { environmentId: "test", threadId: "busy" });
    for (const id of ["a", "b", "c", "d", "e"])
      await b.invoke("commandOutput.start", { ...target, itemId: "slow", streamId: id });
    await b.until(() => b.events.some((e) => e.streamId === "a" && e.stopped));
    assert.deepEqual(await b.invoke("commandOutput.stop", {}), { stopped: 4 });

    // Bad requests are refused.
    await assert.rejects(b.invoke("commandOutput.start", { ...target, itemId: "cmd", streamId: "" }), /Select an available/);
    await assert.rejects(b.invoke("commandOutput.start", { environmentId: "test", threadId: "nope", itemId: "cmd", streamId: "x" }), /Select an available/);

    // A dropped connection ends the stream with an error so the panel can fall back.
    await b.invoke("commandOutput.start", { ...target, itemId: "drop", streamId: "s5" });
    await b.until(() => b.events.some((e) => e.streamId === "s5" && e.error));
  } finally {
    await b.close();
  }
});

test("hosts without commandOutputStreaming are not subscribed", async () => {
  const b = await backend({ MOCK_COMMAND_OUTPUT: "off" });
  try {
    await b.invoke("snapshot", { waitForConnections: true });
    await b.invoke("thread", { environmentId: "test", threadId: "busy" });
    assert.deepEqual(await b.invoke("commandOutput.start", { environmentId: "test", threadId: "busy", itemId: "cmd", streamId: "s" }),
      { streaming: false });
    assert.ok(!(await b.log()).some((c) => c.method === "orchestration.subscribeCommandOutput"));
  } finally {
    await b.close();
  }
});
