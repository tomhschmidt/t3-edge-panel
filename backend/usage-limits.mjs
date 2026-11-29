// Snapshot reads never wait on a CLI or a network request. Only visible panel
// reads request quotas, with one in-flight read per provider.
export function createUsageLimits(readers, changed, clock = Date.now) {
  const records = Object.entries(readers).map(([name, read]) => ({
    name, read, value: { windows: [], updatedAt: null, loading: true }, next: 0, pending: false,
  }));

  function refresh(record) {
    record.pending = true;
    Promise.resolve().then(record.read).then(result => {
      const checked = clock();
      const windows = result.windows.filter(window =>
        Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent <= 100 &&
        (!window.resetsAt || Date.parse(window.resetsAt) > checked));
      if (!windows.length) throw new Error("No current windows.");
      record.value = { windows, updatedAt: result.updatedAt };
      record.next = Math.min(checked + 300_000, ...windows.filter(w => w.resetsAt).map(w => Date.parse(w.resetsAt)));
    }).catch(() => {
      record.value = { windows: [], updatedAt: null, status: "unavailable" };
      record.next = clock() + 120_000;
    }).finally(() => {
      record.pending = false;
      changed();
    });
  }

  return () => {
    const time = clock();
    return Object.fromEntries(records.map(record => {
      if (!record.pending && time >= record.next) refresh(record);
      const value = record.value;
      // Expired allowances must not survive their reset while a refresh runs.
      const windows = value.windows.filter(w => !w.resetsAt || Date.parse(w.resetsAt) > time);
      return [record.name, { ...value, windows, loading: record.pending && !windows.length }];
    }));
  };
}

// T3 0.1.13 reports limits on each provider instance (ServerProvider.usageLimits)
// through subscribeServerConfig. Antigravity reports none, so Gemini always uses
// this Mac's daemon. Hub accounts (the opt-in usageLimitSources) are not read.
const stripProvider = { codex: "codex", claudeAgent: "claude" };
const providerIds = ["codex", "claude", "gemini"];

function serverWindow(w, driver, planWindows) {
  // Match the local readers' labels for fixed windows ("5h" rather than "Session").
  const hours = w.kind === "session" && Number.isInteger(w.windowDurationMins) &&
    w.windowDurationMins > 0 && w.windowDurationMins % 60 === 0 ? w.windowDurationMins / 60 : 0;
  // Codex's credit cap and Claude's extra-usage budget apply only beyond the plan
  // windows (upstream exhaustedUsageWindow), so they never set the lowest figure.
  const extra = (driver === "codex" && w.id === "individual" && planWindows) ||
    (driver === "claudeAgent" && w.id === "monthly_spend");
  const reset = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : NaN;
  return {
    label: hours ? hours + "h" : w.label.trim(),
    usedPercent: w.usedPercent,
    resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
    ...(extra ? { summary: false } : {}),
  };
}

function rankAbove(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * Display-safe readings from a host's provider list, keyed by strip provider.
 * Account identity (email, credential fingerprint, plan) is never copied.
 */
export function serverUsageReadings(providers) {
  const best = {};
  for (const p of Array.isArray(providers) ? providers : []) {
    const id = stripProvider[p?.driver];
    const limits = p?.usageLimits;
    // Upstream providersWithLimits: enabled, installed and available instances.
    if (!id || !limits || typeof limits !== "object" || p.enabled === false ||
        p.installed === false || p.availability === "unavailable") continue;
    const all = Array.isArray(limits.windows) ? limits.windows : [];
    const planWindows = all.some(w => w?.id === "primary" || w?.id === "secondary");
    const windows = all.filter(w => typeof w?.label === "string" && w.label.trim() &&
      Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100)
      .map(w => serverWindow(w, p.driver, planWindows));
    const checked = Date.parse(limits.checkedAt);
    const reading = {
      windows,
      updatedAt: Number.isFinite(checked) ? new Date(checked).toISOString() : null,
      ...(limits.needsUsageAccess === true ? { needsUsageAccess: true } : {}),
      ...(limits.unavailable ? { status: "unavailable" } : {}),
    };
    // As upstream collectProviderUsageLimits: a usable reading wins, then (here)
    // the default instance, then the newest check.
    const usable = windows.length > 0 && !reading.status && !reading.needsUsageAccess;
    const rank = [usable, p.instanceId === p.driver, Number.isFinite(checked) ? checked : 0];
    if (!best[id] || rankAbove(rank, best[id].rank)) best[id] = { rank, reading };
  }
  return Object.fromEntries(Object.entries(best).map(([id, { reading }]) => [id, reading]));
}

function currentWindows(reading, time) {
  return (reading?.windows ?? []).filter(w => !w.resetsAt || Date.parse(w.resetsAt) > time);
}

/**
 * Chooses each host's readings. The local host (this Mac's T3) keeps the direct
 * CLI and daemon readers and fills only their gaps from its server. Another host
 * uses its own server's readings and falls back to this Mac's readers, marked
 * as such, when it is offline or has no current reading. A host that needs usage
 * access gets a hint rather than another account's bars.
 */
export function resolveHostUsage({ local, environments, localOrigin, clock = Date.now }) {
  const time = clock();
  const mac = (id, extra) => ({ ...local[id], source: "mac", ...extra });
  function view(e) {
    const result = { environmentId: e?.id ?? null, host: e?.name || "This Mac",
      local: !e || e.origin === localOrigin };
    for (const id of providerIds) {
      const reported = e?.online ? e.usage?.[id] : undefined;
      const windows = currentWindows(reported, time);
      const usable = windows.length > 0 && !reported.status && !reported.needsUsageAccess;
      if (result.local) {
        const direct = currentWindows(local[id], time).length > 0;
        result[id] = direct || !usable
          ? mac(id, !direct && reported?.needsUsageAccess ? { needsUsageAccess: true } : {})
          : { ...reported, windows, source: "host" };
      } else if (usable) {
        result[id] = { ...reported, windows, source: "host" };
      } else if (reported?.needsUsageAccess) {
        result[id] = { windows: [], updatedAt: null, needsUsageAccess: true, source: "host" };
      } else {
        result[id] = mac(id, { fallback: !e.online ? "offline" : reported ? "unavailable" : "unreported" });
      }
    }
    return result;
  }
  const list = [...environments];
  return {
    // With no thread selected, the dashboard shows this Mac.
    dashboard: view(list.find(e => e.origin === localOrigin)),
    environments: Object.fromEntries(list.map(e => [e.id, view(e)])),
  };
}
