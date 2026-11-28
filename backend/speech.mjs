// Wire format and flow control match T3 v0.1.13's environment voice client.
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const sampleBytesPerSecond = 16000 * 4;
const maximumBytes = sampleBytesPerSecond * 60 * 5;
const localOrigin = "http://127.0.0.1:3773";
const batchDeadlineMs = 125000;
const stopDeadlineMs = 255000;

function httpFailure(response) {
  void response.body?.cancel().catch(() => {});
  return Object.assign(
    new Error(
      "MacBook T3 voice returned HTTP " +
        response.status +
        ". Check T3 Settings → Voice.",
    ),
    { status: response.status },
  );
}
function canRetryBatch(err) {
  return (
    [502, 503, 504].includes(err.status) ||
    ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(
      err.cause?.code ?? err.code,
    )
  );
}

async function preferences(projectName) {
  let settings = {};
  try {
    settings = JSON.parse(
      await readFile(
        path.join(os.homedir(), ".t3/userdata/client-settings.json"),
        "utf8",
      ),
    );
  } catch (err) {
    if (err.code !== "ENOENT")
      throw new Error("Could not read T3 voice preferences.");
  }
  const options = {
    speechLanguage: settings.speechLanguage ?? "auto",
    speechTranslateToEnglish: settings.speechTranslateToEnglish ?? false,
    speechCustomWords: settings.speechCustomWords ?? [],
    speechRemoveFillerWords: settings.speechRemoveFillerWords ?? true,
    speechSilenceFiltering: settings.speechSilenceFiltering ?? true,
  };
  if (projectName && projectName.length <= 50)
    options.speechHints = [projectName];
  return { options, live: settings.speechStreaming ?? true };
}
function encodeBatch(chunks, options) {
  const json = Buffer.from(JSON.stringify(options));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  return Buffer.concat([length, json, ...chunks]);
}

function openStream(url, options, signal, onPartial) {
  const socket = new WebSocket(url);
  const queue = [];
  let inFlight = 0,
    ready = false,
    finishing = false,
    sentFinish = false,
    closed = false,
    revision = -1;
  let timer;
  const final = Promise.withResolvers();
  final.promise.catch(() => {});
  const close = (err, text) => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    queue.length = 0;
    signal.removeEventListener("abort", cancel);
    if (err) final.reject(err);
    else final.resolve(text);
    socket.close();
  };
  const cancel = () => close(new Error("Dictation cancelled."));
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(
      () => close(new Error("T3 live transcription timed out.")),
      120000,
    );
  }
  function pump() {
    if (!ready || closed || sentFinish) return;
    try {
      while (inFlight < 2 && queue.length) {
        inFlight++;
        socket.send(queue.shift());
        arm();
      }
      if (finishing && !inFlight && !queue.length) {
        sentFinish = true;
        socket.send(JSON.stringify({ type: "finish" }));
        arm();
      }
    } catch {
      close(new Error("T3 live transcription disconnected."));
    }
  }
  socket.addEventListener("open", () => {
    if (!closed) socket.send(JSON.stringify({ type: "start", options }));
  });
  socket.addEventListener("error", () =>
    close(new Error("T3 live transcription is unavailable.")),
  );
  socket.addEventListener("close", () =>
    close(new Error("T3 live transcription disconnected.")),
  );
  socket.addEventListener("message", (event) => {
    if (closed || signal.aborted) return;
    try {
      const item = JSON.parse(event.data);
      if (item.type === "ready" && !ready) {
        ready = true;
        clearTimeout(timer);
        pump();
      } else if (
        item.type === "update" &&
        inFlight &&
        Number.isInteger(item.revision) &&
        item.revision >= revision
      ) {
        revision = item.revision;
        inFlight--;
        clearTimeout(timer);
        if (item.text) onPartial(item.text.committed + item.text.tentative);
        pump();
        if (inFlight) arm();
      } else if (
        item.type === "finished" &&
        sentFinish &&
        typeof item.text === "string"
      ) {
        close(null, item.text);
      } else {
        close(new Error("T3 did not complete live transcription."));
      }
    } catch {
      close(new Error("Invalid response from T3 live transcription."));
    }
  });
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  else arm();
  return {
    feed(bytes) {
      if (!closed && !finishing) {
        queue.push(bytes);
        pump();
      }
    },
    finish() {
      finishing = true;
      pump();
      return final.promise;
    },
  };
}

