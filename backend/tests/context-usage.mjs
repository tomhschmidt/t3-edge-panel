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
import { contextUsageSummary, goalSummary } from "../context-usage.mjs";
import { detail, threadRow } from "../model.mjs";

test("contextUsageSummary extracts active provider thread usage, percentages, and fallbacks", () => {
  assert.equal(contextUsageSummary(null), null);
  assert.equal(contextUsageSummary({}), null);
  assert.equal(
    contextUsageSummary({
      providerThreads: [{ id: "pt1", contextUsage: { usedTokens: -5 } }],
    }),
    null,
  );

  // Active attempt provider thread wins over older provider threads.
  const full = contextUsageSummary({
    thread: { id: "t1", activeProviderThreadId: "pt-old" },
    runs: [{ id: "r1", status: "running" }],
    attempts: [{ runId: "r1", providerThreadId: "pt-new" }],
    providerThreads: [
      {
        id: "pt-old",
        updatedAt: "2026-11-29T10:00:00Z",
        contextUsage: { usedTokens: 10000, maxTokens: 100000 },
      },
      {
        id: "pt-new",
        updatedAt: "2026-11-29T10:05:00Z",
        contextUsage: {
          usedTokens: 128400,
          maxTokens: 200000,
          inputTokens: 90000,
          cachedInputTokens: 32000,
          outputTokens: 6400,
          reasoningOutputTokens: 2200,
          totalProcessedTokens: 310000,
          toolUses: 19,
        },
      },
    ],
  });
  assert.deepEqual(full, {
    usedTokens: 128400,
    maxTokens: 200000,
    percent: 64,
    inputTokens: 90000,
    cachedInputTokens: 32000,
    outputTokens: 6400,
    reasoningOutputTokens: 2200,
    totalProcessedTokens: 310000,
    toolUses: 19,
  });

  // Missing maxTokens returns percent: null and preserves usedTokens.
  const noMax = contextUsageSummary({
    thread: { id: "t2", activeProviderThreadId: "pt1" },
    providerThreads: [{ id: "pt1", contextUsage: { usedTokens: 48000 } }],
  });
  assert.deepEqual(noMax, {
    usedTokens: 48000,
    maxTokens: null,
    percent: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    totalProcessedTokens: null,
    toolUses: null,
  });

  // Percent clamps to 100 when usedTokens exceeds maxTokens.
  const clamped = contextUsageSummary({
    providerThreads: [{ id: "pt1", contextUsage: { usedTokens: 250000, maxTokens: 200000 } }],
  });
  assert.equal(clamped.percent, 100);

  // Newer providerTurn tokenUsage supersedes older providerThread contextUsage.
  const fromTurn = contextUsageSummary({
    thread: { id: "t3", activeProviderThreadId: "pt1" },
    providerThreads: [
      {
        id: "pt1",
        updatedAt: "2026-11-29T10:00:00Z",
        contextUsage: { usedTokens: 50000, maxTokens: 200000 },
      },
    ],
    providerTurns: [
      {
        providerThreadId: "pt1",
        tokenUsage: {
          usedTokens: 170000,
          maxTokens: 200000,
          inputTokens: 160000,
          outputTokens: 10000,
          updatedAt: "2026-11-29T10:05:00Z",
        },
      },
    ],
  });
  assert.equal(fromTurn.usedTokens, 170000);
  assert.equal(fromTurn.percent, 85);
  assert.equal(fromTurn.inputTokens, 160000);

  // Completed compaction item newer than contextUsage resets usedTokens to afterTokenCount.
  const compacted = contextUsageSummary({
    thread: { id: "t4", activeProviderThreadId: "pt1" },
    providerThreads: [
      {
        id: "pt1",
        updatedAt: "2026-11-29T10:00:00Z",
        contextUsage: { usedTokens: 185000, maxTokens: 200000 },
      },
    ],
    turnItems: [
      {
        id: "cmp-1",
        type: "compaction",
        status: "completed",
        providerThreadId: "pt1",
        afterTokenCount: 24000,
        completedAt: "2026-11-29T10:02:00Z",
      },
    ],
  });
  assert.equal(compacted.usedTokens, 24000);
  assert.equal(compacted.maxTokens, 200000);
  assert.equal(compacted.percent, 12);
});

