// T3 Code 0.1.13, orchestration protocol 2. Effect RPC's JSON frame transport.
import { randomUUID } from "node:crypto";

export class ConnectionLost extends Error {}
export class Rejected extends Error {}
export async function request(
  origin,
  path,
  { cookie, body, method, timeout = 20000 } = {},
) {
  const headers = {
    "x-t3-orchestration-protocol": "2",
    accept: "application/json",
  };
  if (cookie) headers.cookie = cookie.name + "=" + cookie.value;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(new URL(path, origin), {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers,
    redirect: "error",
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok)
    throw new Rejected(
      "T3 returned HTTP " + response.status + " for " + path.split("?")[0],
    );
  return response;
}
export class Socket {
  constructor(socket, onClose) {
    this.socket = socket;
    this.calls = new Map();
    this.last = Date.now();
    const cleanup = () => {
      clearInterval(this.pings);
      for (const call of this.calls.values()) {
        clearTimeout(call.timer);
        call.fail?.(new ConnectionLost("T3 connection closed"));
      }
      this.calls.clear();
      onClose(this);
    };
    socket.addEventListener("message", (event) => {
      this.last = Date.now();
      let packets;
      try {
        packets = JSON.parse(event.data);
      } catch {
        socket.close();
        return;
      }
      for (const packet of Array.isArray(packets) ? packets : [packets]) {
        const call = this.calls.get(packet.requestId);
        if (!call) continue;
        if (packet._tag === "Chunk") {
          try {
            for (const value of packet.values) call.chunk?.(value);
          } finally {
            this.write({ _tag: "Ack", requestId: packet.requestId });
          }
        } else if (packet._tag === "Exit") {
          this.calls.delete(packet.requestId);
          clearTimeout(call.timer);
          if (packet.exit?._tag === "Success") call.done?.(packet.exit.value);
          else {
            const failure = packet.exit?.cause?.[0]?.error;
            const rejection = new Rejected(
              "T3 declined " + call.method + " (" + (failure?._tag ?? "request failed") + ").",
            );
            // The server's own reason, when it sends one (OrchestratorDispatchError.cause or GitCommandError.reason).
            if (typeof failure?.cause === "string") rejection.reason = failure.cause;
            else if (typeof failure?.reason === "string") rejection.reason = failure.reason;
            if (typeof failure?._tag === "string") rejection.tag = failure._tag;
            if (typeof failure?.failure === "string") rejection.failure = failure.failure;
            if (typeof failure?.detail === "string") rejection.detail = failure.detail;
            if (typeof failure?.message === "string") rejection.serverMessage = failure.message;
            if (call.method === "orchestration.launchThread") {
              // ws.ts checks these before committing the first message. Other launch errors
              // can wrap a failed projection read *after* commit, so reconcile before retry.
              const cause = failure?.cause;
              rejection.notLaunched =
                failure?._tag === "EnvironmentAuthorizationError" ||
                ["ThreadManagementProviderInstanceDisabledError", "ThreadLaunchBaseRefError",
                 "ThreadLaunchBranchExistsError", "ThreadLaunchBranchConflictError",
                 "ThreadLaunchNotRepositoryError", "AttachmentClaimError"].includes(cause?._tag) ||
                (cause?._tag === "ThreadLaunchError" && cause.operation === "resolve-project");
              if (rejection.notLaunched && typeof failure.message === "string")
                rejection.message = failure.message.slice(0, 300);
            }
            call.fail?.(rejection);
          }
        }
      }
    });
    socket.addEventListener("close", cleanup, { once: true });
    socket.addEventListener("error", () => socket.close());
    this.pings = setInterval(() => {
      if (Date.now() - this.last > 30000) return socket.close();
      this.write({ _tag: "Ping" });
    }, 5000);
    this.pings.unref();
  }
  static async connect(env, onClose) {
    const response = await request(env.origin, "/api/auth/websocket-ticket", {
      method: "POST",
      cookie: env.cookie,
    });
    const { ticket } = await response.json();
    if (typeof ticket !== "string" || !ticket)
      throw new Error("The environment did not issue a WebSocket ticket.");
    const uri = new URL("/ws", env.origin);
    uri.protocol = uri.protocol === "https:" ? "wss:" : "ws:";
    uri.searchParams.set("wsTicket", ticket);
    uri.searchParams.set("orchestrationProtocol", "2");
    const socket = new WebSocket(uri);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Timed out opening the T3 stream."));
      }, 12000);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("Could not open the authenticated T3 stream."));
        },
        { once: true },
      );
    });
    return new Socket(socket, onClose);
  }
  write(data) {
    if (this.socket.readyState !== 1)
      throw new ConnectionLost("The T3 stream is disconnected.");
    this.socket.send(JSON.stringify(data));
  }
  call(method, payload, { timeoutMs = 15000 } = {}) {
    const id = randomUUID();
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        fail(new ConnectionLost("T3 has not acknowledged this command."));
      }, timeoutMs);
      this.calls.set(id, { method, done, fail, timer });
      try {
        this.write({ _tag: "Request", id, tag: method, payload, headers: [] });
      } catch (e) {
        this.calls.delete(id);
        clearTimeout(timer);
        fail(e);
      }
    });
  }
  collect(method, payload, { timeoutMs = 60000 } = {}) {
    const id = randomUUID();
    const chunks = [];
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        if (this.socket.readyState === 1) {
          try {
            this.write({ _tag: "Interrupt", requestId: id });
          } catch {}
        }
        fail(new ConnectionLost("T3 did not finish this command in time."));
      }, timeoutMs);
      this.calls.set(id, {
        method,
        chunk: (value) => chunks.push(value),
        done: (value) => done({ value, chunks }),
        fail,
        timer,
      });
      try {
        this.write({ _tag: "Request", id, tag: method, payload, headers: [] });
      } catch (e) {
        this.calls.delete(id);
        clearTimeout(timer);
        fail(e);
      }
    });
  }
  listen(method, payload, chunk, fail) {
    const id = randomUUID();
    this.calls.set(id, {
      method,
      chunk,
      fail,
      done: () => fail(new ConnectionLost("T3 ended its subscription.")),
    });
    this.write({ _tag: "Request", id, tag: method, payload, headers: [] });
    return () => {
      this.calls.delete(id);
      if (this.socket.readyState === 1)
        this.write({ _tag: "Interrupt", requestId: id });
    };
  }
}
