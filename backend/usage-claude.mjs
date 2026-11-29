import { execFile } from "node:child_process";
import { homedir, userInfo } from "node:os";
import path from "node:path";

function usageReport() {
  const args = [
    "--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--safe-mode", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}',
    "--no-session-persistence", "--tools", "",
  ];
  // Claude uses the login name to locate its own macOS credentials.
  const username = userInfo().username;
  const env = {
    HOME: homedir(),
    USER: username,
    LOGNAME: username,
    PATH: [process.env.PATH, path.join(homedir(), ".local/bin"), "/opt/homebrew/bin",
      "/usr/local/bin", path.dirname(process.execPath)].filter(Boolean).join(":"),
  };
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
  const request = {
    type: "control_request", request_id: "quota",
    request: { subtype: "get_usage", skip_behaviors: true, detached: true },
  };
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Claude usage is unavailable."));
    const child = execFile("claude", args, {
      cwd: "/", env, timeout: 8000, killSignal: "SIGKILL", maxBuffer: 512 * 1024,
    }, (error, stdout) => {
      if (error) return fail();
      for (const line of stdout.split("\n")) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        const reply = message?.response;
        if (message?.type === "control_response" && reply?.request_id === request.request_id &&
            reply.subtype === "success" && reply.response?.rate_limits_available === true) {
          return resolve(reply.response.rate_limits);
        }
      }
      fail();
    });
    child.stdin.on("error", fail);
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

export async function readClaudeLimits() {
  const limits = await usageReport();
  const windows = [];
  for (const [field, label] of [["five_hour", "5h"], ["seven_day", "Weekly"]]) {
    const window = limits?.[field];
    const usedPercent = window?.utilization;
    if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) continue;
    const reset = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
    windows.push({ label, usedPercent, resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null });
  }
  if (!windows.length) throw new Error("Claude returned no usage windows.");
  return { windows, updatedAt: new Date().toISOString() };
}
