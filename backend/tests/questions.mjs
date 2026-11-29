import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { detail } from "../model.mjs";
import { pendingQuestions, validateAnswers } from "../questions.mjs";

function projection(questions, { capability = "live", responseMode, item = true } = {}) {
  return {
    turnItems: item
      ? [{ id: "item", type: "user_input_request", requestId: "r", questions, ...(responseMode ? { responseMode } : {}) }]
      : [],
    runtimeRequests: [{ id: "r", kind: "user_input", status: "pending", responseCapability: { type: capability } }],
  };
}
const q = (overrides = {}) => ({
  id: "q",
  header: "Scope",
  question: "Which **packages**?",
  options: [
    { label: "Web", description: "apps/web", preview: "```\nweb\n```" },
    { label: "Server", description: "Server", value: "server-pkg" },
  ],
  ...overrides,
});
const one = (questions, options) => pendingQuestions(projection(questions, options))[0];

test("pending questions render separately from approvals with upstream answer values", () => {
  const shown = detail({ projection: projection([q({ multiSelect: true }), q({ id: "free", options: [], initialAnswer: "draft" })]) });
  assert.equal(shown.approvals.length, 0);
  assert.equal(shown.questions.length, 1);
  const [request] = shown.questions;
  assert.equal(request.answerable, true);
  assert.equal(request.title, "Scope");
  assert.equal(request.mode, "live");
  assert.equal(request.dismissible, false);
  assert.match(request.revision, /^[0-9a-f]{64}$/);
  assert.deepEqual(request.questions[0].options, [
    { value: "Web", label: "Web", description: "apps/web", preview: "```\nweb\n```" },
    { value: "server-pkg", label: "Server" },
  ]);
  assert.equal(request.questions[0].multiSelect, true);
  assert.equal(request.questions[0].required, null);
  assert.equal(request.questions[1].initialAnswer, "draft");
  const message = one([q()], { capability: "message", responseMode: "message" });
  assert.equal(message.mode, "message");
  assert.equal(message.dismissible, true);
  // Changing what the user reads changes the revision.
  assert.notEqual(one([q({ question: "Which packages now?" })]).revision, one([q()]).revision);
});

test("questions the panel cannot show faithfully fall back to Full workspace", () => {
  const unsupported = [
    [[q({ question: "bad‮ text" })]],
    [[q({ header: "tab\rreturn" })]],
    [[q({ options: [{ label: "Web", description: "zero​width" }] })]],
    [[q({ options: [{ label: "A", value: "same" }, { label: "B", value: "same" }] })]],
    [[q(), q()]],
    [[q({ options: [], allowCustomAnswer: false })]],
    [[q({ multiSelect: "yes" })]],
    [[q({ options: Array.from({ length: 17 }, (_, i) => ({ label: "Option " + i, description: "" })) })]],
    [Array.from({ length: 9 }, (_, i) => q({ id: "q" + i }))],
    [[]],
    [[q()], { item: false }],
    [[q()], { capability: "not_resumable" }],
  ];
  for (const [questions, options] of unsupported) {
    const request = one(questions, options);
    assert.equal(request.answerable, false, JSON.stringify(questions).slice(0, 80));
    assert.deepEqual(request.questions, []);
    assert.equal(request.dismissible, false);
    assert.ok(request.detail.includes("Full workspace"));
  }
  assert.equal(one([q({ header: "bad‮" })]).title, "Agent question");
  // A required free-text question with no choices stays answerable; an optional one with free text off too.
  assert.equal(one([q({ options: [] })]).answerable, true);
  assert.equal(one([q({ options: [], allowCustomAnswer: false, required: false })]).answerable, true);
});

