import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { createUsageLimits, resolveHostUsage, serverUsageReadings } from "../usage-limits.mjs";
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

const later = iso(start + 3_600_000);
const local = {
  codex: { windows: [{ label: "5h", usedPercent: 10, resetsAt: later }], updatedAt: iso(start) },
  claude: { windows: [], updatedAt: null, status: "unavailable" },
  gemini: { windows: [{ label: "5h", usedPercent: 30, resetsAt: later }], updatedAt: iso(start) },
};
const serverProvider = (driver, usageLimits, extra = {}) => ({
  instanceId: driver, driver, enabled: true, installed: true,
  usageLimits: usageLimits && { checkedAt: iso(start), ...usageLimits }, ...extra,
});
const session = (usedPercent, resetsAt = later) =>
  ({ id: "primary", kind: "session", label: "Session", usedPercent, windowDurationMins: 300, resetsAt });

test("server readings keep display fields only and match local labels", () => {
  const readings = serverUsageReadings([
    serverProvider("codex", { credentialFingerprint: "secret", windows: [
      session(40), { id: "individual", kind: "monthly", label: "Monthly credit limit", usedPercent: 95 },
      { id: "bad", kind: "weekly", label: "Weekly", usedPercent: 101 },
    ] }, { auth: { email: "me@example.com" } }),
    serverProvider("claudeAgent", { windows: [
      { id: "seven_day_fable", kind: "weekly", label: "Weekly · Fable", usedPercent: 70 },
      { id: "monthly_spend", kind: "monthly", label: "Monthly spend", usedPercent: 100 },
    ] }),
    serverProvider("antigravity", { windows: [session(99)] }),
    serverProvider("cursor", { windows: [session(99)] }),
  ]);
  assert.deepEqual(Object.keys(readings), ["codex", "claude"]);
  assert.deepEqual(readings.codex, { updatedAt: iso(start), windows: [
    { label: "5h", usedPercent: 40, resetsAt: later },
    { label: "Monthly credit limit", usedPercent: 95, resetsAt: null, summary: false },
  ] });
  assert.deepEqual(readings.claude.windows.map(w => [w.label, w.summary]),
    [["Weekly · Fable", undefined], ["Monthly spend", false]]);
  assert.doesNotMatch(JSON.stringify(readings), /secret|example\.com/);
});

test("server instances follow upstream eligibility and prefer a usable reading", () => {
  const usable = serverProvider("codex", { windows: [session(20)] }, { instanceId: "codex-work" });
  const failed = serverProvider("codex", { windows: [], unavailable: { reason: "probeFailed" } });
  assert.equal(serverUsageReadings([failed, usable]).codex.windows[0].usedPercent, 20);
  assert.equal(serverUsageReadings([usable, failed]).codex.windows[0].usedPercent, 20);
  for (const extra of [{ enabled: false }, { installed: false }, { availability: "unavailable" }])
    assert.equal(serverUsageReadings([{ ...usable, ...extra }]).codex, undefined);
  const newer = serverProvider("codex", { windows: [session(60)], checkedAt: iso(start + 1) }, { instanceId: "codex-2" });
  const older = serverProvider("codex", { windows: [session(50)] }, { instanceId: "codex-3" });
  assert.equal(serverUsageReadings([older, newer]).codex.windows[0].usedPercent, 60);
  const access = serverUsageReadings([serverProvider("claudeAgent", { windows: [], needsUsageAccess: true })]);
  assert.deepEqual(access.claude, { windows: [], updatedAt: iso(start), needsUsageAccess: true });
});

