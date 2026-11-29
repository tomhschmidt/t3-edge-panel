// Two paired hosts whose T3 servers report provider usage limits. This Mac's
// CLI and daemon readers are replaced so the test never runs real CLIs.
import { appendFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";

const readers = `
const at = new Date(Date.now() + 3600000).toISOString();
const reading = (label, usedPercent) => ({ windows: [{ label, usedPercent, resetsAt: at }], updatedAt: new Date().toISOString() });
export async function readCodexLimits() { return reading("5h", 10); }
export async function readClaudeLimits() { throw new Error("Claude is signed out on this Mac."); }
export async function readGeminiLimits() { return reading("5h", 30); }`;
const loader = `
export async function resolve(specifier, context, next) {
  if (/^\\.\\/usage-(codex|claude|gemini)\\.mjs$/.test(specifier) && context.parentURL?.endsWith("/backend.mjs"))
    return { url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(readers))}, shortCircuit: true };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(loader));

const hosts = { 3773: "mac", 3774: "mini" };
const later = new Date(Date.now() + 2 * 3600000).toISOString();
const checkedAt = new Date().toISOString();
const identity = { email: "secret-account@example.com", credentialFingerprint: "fingerprint-secret" };
const provider = (instanceId, driver, usageLimits) => ({
  instanceId, driver, enabled: true, installed: true, status: "ready",
  auth: { status: "authenticated", email: identity.email }, checkedAt, models: [],
  usageLimits: usageLimits && { checkedAt, ...usageLimits },
});
const providers = {
  mac: [
    provider("codex", "codex", { windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 90, windowDurationMins: 300, resetsAt: later }] }),
    provider("claudeAgent", "claudeAgent", { windows: [], needsUsageAccess: true }),
  ],
  mini: [
    provider("codex-work", "codex", { windows: [], unavailable: { reason: "probeFailed" } }),
    provider("codex", "codex", { credentialFingerprint: identity.credentialFingerprint, windows: [
      { id: "primary", kind: "session", label: "Session", usedPercent: 40, windowDurationMins: 300, resetsAt: later },
      { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 20, windowDurationMins: 10080, resetsAt: later },
      { id: "individual", kind: "monthly", label: "Monthly credit limit", usedPercent: 95 },
    ] }),
    provider("claudeAgent", "claudeAgent", { windows: [], unavailable: { reason: "probeFailed" } }),
    provider("antigravity", "antigravity", { windows: [{ id: "x", kind: "weekly", label: "Weekly", usedPercent: 99 }] }),
  ],
};
const claudeLater = provider("claudeAgent", "claudeAgent", { windows: [
  { id: "five_hour", kind: "session", label: "Session", usedPercent: 75, windowDurationMins: 300, resetsAt: later },
  { id: "monthly_spend", kind: "monthly", label: "Monthly spend", usedPercent: 100 },
] });

const host = (url) => hosts[new URL(url).port];
function record(value) {
  appendFileSync(path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"), JSON.stringify(value) + "\n");
}
globalThis.fetch = async (url) => {
  const { pathname } = new URL(url);
  if (pathname === "/.well-known/t3/environment")
    return Response.json({ environmentId: host(url), orchestrationProtocolVersion: 2 });
  if (pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture" });
  if (pathname === "/api/orchestration/shell")
    return Response.json({ threads: [], projects: [], snapshotSequence: 1 });
  throw Error("Unhandled test URL");
};
globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor(url) {
    super();
    this.host = host(url);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  chunk(requestId, value) {
    this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ _tag: "Chunk", requestId, values: [value] }),
    }));
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ host: this.host, method: packet.tag, payload: packet.payload });
    if (packet.tag === "server.getConfig") {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
        _tag: "Exit", requestId: packet.id, exit: { _tag: "Success", value: { providers: providers[this.host] } },
      }) })));
    }
    if (packet.tag !== "subscribeServerConfig") return;
    queueMicrotask(() => this.chunk(packet.id,
      { version: 1, type: "snapshot", config: { providers: providers[this.host] } }));
    if (this.host === "mini") {
      // Deltas leave out unchanged lists, as T3 sends them.
      setTimeout(() => this.chunk(packet.id, { version: 1, type: "providerStatusDeltas", payload: {
        providers: [...providers.mini.slice(0, 2), claudeLater, providers.mini[3]]
          .map(({ models, ...rest }) => rest),
      } }), 600);
    }
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