test("goalSummary validates statuses, bounds strings, and strips control characters", () => {
  assert.equal(goalSummary(null), null);
  assert.equal(goalSummary({}), null);
  assert.equal(goalSummary({ goal: { objective: "   ", status: "active" } }), null);
  assert.equal(goalSummary({ goal: { objective: "Ship it", status: "unknown" } }), null);

  for (const status of ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"]) {
    const summary = goalSummary({
      goal: {
        objective: "Ship\u0007 release\u202e cleanly",
        status,
        tokensUsed: 12000,
        tokenBudget: 100000,
        timeUsedSeconds: 95,
        checks: 2,
        lastCheck: "Lint\tand tests passed",
      },
    });
    assert.deepEqual(summary, {
      objective: "Ship release cleanly",
      status,
      tokensUsed: 12000,
      tokenBudget: 100000,
      timeUsedSeconds: 95,
      checks: 2,
      lastCheck: "Lint and tests passed",
    });
  }

  const long = goalSummary({
    goal: {
      objective: "a".repeat(700),
      status: "active",
      lastCheck: "b".repeat(600),
    },
  });
  assert.equal(long.objective.length, 500);
  assert.ok(long.objective.endsWith("…"));
  assert.equal(long.lastCheck.length, 400);
  assert.ok(long.lastCheck.endsWith("…"));
});

test("detail preserves all valid approval decisions, warnings, contextUsage, and goal; threadRow includes goal", () => {
  const row = threadRow(
    {
      id: "t1",
      projectId: "p1",
      title: "Goal thread",
      status: "running",
      updatedAt: "2026-11-29T12:00:00Z",
      goal: { objective: "Finish migration", status: "active", checks: 4 },
    },
    { id: "env1" },
    new Map([["p1", { id: "p1", title: "Proj" }]]),
  );
  assert.equal(row.goal.objective, "Finish migration");
  assert.equal(row.goal.status, "active");
  assert.equal(row.goal.checks, 4);

  const d = detail({
    projection: {
      thread: {
        id: "t1",
        activeProviderThreadId: "pt1",
        goal: { objective: "Finish migration", status: "complete", tokensUsed: 50000 },
      },
      providerThreads: [
        {
          id: "pt1",
          contextUsage: { usedTokens: 160000, maxTokens: 200000, inputTokens: 140000, outputTokens: 20000 },
        },
      ],
      turnItems: [
        {
          type: "approval_request",
          requestId: "req-multi",
          requestKind: "command",
          title: "Run tests",
          prompt: "npm test",
          options: [
            { decision: "accept", label: "Allow once" },
            { decision: "acceptForSession", label: "Allow for session", warning: "Applies to this session" },
            { decision: "acceptAlways", label: "Always allow", warning: "Persists across sessions" },
            { decision: "decline", label: "Deny" },
            { decision: "cancel", label: "Cancel" },
            { decision: "unsupportedDecision", label: "Ignore me" },
          ],
        },
      ],
      runtimeRequests: [
        { id: "req-multi", kind: "command", status: "pending", responseCapability: { type: "live" } },
      ],
    },
  });

  assert.equal(d.contextUsage.percent, 80);
  assert.equal(d.goal.status, "complete");
  assert.deepEqual(d.approvals[0].options, [
    { id: "accept", label: "Allow once" },
    { id: "acceptForSession", label: "Allow for session", warning: "Applies to this session" },
    { id: "acceptAlways", label: "Always allow", warning: "Persists across sessions" },
    { id: "decline", label: "Deny" },
    { id: "cancel", label: "Cancel" },
  ]);

  // Control character in an option label makes the request non-editable.
  const unsafe = detail({
    projection: {
      turnItems: [
        {
          type: "approval_request",
          requestId: "req-bad",
          requestKind: "command",
          title: "Bad option",
          prompt: "echo ok",
          options: [{ decision: "accept", label: "Allow\u202eonce" }],
        },
      ],
      runtimeRequests: [
        { id: "req-bad", kind: "command", status: "pending", responseCapability: { type: "live" } },
      ],
    },
  });
  assert.deepEqual(unsafe.approvals[0].options, []);
});

