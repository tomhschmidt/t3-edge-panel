import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createUsageLimits } from "../usage-limits.mjs";
import { claudeQuotaWindows } from "../usage-claude.mjs";
import { geminiQuotaWindows } from "../usage-gemini.mjs";

const start = Date.parse("2030-01-01T00:00:00Z");
const iso = value => new Date(value).toISOString();
const result = windows => ({ windows, updatedAt: iso(start) });
const weekly = { label: "Weekly", usedPercent: 0, resetsAt: null };

test("provider reads are independent, nonblocking and shared across snapshots", async () => {
  let finishSlow, calls = 0, delivered = 0;
  const usage = createUsageLimits({
    codex() { calls++; return new Promise(resolve => { finishSlow = resolve; }); },
    claude() { return result([weekly]); },
    gemini() { throw new Error("provider unavailable"); },
  }, () => { delivered++; }, () => start);

  assert.equal(usage().codex.loading, true);
  await settle();
  for (let i = 0; i < 25; i++) {
    const snapshot = usage();
    assert.equal(snapshot.codex.loading, true);
    assert.deepEqual(snapshot.claude.windows, [weekly]);
    assert.equal(snapshot.gemini.status, "unavailable");
    assert.deepEqual(snapshot.gemini.windows, []);
  }
  assert.equal(calls, 1);
  assert.equal(delivered, 2);
  finishSlow(result([{ ...weekly, usedPercent: 100 }]));
  await settle();
  assert.equal(usage().codex.windows[0].usedPercent, 100);
  assert.equal(delivered, 3);
});

test("expired short windows vanish at reset while the weekly window survives", async () => {
  let now = start, calls = 0, finish;
  const short = { label: "5h", usedPercent: 100, resetsAt: iso(start + 5000) };
  const usage = createUsageLimits({ gemini() {
    if (++calls === 1) return result([short, weekly]);
    return new Promise(resolve => { finish = resolve; });
  } }, () => {}, () => now);
  usage();
  await settle();
  now += 4999;
  assert.deepEqual(usage().gemini.windows, [short, weekly]);
  now++;
  assert.deepEqual(usage().gemini.windows, [weekly]);
  await settle();
  assert.equal(calls, 2);
  finish(result([short, weekly]));
  await settle();
  assert.deepEqual(usage().gemini.windows, [weekly]);
  assert.equal(calls, 2);
});

test("an unavailable or malformed quota retries after cooldown without inventing percentages", async () => {
  let now = start, calls = 0;
  const usage = createUsageLimits({ claude() {
    calls++;
    return result(calls === 1 ? [
      { usedPercent: null }, { usedPercent: -1 }, { usedPercent: 101 },
      { usedPercent: 75, resetsAt: iso(start) },
    ] : [weekly]);
  } }, () => {}, () => now);
  usage();
  await settle();
  assert.equal(usage().claude.status, "unavailable");
  now += 119_999;
  assert.deepEqual(usage().claude.windows, []);
  assert.equal(calls, 1);
  now++;
  usage();
  await settle();
  assert.equal(calls, 2);
  assert.deepEqual(usage().claude.windows, [weekly]);
  now += 300_000;
  usage();
  await settle();
  assert.equal(calls, 3);
});

test("Gemini uses only measured Gemini allowances, including both endpoints of the range", () => {
  const report = { response: { groups: [{ buckets: [
    { bucketId: "3p-weekly", remainingFraction: 0.02 },
    { bucketId: "gemini-weekly", remainingFraction: 1, resetTime: null },
    { bucketId: "gemini-5h", remainingFraction: 0, resetTime: iso(start) },
  ] }] } };
  assert.deepEqual(geminiQuotaWindows(report), [
    { label: "5h", usedPercent: 100, resetsAt: iso(start) }, weekly,
  ]);
  for (const fraction of [NaN, Infinity, null, undefined, -1, 1.1, "0.4"]) {
    assert.throws(() => geminiQuotaWindows({ response: { groups: [{ buckets: [
      { bucketId: "gemini-weekly", remainingFraction: fraction },
    ] }] } }));
  }
});


test("Claude includes measured model-specific quotas in the lowest remaining figure", () => {
  const windows = claudeQuotaWindows({
    five_hour: { utilization: 54 }, seven_day: { utilization: 18.4 },
    model_scoped: [{ display_name: "Fable", utilization: 73 }, { display_name: "Ghost", utilization: null }],
  });
  assert.deepEqual(windows.map(w => w.label), ["5h", "Weekly", "Weekly · Fable"]);
  assert.equal(100 - Math.max(...windows.map(w => w.usedPercent)), 27);
});
