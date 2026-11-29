import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const daemonDirectory = path.join(homedir(), ".gemini", "antigravity", "daemon");
const quotaPath = "/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary";

export function geminiQuotaWindows(report) {
  // Other groups (such as third-party models) have independent allowances.
  const buckets = (report?.response?.groups ?? []).flatMap(group => group.buckets ?? []);
  const windows = [];
  for (const [id, label] of [["gemini-5h", "5h"], ["gemini-weekly", "Weekly"]]) {
    const bucket = buckets.find(row => row?.bucketId === id);
    const fraction = bucket?.remainingFraction;
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
    const reset = Date.parse(bucket.resetTime);
    windows.push({ label, usedPercent: (1 - fraction) * 100,
      resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null });
  }
  if (!windows.length) throw new Error("No Gemini quota windows.");
  return windows;
}

export async function readGeminiLimits() {
  const names = (await readdir(daemonDirectory)).filter(name => /^hub_\d+\.json$/.test(name));
  const files = await Promise.all(names.map(async name => {
    const file = path.join(daemonDirectory, name);
    try { return { file, modified: (await stat(file)).mtimeMs }; }
    catch { return null; }
  }));
  let attempts = 0;
  for (const { file } of files.filter(Boolean).sort((a, b) => b.modified - a.modified)) {
    try {
      const hub = JSON.parse(await readFile(file, "utf8"));
      if (!Number.isInteger(hub.pid) || hub.pid <= 1 ||
          !Number.isInteger(hub.httpPort) || hub.httpPort < 1 || hub.httpPort > 65535 ||
          typeof hub.csrfToken !== "string" || !hub.csrfToken) continue;
      process.kill(hub.pid, 0); // Ignore discovery files left by stopped daemons.
      if (++attempts > 3) break;
      const res = await fetch(`http://127.0.0.1:${hub.httpPort}${quotaPath}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(1800),
        headers: { "content-type": "application/json", "connect-protocol-version": "1",
          "x-codeium-csrf-token": hub.csrfToken }, body: "{}",
      });
      if (!res.ok) { await res.body?.cancel(); continue; }
      const windows = geminiQuotaWindows(await res.json());
      return { windows, updatedAt: new Date().toISOString() };
    } catch { /* Try another live local daemon. */ }
  }
  throw new Error("Antigravity is unavailable.");
}