export function makeVoiceOperations({
  environments,
  connect,
  getCookie,
  output,
}) {
  let current = null;
  async function verify(env, signal) {
    const res = await fetch(
      new URL("/.well-known/t3/environment", localOrigin),
      {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      },
    );
    if (!res.ok) throw httpFailure(res);
    if ((await res.json()).environmentId !== env.id)
      throw new Error(
        "The MacBook T3 environment identity changed. Reconnect T3.",
      );
  }
  async function call(s, url, options = {}) {
    const cookie = await getCookie(s.env);
    const response = await fetch(new URL(url, localOrigin), {
      ...options,
      headers: {
        "x-t3-orchestration-protocol": "2",
        cookie: cookie.name + "=" + cookie.value,
        ...options.headers,
      },
      redirect: "error",
      signal: AbortSignal.any([
        options.signal ?? s.controller.signal,
        AbortSignal.timeout(125000),
      ]),
    });
    if (!response.ok) throw httpFailure(response);
    return response.json();
  }
  function clear(s) {
    s.controller.abort();
    s.chunks.length = 0;
    if (current === s) current = null;
  }
  async function finalBatch(s) {
    const signal = AbortSignal.any([
      s.controller.signal,
      AbortSignal.timeout(batchDeadlineMs),
    ]);
    const body = encodeBatch(s.chunks, s.options);
    const backoff = [250, 1000];
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        await verify(s.env, signal);
        const result = await call(s, "/api/voice/transcribe", {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body,
          signal,
        });
        if (typeof result.text !== "string")
          throw new Error("T3 returned no transcript.");
        return { text: result.text };
      } catch (err) {
        signal.throwIfAborted();
        if (attempt >= backoff.length || !canRetryBatch(err)) throw err;
        await delay(backoff[attempt], undefined, { signal });
      }
    }
  }
  return async (op, a) => {
    if (
      typeof a.requestId !== "string" ||
      !a.requestId ||
      a.requestId.length > 256
    )
      throw new Error("A dictation request ID is required.");
    if (op === "voice.start") {
      if (current) throw new Error("Finish the current recording first.");
      const env = [...environments.values()].find(
        (e) => e.origin === localOrigin,
      );
      if (!env)
        throw new Error("Pair the MacBook T3 environment before dictating.");
      const project = environments
        .get(a.environmentId)
        ?.rows.get(a.threadId)?.project;
      const s = {
        id: a.requestId,
        env,
        controller: new AbortController(),
        chunks: [],
        bytes: 0,
        stopping: false,
      };
      current = s;
      try {
        await connect(env);
        await verify(env, s.controller.signal);
        const st = await call(s, "/api/voice/status");
        if (!st.supported)
          throw new Error(
            st.reason || "MacBook T3 does not support transcription.",
          );
        if (st.state === "missing-model")
          throw new Error(
            "Download the selected model in MacBook T3 Settings → Voice.",
          );
        const prefs = await preferences(project);
        s.options = prefs.options;
        if (
          (st.supportsStreaming && prefs.live) ||
          (!st.supportsStreaming && st.supportsBufferedStreaming)
        ) {
          try {
            const { ticket } = await call(
              s,
              "/api/auth/websocket-ticket/media",
              { method: "POST" },
            );
            if (typeof ticket !== "string" || !ticket)
              throw new Error("Missing media ticket.");
            const url = new URL("/ws/voice", localOrigin);
            url.protocol = "ws:";
            url.searchParams.set("wsTicket", ticket);
            s.stream = openStream(
              url,
              s.options,
              s.controller.signal,
              (text) => {
                if (current === s)
                  output({ event: "voice.partial", requestId: s.id, text });
              },
            );
          } catch (err) {
            if (s.controller.signal.aborted) throw err;
          }
        }
        s.controller.signal.throwIfAborted();
        return { model: st.model, streaming: Boolean(s.stream) };
      } catch (err) {
        clear(s);
        throw err;
      }
    }
    const s = current;
    if (!s || s.id !== a.requestId) {
      if (op === "voice.cancel") return { ok: true };
      throw new Error("The recording has ended.");
    }
    if (op === "voice.cancel") {
      clear(s);
      return { ok: true };
    }
    if (s.stopping || !s.options) throw new Error("Recording is not active.");
    if (op === "voice.audio") {
      if (
        typeof a.data !== "string" ||
        a.data.length > Math.ceil(sampleBytesPerSecond / 3) * 4 ||
        !/^[a-zA-Z0-9+/]*={0,2}$/.test(a.data)
      )
        throw new Error("Invalid T3 microphone audio frame.");
      const bytes = Buffer.from(a.data, "base64");
      if (
        !bytes.length ||
        bytes.length % 4 ||
        bytes.length > sampleBytesPerSecond
      )
        throw new Error("Invalid T3 microphone sample length.");
      if (s.bytes + bytes.length > maximumBytes)
        throw new Error("T3 voice recordings are limited to five minutes.");
      s.chunks.push(bytes);
      s.bytes += bytes.length;
      s.stream?.feed(bytes);
      return { ok: true };
    }
    if (op !== "voice.stop") throw new Error("Unknown T3 voice operation.");
    s.stopping = true;
    const stopTimer = setTimeout(
      () => s.controller.abort(new Error("T3 transcription timed out.")),
      stopDeadlineMs,
    );
    try {
      if (!s.bytes) return { text: "" };
      if (s.stream) {
        try {
          return { text: await s.stream.finish() };
        } catch (err) {
          if (s.controller.signal.aborted) throw err;
        }
      }
      return await finalBatch(s);
    } finally {
      clearTimeout(stopTimer);
      clear(s);
    }
  };
}