test("each host shows its own limits and falls back to this Mac per provider", () => {
  const mini = { id: "mini", name: "Mac mini", origin: "http://127.0.0.1:3774", online: true, usage: serverUsageReadings([
    serverProvider("codex", { windows: [session(40)] }),
    serverProvider("claudeAgent", { windows: [], unavailable: { reason: "probeFailed" } }),
  ]) };
  const mac = { id: "mac", name: "MacBook", origin: "http://127.0.0.1:3773", online: true, usage: serverUsageReadings([
    serverProvider("codex", { windows: [session(90)] }),
    serverProvider("claudeAgent", { windows: [], needsUsageAccess: true }),
  ]) };
  const resolved = resolveHostUsage({ local, environments: [mac, mini], localOrigin: mac.origin, clock: () => start });
  // This Mac keeps its direct readers; its server only fills their gaps.
  assert.deepEqual(resolved.environments.mac, resolved.dashboard);
  assert.equal(resolved.dashboard.host, "MacBook");
  assert.equal(resolved.dashboard.local, true);
  assert.deepEqual(resolved.dashboard.codex, { ...local.codex, source: "mac" });
  assert.equal(resolved.dashboard.claude.needsUsageAccess, true);
  assert.equal(resolved.dashboard.claude.status, "unavailable");
  // The Mac mini's own Codex account; Claude and Gemini borrow this Mac's readers.
  const remote = resolved.environments.mini;
  assert.equal(remote.local, false);
  assert.equal(remote.codex.source, "host");
  assert.equal(remote.codex.windows[0].usedPercent, 40);
  assert.deepEqual(remote.claude, { ...local.claude, source: "mac", fallback: "unavailable" });
  assert.deepEqual(remote.gemini, { ...local.gemini, source: "mac", fallback: "unreported" });

  const offline = resolveHostUsage({ local, environments: [{ ...mini, online: false }], localOrigin: mac.origin,
    clock: () => start }).environments.mini;
  for (const id of ["codex", "claude", "gemini"]) assert.equal(offline[id].fallback, "offline");
  assert.equal(offline.codex.windows[0].usedPercent, 10);

  // A host that needs usage access gets a hint, not another account's bars.
  const access = resolveHostUsage({ local, environments: [{ ...mini, usage: mac.usage }], localOrigin: mac.origin,
    clock: () => start }).environments.mini;
  assert.deepEqual(access.claude, { windows: [], updatedAt: null, needsUsageAccess: true, source: "host" });

  // Expired server windows vanish; a host with none left falls back.
  const expired = resolveHostUsage({ local, environments: [mini], localOrigin: mac.origin,
    clock: () => Date.parse(later) }).environments.mini;
  assert.equal(expired.codex.source, "mac");
  assert.equal(expired.codex.fallback, "unavailable");

  // Without a paired local host the dashboard is this Mac's readers.
  const alone = resolveHostUsage({ local, environments: [mini], localOrigin: mac.origin, clock: () => start });
  assert.equal(alone.dashboard.host, "This Mac");
  assert.equal(alone.dashboard.environmentId, null);
  assert.deepEqual(alone.dashboard.gemini, { ...local.gemini, source: "mac" });
  // When this Mac's reader has nothing current, its own server fills in.
  const gap = resolveHostUsage({ local: { ...local, codex: { windows: [], loading: true } }, environments: [mac],
    localOrigin: mac.origin, clock: () => start }).dashboard;
  assert.equal(gap.codex.source, "host");
  assert.equal(gap.codex.windows[0].usedPercent, 90);
});

test("the backend streams each host's server limits and switches readings per host", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-usage-test-"));
  const origins = { mac: "http://127.0.0.1:3773", mini: "http://127.0.0.1:3774" };
  await writeFile(join(dir, "environments.json"), JSON.stringify([
    { id: "mac", origin: origins.mac, name: "MacBook", threads: [] },
    { id: "mini", origin: origins.mini, name: "Mac mini", threads: [] },
  ]));
  const fixture = fileURLToPath(new URL("./mock-usage.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir }, stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = data => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args) => new Promise((resolve, reject) => {
    const id = randomUUID();
    calls.set(id, m => m.error ? reject(new Error(m.error)) : resolve(m.result));
    write({ id, op, args });
  });
  createInterface({ input: child.stdout }).on("line", raw => {
    const m = JSON.parse(raw);
    if (m.event === "credential") {
      const env = m.key.slice("browser-session:".length);
      return write({ credentialResult: m.id, value: JSON.stringify({ origin: origins[env], name: "f", value: "f" }) });
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const snapshot = () => invoke("snapshot", { waitForConnections: true, includeUsageLimits: true });
  async function until(check) {
    for (let i = 0; i < 60; i++) {
      const value = (await snapshot()).usageLimits;
      if (check(value)) return value;
      await delay(50);
    }
    assert.fail("Usage limits did not settle.");
  }
  try {
    const first = await until(u => u.environments.mini?.codex.source === "host" &&
      u.dashboard.codex.source === "mac" && u.dashboard.claude.needsUsageAccess === true);
    assert.equal(first.dashboard.host, "MacBook");
    assert.deepEqual(first.dashboard.codex.windows.map(w => [w.label, w.usedPercent]), [["5h", 10]]);
    const mini = first.environments.mini;
    assert.equal(mini.host, "Mac mini");
    assert.deepEqual(mini.codex.windows.map(w => [w.label, w.usedPercent, w.summary]),
      [["5h", 40, undefined], ["Weekly", 20, undefined], ["Monthly credit limit", 95, false]]);
    assert.equal(mini.claude.fallback, "unavailable");
    assert.equal(mini.gemini.fallback, "unreported");
    assert.equal(mini.gemini.windows[0].usedPercent, 30);

    const updated = await until(u => u.environments.mini.claude.source === "host");
    assert.deepEqual(updated.environments.mini.claude.windows.map(w => [w.label, w.usedPercent, w.summary]),
      [["5h", 75, undefined], ["Monthly spend", 100, false]]);
    assert.equal(updated.environments.mini.codex.windows[0].usedPercent, 40);
    assert.doesNotMatch(JSON.stringify(updated), /secret|example\.com/);

    const records = (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
    assert.deepEqual(records.filter(row => row.method === "subscribeServerConfig")
      .map(row => [row.host, row.payload]).sort(),
    [["mac", { providerStatusDeltas: true }], ["mini", { providerStatusDeltas: true }]]);
    assert.doesNotMatch(await readFile(join(dir, "environments.json"), "utf8"), /secret|example\.com|usage/i);
  } finally {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