test("backend approve supports rich decisions, optional feedback, deterministic commandId, and validation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-context-usage-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-context-usage.mjs", import.meta.url));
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
    if (m.event === "credential") {
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin, name: "fixture", value: "fixture" }),
      });
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });

  try {
    const snap = await invoke("snapshot", { waitForConnections: true });
    assert.equal(snap.threads[0].goal.objective, "Verify context meter and approval feedback parity");
    assert.equal(snap.threads[0].goal.status, "active");

    const info = await invoke("thread", { environmentId: "test", threadId: "rich-thread" });
    assert.equal(info.contextUsage.percent, 64);
    assert.equal(info.contextUsage.toolUses, 14);
    assert.equal(info.goal.checks, 3);
    assert.equal(info.approvals[0].options.length, 5);
    const rev = info.approvals[0].revision;

    // 1. acceptForSession with whitespace-only feedback omits feedback field.
    await invoke("approval", {
      environmentId: "test",
      threadId: "rich-thread",
      requestId: "req-1",
      decision: "acceptForSession",
      expectedRevision: rev,
      feedback: "   ",
    });

    // 2. acceptAlways without feedback.
    await invoke("approval", {
      environmentId: "test",
      threadId: "rich-thread",
      requestId: "req-1",
      decision: "acceptAlways",
      expectedRevision: rev,
    });

    // 3. decline with feedback (trimmed), sent twice to assert deterministic commandId.
    await invoke("approval", {
      environmentId: "test",
      threadId: "rich-thread",
      requestId: "req-1",
      decision: "decline",
      expectedRevision: rev,
      feedback: "  Use npm run test instead of deploy  ",
    });
    await invoke("approval", {
      environmentId: "test",
      threadId: "rich-thread",
      requestId: "req-1",
      decision: "decline",
      expectedRevision: rev,
      feedback: "Use npm run test instead of deploy",
    });

    // 4. decline with different feedback produces a different commandId.
    await invoke("approval", {
      environmentId: "test",
      threadId: "rich-thread",
      requestId: "req-1",
      decision: "decline",
      expectedRevision: rev,
      feedback: "Different reason",
    });

    // 5. Validation errors for invalid feedback types and length > 2000.
    await assert.rejects(
      invoke("approval", {
        environmentId: "test",
        threadId: "rich-thread",
        requestId: "req-1",
        decision: "decline",
        feedback: 12345,
      }),
      /must be text/,
    );
    await assert.rejects(
      invoke("approval", {
        environmentId: "test",
        threadId: "rich-thread",
        requestId: "req-1",
        decision: "decline",
        feedback: "x".repeat(2001),
      }),
      /2000 characters/,
    );

    const records = (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === "orchestration.dispatchCommand")
      .map((r) => r.payload);

    assert.equal(records.length, 5);
    assert.equal(records[0].decision, "acceptForSession");
    assert.equal("feedback" in records[0], false);
    assert.equal(records[1].decision, "acceptAlways");
    assert.equal("feedback" in records[1], false);
    assert.equal(records[2].decision, "decline");
    assert.equal(records[2].feedback, "Use npm run test instead of deploy");
    assert.equal(records[2].commandId, records[3].commandId, "identical feedback yields identical deterministic commandId");
    assert.notEqual(records[2].commandId, records[4].commandId, "different feedback yields distinct commandId");
    assert.equal(records[4].feedback, "Different reason");
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