test("answers are validated against the questions exactly as T3 clients build them", () => {
  const request = one([
    q({ id: "many", multiSelect: true }),
    q({ id: "single" }),
    q({ id: "fixed", allowCustomAnswer: false }),
    q({ id: "optional", required: false }),
    q({ id: "seeded", options: [], initialAnswer: " keep spacing " }),
  ]);
  const valid = { many: ["server-pkg", "Web"], single: "My own answer", fixed: "server-pkg", seeded: " keep spacing " };
  assert.deepEqual(Object.keys(validateAnswers(request, { seeded: "", ...valid })), ["many", "single", "fixed", "seeded"]);
  assert.deepEqual(validateAnswers(request, { ...valid, many: [] }).many, []);
  assert.equal(validateAnswers(request, { ...valid, seeded: "" }).seeded, "");
  const invalid = [
    [{ ...valid, many: ["Web", "Web"] }, /offered answers/],
    [{ ...valid, many: ["Mobile"] }, /offered answers/],
    [{ ...valid, single: ["Web"] }, /offered answers/],
    [{ ...valid, fixed: "Something else" }, /offered answers/],
    [{ ...valid, single: " padded " }, /can’t be sent/],
    [{ ...valid, single: "" }, /can’t be sent/],
    [{ ...valid, single: "bad\u0007bell" }, /can’t be sent/],
    [{ ...valid, single: 3 }, /text or a choice/],
    [{ ...valid, extra: "x" }, /different question/],
    [{ many: [], fixed: "Web", seeded: "x" }, /Answer “Scope”/],
    [null, /Answer each question/],
    [["Web"], /Answer each question/],
  ];
  for (const [answers, message] of invalid) assert.throws(() => validateAnswers(request, answers), message);
  const required = one([q({ multiSelect: true, required: true })]);
  assert.throws(() => validateAnswers(required, { q: [] }), /at least one/);
  // Message-mode answers become a reply, so blank required answers and empty replies are refused.
  const message = one([q({ options: [], initialAnswer: "" }), q({ id: "skip", options: [], required: false })], {
    capability: "message",
  });
  assert.throws(() => validateAnswers(message, { q: "", skip: "" }), /Answer “Scope”/);
  const optional = one([q({ options: [], required: false })], { capability: "message" });
  assert.throws(() => validateAnswers(optional, { q: "" }), /Enter an answer/);
  assert.deepEqual(validateAnswers(optional, { q: "Ship it" }), { q: "Ship it" });
});

test("answering re-reads the request, rejects stale or answered questions and reconciles a dropped ack", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-questions-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-questions.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const commands = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((row) => row.method === "orchestration.dispatchCommand")
      .map((row) => row.payload);
  try {
    const snapshot = await invoke("snapshot", { waitForConnections: true });
    assert.equal(snapshot.threads.find((t) => t.id === "ask").state, "needs_input");
    const at = (threadId) => ({ environmentId: "test", threadId });
    const ask = await invoke("thread", at("ask"));
    assert.equal(ask.approvals.length, 0);
    const [request] = ask.questions;
    assert.equal(request.questions.length, 2);
    const answer = (threadId, answers, expectedRevision = request.revision, requestId = request.id) =>
      invoke("answerQuestion", { ...at(threadId), requestId, expectedRevision, answers });
    await assert.rejects(answer("ask", { scope: ["Web"], plan: "Fast" }, "old"), /changed/);
    await assert.rejects(answer("ask", { scope: ["Mobile"], plan: "Fast" }), /offered answers/);
    await assert.rejects(answer("ask", { scope: ["Web"] }), /Answer “Plan”/);
    assert.deepEqual(await commands(), []);
    assert.deepEqual(await answer("ask", { plan: "Fast", scope: ["server-pkg", "Web"] }), { status: "confirmed" });
    await assert.rejects(answer("ask", { scope: ["Web"], plan: "Fast" }), /answered or closed/);
    assert.deepEqual((await invoke("thread", at("ask"))).questions, []);

    const child_ = (await invoke("thread", at("child"))).questions[0];
    await assert.rejects(answer("child", { scope: ["Web"] }, child_.revision, child_.id), /read-only/);

    const flaky = (await invoke("thread", at("flaky"))).questions[0];
    assert.deepEqual(await answer("flaky", { scope: "Web" }, flaky.revision, flaky.id), { status: "confirmed" });

    const lost = (await invoke("thread", at("lost"))).questions[0];
    assert.deepEqual(await answer("lost", { scope: "My own answer" }, lost.revision, lost.id), { status: "unknown" });
    assert.equal((await invoke("thread", at("lost"))).questions.length, 1);

    const later = (await invoke("thread", at("later"))).questions[0];
    assert.equal(later.dismissible, true);
    await assert.rejects(answer("later", { note: "" }, later.revision, later.id), /Enter an answer/);
    await assert.rejects(
      invoke("dismissQuestion", { ...at("ask"), requestId: request.id, expectedRevision: request.revision }),
      /answered or closed/,
    );
    assert.deepEqual(
      await invoke("dismissQuestion", { ...at("later"), requestId: later.id, expectedRevision: later.revision }),
      { status: "confirmed" },
    );

    const sent = await commands();
    assert.equal(sent.length, 4);
    assert.deepEqual(sent[0], {
      type: "runtime-request.respond",
      commandId: sent[0].commandId,
      threadId: "ask",
      requestId: "request-ask",
      answers: { scope: ["server-pkg", "Web"], plan: "Fast" },
    });
    assert.match(sent[0].commandId, /^edge-answer-[0-9a-f]{64}$/);
    assert.deepEqual(sent[1].answers, { scope: "Web" });
    assert.deepEqual(sent[2].answers, { scope: "My own answer" });
    assert.deepEqual(sent[3], {
      type: "thread.user-input.dismiss",
      commandId: sent[3].commandId,
      threadId: "later",
      requestId: "request-later",
    });
    assert.match(sent[3].commandId, /^edge-dismiss-[0-9a-f]{64}$/);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
