import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import readline from "node:readline";
import { once } from "node:events";
const dir = mkdtempSync(path.join(os.tmpdir(), "t3edge-test-")),
  origin = "http://127.0.0.1:3773";
const cli = path.join(os.homedir(), ".t3/bin/t3");
const p = spawn(process.execPath, [fileURLToPath(new URL("./backend.mjs", import.meta.url))], {
  env: { ...process.env, T3_EDGE_DATA_DIR: dir },
  stdio: ["pipe", "pipe", "inherit"],
});
const waiting = new Map(),
  store = new Map();
function send(m) {
  p.stdin.write(JSON.stringify(m) + "\n");
}
readline.createInterface({ input: p.stdout }).on("line", (s) => {
  const m = JSON.parse(s);
  if (m.event === "credential") {
    if (m.action === "set") store.set(m.key, m.value);
    send({ credentialResult: m.id, value: store.get(m.key) || null });
  } else if (m.id) waiting.get(m.id)?.(m);
});
let seq = 0;
function call(op, args) {
  const id = "req" + ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out " + op)), 40000);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      waiting.delete(id);
      m.error ? reject(new Error(m.error)) : resolve(m.result);
    });
    send({ id, op, args });
  });
}
let session;
import { Socket } from "./rpc.mjs";
try {
  await call("snapshot", {});
  const issued = JSON.parse(
    execFileSync(
      cli,
      [
        "auth",
        "pairing",
        "create",
        "--ttl",
        "2m",
        "--scope",
        "orchestration:read",
        "--label",
        "T3 Edge Panel verification",
        "--json",
      ],
      { encoding: "utf8" },
    ),
  );
  const env = await call("pair", { url: origin, token: issued.credential });
  console.log("Paired:", env.online);
  const probeSocket = await Socket.connect(
    { origin, cookie: JSON.parse([...store.values()][0]) },
    () => {},
  );
  try {
    const probe = await probeSocket.call("server.probe", {});
    console.log(
      "Authenticated unary RPC",
      typeof probe.serverTime === "string",
    );
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("No shell stream event")),
        5000,
      );
      const cancel = probeSocket.listen(
        "orchestration.subscribeShell",
        {},
        (item) => {
          if (item.kind === "snapshot") {
            clearTimeout(timer);
            console.log("Live subscription rows", item.snapshot.threads.length);
            cancel();
            resolve();
          }
        },
        reject,
      );
    });
  } finally {
    probeSocket.socket.close();
  }
  await new Promise((r) => setTimeout(r, 1200));
  const reference = await fetch(origin + "/api/orchestration/shell", {
    headers: {
      "x-t3-orchestration-protocol": "2",
      Cookie: ((c) => c.name + "=" + c.value)(
        JSON.parse([...store.values()][0]),
      ),
    },
  }).then((r) => r.json());
  const snap = await call("snapshot", {});
  if (reference.threads.length !== snap.threads.length)
    throw new Error("Live stream did not retain authoritative thread list");
  console.log(
    "Online:",
    snap.environments.filter((e) => e.online).length,
    "threads:",
    snap.threads.length,
  );
  if (snap.threads.length) {
    const sel = { environmentId: env.id, threadId: snap.threads[0].id },
      d = await call("thread", sel);
    console.log(
      "Selected detail message count:",
      d.messages.length,
      "approvals:",
      d.approvals.length,
    );
    const w = await call("workspace", sel);
    console.log(
      "Workspace host matches:",
      w.origin === origin,
      Boolean(w.cookie.value),
    );
  }
} finally {
  const cookie = JSON.parse([...store.values()][0] || "null");
  if (cookie) {
    const state = await fetch(origin + "/api/auth/session", {
      headers: { Cookie: cookie.name + "=" + cookie.value },
    }).then((r) => r.json());
    session = state.sessionId || state.session?.id;
    console.log(
      "Session shape:",
      Object.keys(state),
      "session object:",
      Object.keys(state.session ?? {}),
    );
    if (session) {
      execFileSync(cli, ["auth", "session", "revoke", session], {
        stdio: "pipe",
      });
      console.log("Test session revoked.");
    }
  }
  const done = once(p, "exit");
  p.stdin.end();
  await done;
  rmSync(dir, { recursive: true, force: true });
}
