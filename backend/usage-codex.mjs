import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

function windowLabel(minutes, fallback) {
  if (!Number.isInteger(minutes) || minutes <= 0) return fallback;
  if (minutes === 10080) return "Weekly";
  if (minutes === 1440) return "Daily";
  if (minutes % 1440 === 0) return `${minutes / 1440} days`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function quotaSnapshot(result) {
  // The single-bucket field is the original API, retained by older CLIs.
  const bucket = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const windows = [];
  for (const [field, fallback] of [["primary", "Primary"], ["secondary", "Secondary"]]) {
    const window = bucket?.[field];
    if (!Number.isInteger(window?.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue;
    const reset = Number.isSafeInteger(window.resetsAt) ? new Date(window.resetsAt * 1000) : null;
    windows.push({
      label: windowLabel(window.windowDurationMins, fallback),
      usedPercent: window.usedPercent,
      resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
    });
  }
  if (!windows.length) throw new Error("Codex returned no usage windows.");
  return { windows, updatedAt: new Date().toISOString() };
}

export async function readCodexLimits() {
  // Finder-launched apps usually inherit only the system PATH. The npm CLI
  // uses /usr/bin/env node, so include the panel's bundled runtime as well.
  const searchPath = [process.env.PATH, path.join(homedir(), ".local/bin"),
    "/opt/homebrew/bin", "/usr/local/bin", path.dirname(process.execPath)].filter(Boolean).join(":");
  const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
    cwd: homedir(),
    env: { ...process.env, PATH: searchPath },
    stdio: ["pipe", "pipe", "ignore"],
    detached: true,
  });
  const lines = createInterface({ input: child.stdout });
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  let timeout;
  try {
    const result = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("Codex usage is unavailable."));
      child.once("error", fail);
      child.once("close", fail);
      child.stdin.on("error", fail);
      timeout = setTimeout(fail, 8000);
      lines.on("line", (line) => {
        let reply;
        try { reply = JSON.parse(line); } catch { return; }
        if (reply.id !== 1 && reply.id !== 2) return;
        if (reply.error) return fail();
        if (reply.id === 2) return resolve(reply.result);
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } });
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "t3_edge_panel", version: "1.0" } } });
    });
    return quotaSnapshot(result);
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdin.end();
    // EOF normally exits the server. Bound the lifetime of the CLI and any
    // spawned helper even if the RPC or graceful shutdown has stalled.
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stop = setTimeout(() => {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }, 750);
      stop.unref();
      child.once("close", () => clearTimeout(stop));
    }
  }
}
